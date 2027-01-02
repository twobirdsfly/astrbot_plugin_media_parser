"""Mistral Le Chat 公开对话分享解析器。"""

import asyncio
import json
import re
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"chat\.mistral\.ai/chat/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"
)
BASE_URL = "https://chat.mistral.ai/chat/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    # 只读服务端输出的公开消息与外置长文本，不执行页面脚本。
    stream = "".join(json.loads(match[1])[1] for match in re.finditer(
        r'<script\b[^>]*>self\.__next_f\.push\((\[1,.*?\])\)</script>', body, re.DOTALL,
    ))
    # 长文本按 UTF-8 字节数定界，相邻记录之间未必有换行。
    raw = stream.encode("utf-8")
    records = {}
    messages = []
    cursor = 0
    header = re.compile(rb"([0-9a-f]+):T([0-9a-f]+),")
    while cursor < len(raw):
        record = header.match(raw, cursor)
        if record:
            cursor = record.end() + int(record[2], 16)
            if cursor > len(raw):
                raise ValueError("外置文本不完整")
            records["$" + record[1].decode()] = raw[record.end():cursor].decode("utf-8")
            continue
        end = raw.find(b"\n", cursor)
        if end < 0:
            end = len(raw)
        marker = b'"initialMessages":'
        start = raw.find(marker + b"[", cursor, end)
        if start >= 0:
            messages, _ = json.JSONDecoder().raw_decode(raw[start + len(marker):end].decode("utf-8"))
        cursor = end + 1
    for message in sorted(messages, key=lambda item: item["createdAt"]):
        if message["chatId"] != share_id or message.get("visibility") != "public":
            continue
        text = message.get("content")
        if isinstance(text, str) and re.fullmatch(r"\$[0-9a-f]+", text):
            text = records[text]
        yield message["role"], text


class MistralParser(BaseVideoParser):
    """解析 Mistral Le Chat 的匿名对话分享。"""

    def __init__(self, proxy_url: Optional[str] = None) -> None:
        """初始化 Mistral Le Chat 解析器。"""
        super().__init__("mistral")
        self.proxy_url = proxy_url
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 Mistral Le Chat 对话分享链接。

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
        """获取 Mistral Le Chat 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 Mistral Le Chat 分享链接")
        share_id = match[1]
        try:
            async with self.semaphore:
                async with session.get(
                    BASE_URL + share_id,
                    headers=build_request_headers(custom_headers={"Accept": "text/html,application/xhtml+xml"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                    proxy=self.proxy_url,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"Mistral Le Chat 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("Mistral Le Chat 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"), share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("Mistral Le Chat 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("Mistral Le Chat 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("Mistral Le Chat 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
