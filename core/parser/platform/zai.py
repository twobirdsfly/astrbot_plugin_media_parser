"""Z.ai 公开对话分享解析器。"""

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
    r"chat\.z\.ai/s/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"
)
BASE_URL = "https://chat.z.ai/s/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    data = json.loads(body)
    if data.get("id") != share_id:
        return
    history = data["chat"]["history"]
    messages = history["messages"]
    current = history["currentId"]
    seen = set()
    branch = []
    while current:
        if current in seen:
            raise ValueError("对话分支存在循环")
        seen.add(current)
        message = messages[current]
        branch.append(message)
        current = message.get("parentId")
    for message in reversed(branch):
        text = message.get("content")
        if message["role"] == "assistant" and text:
            text = re.sub(r'<details\s+type="(?:reasoning|tool_calls)"[^>]*>.*?(?:</details>|$)',
                          "", text, flags=re.DOTALL)
        yield message["role"], text


class ZAIParser(BaseVideoParser):
    """解析 Z.ai 的匿名对话分享。"""

    def __init__(self, proxy_url: Optional[str] = None) -> None:
        """初始化 Z.ai 解析器。"""
        super().__init__("zai")
        self.proxy_url = proxy_url
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 Z.ai 对话分享链接。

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

    async def _request(self, session: aiohttp.ClientSession, path: str, token: str = "") -> str:
        """仅向官方主机发起访客请求，拒绝重定向。"""
        headers = build_request_headers(custom_headers={"Accept": "application/json"})
        if token:
            headers["Authorization"] = f"Bearer {token}"
        async with session.get(
            f"https://chat.z.ai/api/v1/{path}", headers=headers, proxy=self.proxy_url,
            timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT), allow_redirects=False,
        ) as response:
            if response.status != 200:
                raise RuntimeError(f"Z.ai 分享不可访问（HTTP {response.status}）")
            data = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                data.extend(chunk)
                if len(data) > MAX_RESPONSE_BYTES:
                    raise RuntimeError("Z.ai 分享内容过大")
            return data.decode("utf-8")

    async def parse(self, session: aiohttp.ClientSession, url: str) -> Optional[MediaMetadata]:
        """获取 Z.ai 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 Z.ai 分享链接")
        share_id = match[1]
        try:
            async with self.semaphore:
                guest = json.loads(await self._request(session, "auths/"))
                if guest.get("role") != "guest" or not guest.get("token"):
                    raise RuntimeError("Z.ai 访客会话不可用")
                body = await self._request(session, f"chats/share/{share_id}", guest["token"])
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(body, share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("Z.ai 分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("Z.ai 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("Z.ai 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
