"""Kimi 公开对话分享解析器。"""

import asyncio
import json
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"(?:(?:www\.)?kimi\.com|kimi\.moonshot\.cn)/share/([A-Za-z0-9_-]{12,64})"
)
BASE_URL = "https://www.kimi.com/share/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    share = json.loads(body)["share"]
    if share["id"] != share_id:
        return
    for message in share["messages"]:
        parts = [block["text"]["content"] for block in message["blocks"] if "text" in block]
        yield message["role"], "\n".join(parts)


class KimiParser(BaseVideoParser):
    """解析 Kimi 的匿名对话分享。"""

    def __init__(self) -> None:
        """初始化 Kimi 解析器。"""
        super().__init__("kimi")
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 Kimi 对话分享链接。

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
        """获取 Kimi 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 Kimi 分享链接")
        share_id = match[1]
        try:
            async with self.semaphore:
                async with session.post(
                    "https://www.kimi.com/apiv2/kimi.gateway.chat.v1.ChatService/GetChatShare",
                    json={"share_id": share_id},
                    headers=build_request_headers(custom_headers={"Accept": "application/json, */*"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"Kimi 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("Kimi 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"), share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("Kimi 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("Kimi 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("Kimi 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
