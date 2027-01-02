"""Qwen 公开对话分享解析器。"""

import asyncio
import json
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"chat\.qwen\.ai/s/((?:t_)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"
)
BASE_URL = "https://chat.qwen.ai/s/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    data = json.loads(body)["data"]
    if data.get("id") != share_id:
        return
    if share_id.startswith("t_"):
        # 单轮分享只展示选中的回答和直接对应的问题。
        history = data["chat"]["history"]
        messages = history["messages"]
        current = history["currentId"]
        reply = next((m for m in messages if m["id"] == current and m["role"] == "assistant"), None)
        if not reply:
            return
        question = next(
            (m for m in messages if m["id"] == reply.get("parentId") and m["role"] == "user"), None,
        )
        visible = [question, reply] if question else [reply]
    else:
        # 完整分享按展示分支读取，排除重新生成前的版本。
        visible = data["chat"]["messages"]
    for message in visible:
        blocks = message.get("content_list")
        if message["role"] == "assistant" and blocks:
            parts = [part["content"] for part in blocks if part.get("phase") == "answer"]
            yield "assistant", "\n".join(parts)
        else:
            yield message["role"], message.get("content")


class QwenParser(BaseVideoParser):
    """解析 Qwen 的匿名对话分享。"""

    def __init__(self, proxy_url: Optional[str] = None) -> None:
        """初始化 Qwen 解析器。"""
        super().__init__("qwen")
        self.proxy_url = proxy_url
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 Qwen 对话分享链接。

        Args:
            url: 待判断的链接。

        Returns:
            是否匹配公开分享路径。
        """
        return bool(LINK.fullmatch(url or ""))

    def extract_links(self, text: str) -> List[str]:
        """从消息中提取分享链接。

        Args:
            text: 消息原文。

        Returns:
            按出现顺序去重的规范链接。
        """
        return list(dict.fromkeys(url for _, url in self.extract_links_with_positions(text)))

    def extract_links_with_positions(self, text: str) -> List[Tuple[int, str]]:
        """去掉分享参数并保留原文位置。

        Args:
            text: 消息原文。

        Returns:
            原文位置和规范链接。
        """
        return [(match.start(), BASE_URL + match[1].lower()) for match in LINK.finditer(text or "")]

    async def parse(self, session: aiohttp.ClientSession, url: str) -> Optional[MediaMetadata]:
        """获取 Qwen 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 Qwen 分享链接")
        share_id = match[1].lower()
        endpoint = "share/message" if share_id.startswith("t_") else "chats/share"
        try:
            async with self.semaphore:
                async with session.get(
                    f"https://chat.qwen.ai/api/v2/{endpoint}/{share_id}",
                    headers=build_request_headers(custom_headers={"Accept": "application/json, */*"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                    proxy=self.proxy_url,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"Qwen 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("Qwen 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"), share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("Qwen 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("Qwen 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("Qwen 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
