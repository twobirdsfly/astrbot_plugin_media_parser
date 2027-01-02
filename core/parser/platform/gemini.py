"""Gemini 公开对话分享解析器。"""

import asyncio
import json
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"(?:(?:gemini\.google\.com/share|g\.co/gemini/share)/([0-9a-f]{12}|[0-9a-f]{32})"
    r"|share\.gemini\.google/([A-Za-z0-9]{12}))"
)
BASE_URL = "https://gemini.google.com/share/"
SHORT_URL = "https://share.gemini.google/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    # 只解码分享对话这一条响应，忽略批处理长度行和统计记录。
    for line in body.split("\n"):
        if not line.startswith("[["):
            continue
        record = json.loads(line)[0]
        if record[:2] != ["wrb.fr", "ujx1Bf"]:
            continue
        share = json.loads(record[2])[0]
        if share[3] != share_id:
            return
        for turn in share[1]:
            yield "user", turn[2][0][0]
            # 同一轮可包含多个候选，只读取当前展示的回复。
            answers = turn[3][0]
            if answers:
                parts = answers[0][1]
                yield "assistant", parts if isinstance(parts, str) else "\n".join(parts)
        return


class GeminiParser(BaseVideoParser):
    """解析 Gemini 的匿名对话分享。"""

    def __init__(self, proxy_url: Optional[str] = None) -> None:
        """初始化 Gemini 解析器。"""
        super().__init__("gemini")
        self.proxy_url = proxy_url
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为 Gemini 对话分享链接。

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
        return [
            (match.start(), BASE_URL + match[1].lower() if match[1] else SHORT_URL + match[2])
            for match in LINK.finditer(text or "")
        ]

    async def _resolve_short_link(self, session: aiohttp.ClientSession, code: str) -> str:
        """只读取一次官方跳转，从分享页地址提取编号，不跟随任意重定向。"""
        async with session.get(
            SHORT_URL + code, headers=build_request_headers(),
            timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
            allow_redirects=False, proxy=self.proxy_url,
        ) as response:
            location = response.headers.get("Location", "")
            target = LINK.fullmatch(location)
            if (
                response.status not in (301, 302, 303, 307, 308)
                or not location.startswith(BASE_URL) or not target or not target[1]
            ):
                raise RuntimeError("Gemini 短链未指向公开对话分享页")
            return target[1].lower()

    async def parse(self, session: aiohttp.ClientSession, url: str) -> Optional[MediaMetadata]:
        """获取 Gemini 公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的 Gemini 分享链接")
        try:
            async with self.semaphore:
                share_id = match[1].lower() if match[1] else await self._resolve_short_link(session, match[2])
                async with session.post(
                    "https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=ujx1Bf",
                    data={"f.req": json.dumps([[["ujx1Bf", json.dumps([None, share_id, [4]]), None, "generic"]]])},
                    headers=build_request_headers(custom_headers={"Accept": "application/json, */*"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                    proxy=self.proxy_url,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"Gemini 分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("Gemini 分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"), share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("Gemini 分享请求失败，请检查网络和 Gemini 解析代理设置") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("Gemini 分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("Gemini 分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
