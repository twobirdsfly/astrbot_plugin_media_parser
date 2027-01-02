"""DeepSeek 公开对话分享解析器。"""

import asyncio
import json
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"chat\.deepseek\.com/share/([A-Za-z0-9_-]{10,64})"
)
BASE_URL = "https://chat.deepseek.com/share/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    messages = json.loads(body)["data"]["biz_data"]["messages"]
    for message in messages:
        role = message["role"].lower()
        kind = {"user": "REQUEST", "assistant": "RESPONSE"}.get(role)
        if kind:
            parts = [part["content"] for part in message["fragments"] if part.get("type") == kind]
            yield role, "\n".join(parts)


class DeepSeekParser(BaseVideoParser):
    """解析 DeepSeek 的匿名对话分享。"""

    def __init__(self) -> None:
        """初始化 DeepSeek 解析器。"""
        super().__init__("deepseek")
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 DeepSeek 对话分享链接。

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
        return [(match.start(), BASE_URL + match[1]) for match in LINK.finditer(text or "")]

    async def parse(self, session: aiohttp.ClientSession, url: str) -> Optional[MediaMetadata]:
        """获取 DeepSeek 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 DeepSeek 分享链接")
        share_id = match[1]
        try:
            async with self.semaphore:
                async with session.get(
                    f"https://chat.deepseek.com/api/v0/share/content?share_id={share_id}",
                    headers=build_request_headers(custom_headers={"Accept": "application/json, */*"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"DeepSeek 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("DeepSeek 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"))
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("DeepSeek 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("DeepSeek 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("DeepSeek 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
