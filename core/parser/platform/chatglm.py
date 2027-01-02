"""智谱清言解析器，在独立的无登录浏览器中读取公开分享。"""

import asyncio
import json
import re
from typing import List, Optional, Tuple
from urllib.parse import parse_qs, urljoin, urlsplit

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(r"chatglm\.cn/(?:share/([A-Za-z0-9_-]{4,32})|glmsShare)")
ORIGIN = "https://chatglm.cn"
PAGE = ORIGIN + "/glmsShare?share_conversation_id="


def _canonical(url: str) -> str:
    """只接收对话短链或带对话编号的分享页，丢弃分享者参数。"""
    match = LINK.fullmatch(url or "")
    if not match:
        return ""
    if match[1]:
        return ORIGIN + "/share/" + match[1]
    ids = parse_qs(urlsplit(url).query).get("share_conversation_id", [])
    if len(ids) == 1 and re.fullmatch(r"[A-Za-z0-9_-]{4,64}", ids[0]):
        return PAGE + ids[0]
    return ""


def _messages(data: dict) -> List[ChatTurn]:
    """按问答提取显式文本，排除附件、工具调用与思考过程。"""
    turns = []
    for message in data["result"]["messages"]:
        question = message.get("input") or {}
        answer = message.get("output") or {}
        parts = [part["text"] for part in question.get("content", []) if part.get("type") == "text"]
        replies = answer.get("text") or [
            item["text"] for part in answer.get("parts", []) if part.get("role") == "assistant"
            for item in part.get("content", []) if item.get("type") == "text"
        ]
        for role, chunks in (("user", parts), ("assistant", replies)):
            text = (chunks if isinstance(chunks, str) else "\n".join(chunks)).strip()
            if text:
                turns.append(ChatTurn(role, text))
    return turns


async def _read_share(url: str) -> dict:
    """只允许清言站内脚本和请求，读取与当前分享编号一致的页面数据。"""
    try:
        from playwright.async_api import Error, async_playwright
    except ImportError as exc:
        raise RuntimeError("智谱清言需要安装 Playwright 和 Chromium") from exc

    async def restrict(route):
        request = route.request
        if request.url.startswith(ORIGIN + "/") and request.resource_type in ("document", "script", "xhr", "fetch"):
            await route.continue_()
        else:
            await route.abort()

    target = ORIGIN + "/chatglm/share-api/conversation/info/" + url[len(PAGE):]
    try:
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch()
            try:
                page = await browser.new_page(service_workers="block")
                await page.route("**/*", restrict)
                async with page.expect_response(target, timeout=15000) as pending:
                    await page.goto(url, wait_until="commit", timeout=15000)
                response = await pending.value
                if response.status != 200:
                    raise RuntimeError(f"智谱清言分享不可访问（HTTP {response.status}）")
                body = await response.body()
                if len(body) > 8 * 1024 * 1024:
                    raise RuntimeError("智谱清言分享内容过大")
                return json.loads(body)
            finally:
                await browser.close()
    except asyncio.CancelledError:
        raise
    except Error as exc:
        if "playwright install" in str(exc):
            raise RuntimeError("智谱清言需要 Chromium，请执行 python -m playwright install chromium") from exc
        raise RuntimeError("智谱清言公开分享加载失败") from exc


class ChatGLMParser(BaseVideoParser):
    """解析智谱清言的对话分享。"""

    def __init__(self) -> None:
        """限制同时启动的浏览器数量。"""
        super().__init__("chatglm")
        self.semaphore = asyncio.Semaphore(1)

    def can_parse(self, url: str) -> bool:
        """判断是否为智谱清言分享入口。

        Args:
            url: 待判断的链接。

        Returns:
            是否匹配清言短链或对话页。
        """
        return bool(_canonical(url))

    def extract_links(self, text: str) -> List[str]:
        """提取对话分享入口。

        Args:
            text: 分享消息。

        Returns:
            按出现顺序去重的链接。
        """
        return list(dict.fromkeys(url for _, url in self.extract_links_with_positions(text)))

    def extract_links_with_positions(self, text: str) -> List[Tuple[int, str]]:
        """保留清理分享参数前的消息位置。

        Args:
            text: 消息原文。

        Returns:
            原文位置和规范链接。
        """
        return [(m.start(), url) for m in LINK.finditer(text or "") if (url := _canonical(m[0]))]

    async def parse(self, session: aiohttp.ClientSession, url: str) -> Optional[MediaMetadata]:
        """展开清言分享短链并读取匿名可见发言。

        Args:
            session: 网络会话。
            url: 分享入口。

        Returns:
            含公开发言的对话元数据。
        """
        target = _canonical(url)
        if not target:
            raise ValueError("无效的智谱清言分享链接")
        try:
            if not target.startswith(PAGE):
                async with session.get(
                    target, headers=build_request_headers(custom_headers={"Accept": "text/html"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT), allow_redirects=False,
                ) as response:
                    target = _canonical(urljoin(target, response.headers.get("Location", "")))
                    if response.status not in (301, 302, 303, 307, 308) or not target.startswith(PAGE):
                        raise RuntimeError("该智谱清言短链未指向公开对话")
            async with self.semaphore:
                turns = _messages(await _read_share(target))
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("智谱清言分享请求失败") from exc
        except (ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
            raise RuntimeError("智谱清言分享已失效或结构发生变化") from exc
        if not turns:
            raise RuntimeError("智谱清言分享未提供公开文字")
        return {"url": target, "conversation": turns}
