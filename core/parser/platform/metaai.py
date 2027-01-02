"""Meta AI 公开对话分享解析器。"""

import asyncio
from html.parser import HTMLParser
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"(?:www\.)?meta\.ai/share/(?:c/)?([A-Za-z0-9_-]{8,64})"
)
BASE_URL = "https://meta.ai/share/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


class _ConversationHTML(HTMLParser):
    """仅收集有明确角色的消息容器中的可见文本。"""

    def __init__(self) -> None:
        super().__init__()
        self.messages = []
        self.depth = 0
        self.role = ""
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag: str, attrs: list) -> None:
        """进入正文，排除操作按钮和图标。"""
        if tag == "div":
            if not self.depth:
                role = dict(attrs).get("data-message-role")
                if role not in ("user", "assistant"):
                    return
                self.role = role
            self.depth += 1
        if self.depth and tag in ("button", "svg", "script", "style"):
            self.hidden += 1
        if self.depth and not self.hidden and tag == "br":
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        """保留发言中的原始空格。"""
        if self.depth and not self.hidden:
            self.parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        """按段落换行，并在消息容器结束时收集发言。"""
        if not self.depth:
            return
        if tag in ("button", "svg", "script", "style"):
            self.hidden = max(0, self.hidden - 1)
        if tag in ("p", "li", "pre", "tr", "h1", "h2", "h3") and not self.hidden:
            self.parts.append("\n")
        if tag == "div":
            self.depth -= 1
            if not self.depth:
                self.messages.append((self.role, "".join(self.parts)))
                self.parts = []


def _messages(body: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    page = _ConversationHTML()
    page.feed(body)
    page.close()
    yield from page.messages


class MetaAIParser(BaseVideoParser):
    """解析 Meta AI 的匿名对话分享。"""

    def __init__(self, proxy_url: Optional[str] = None) -> None:
        """初始化 Meta AI 解析器。"""
        super().__init__("metaai")
        self.proxy_url = proxy_url
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 Meta AI 对话分享链接。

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
        """获取 Meta AI 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 Meta AI 分享链接")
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
                        raise RuntimeError(f"Meta AI 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("Meta AI 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"))
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("Meta AI 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("Meta AI 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("Meta AI 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
