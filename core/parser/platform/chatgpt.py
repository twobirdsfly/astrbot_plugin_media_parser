"""ChatGPT 公开对话分享解析器。"""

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
    r"(?:chatgpt\.com|chat\.openai\.com)/(share/(?:e/)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
    r"|s/[tm]_[0-9a-f]{32})"
)
BASE_URL = "https://chatgpt.com/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    match = re.search(r'<script\b[^>]*\bid="octane-conversation-transcript"[^>]*>', body)
    if not match:
        return
    transcript = json.loads(body[match.end():].split("</script>", 1)[0])
    for row in transcript["rows"]:
        frame = row["frame"]
        source = row.get("source") or {}
        if any(source.get(key, share_id) != share_id for key in ("publicShareId", "publicPostId")):
            raise ValueError("分享标识不一致")
        text = frame.get("text") or source.get("markdown") or (source.get("dil") or {}).get("fallbackMarkdown")
        yield frame.get("role"), text


class ChatGPTParser(BaseVideoParser):
    """解析 ChatGPT 的匿名对话分享。"""

    def __init__(self, proxy_url: Optional[str] = None) -> None:
        """初始化 ChatGPT 解析器。"""
        super().__init__("chatgpt")
        self.proxy_url = proxy_url
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 ChatGPT 对话分享链接。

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
        """获取 ChatGPT 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 ChatGPT 分享链接")
        path = match[1].lower()
        if path.startswith("share/e/"):
            raise RuntimeError("ChatGPT 工作区分享需要成员登录，请使用公开对话分享链接")
        share_id = path.rsplit("/", 1)[1]
        try:
            async with self.semaphore:
                async with session.get(
                    BASE_URL + path,
                    headers=build_request_headers(custom_headers={"Accept": "text/html,application/xhtml+xml"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                    proxy=self.proxy_url,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"ChatGPT 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("ChatGPT 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"), share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("ChatGPT 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("ChatGPT 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("ChatGPT 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + path, "conversation": turns}
