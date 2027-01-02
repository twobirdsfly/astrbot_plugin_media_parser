"""豆包公开对话分享解析器。"""

import asyncio
import html
import json
import re
from typing import Iterator, List, Optional, Tuple

import aiohttp

from ...constants import Config
from ...types import ChatTurn, MediaMetadata
from ..utils import build_request_headers, public_link_pattern
from .base import BaseVideoParser


LINK = public_link_pattern(
    r"(?:www\.)?doubao\.com/thread/([A-Za-z0-9_-]{10,64})"
)
BASE_URL = "https://www.doubao.com/thread/"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _messages(body: str, share_id: str) -> Iterator[Tuple[str, str]]:
    """按分享页顺序读取发言，不获取附件或执行页面脚本。"""
    # 页面可能在路由初始化时直接给出快照，也可能分段注入路由参数。
    snapshots = []
    for match in re.finditer(r"""data-fn-args=(["'])(.*?)\1""", body, re.DOTALL):
        if "shareInfo" not in match[2]:
            continue
        args = json.loads(html.unescape(match[2]))
        if args[0] != "thread_(token)/page":
            continue
        if args[1] == "shareInfo":
            snapshots.append(args[2])
        elif isinstance(args[1], list):
            snapshots.extend(json.loads(item["routerDataFnArgs"][0]) for item in args[1]
                             if item.get("key") == "shareInfo" and item.get("routerDataFnName") == "p")
    for snapshot in snapshots:
        data = snapshot.get("data") or {}
        # 部分移动端短码与快照内部编号不同，必须由快照的规范链接确认归属。
        if (
            data.get("share_info", {}).get("share_id") != share_id
            and snapshot.get("canonicalUrl") != BASE_URL + share_id
        ):
            continue
        for message in data["message_snapshot"]["message_list"]:
            role = {1: "user", 2: "assistant"}.get(message.get("user_type"))
            if not role:
                continue
            blocks = message.get("content_block")
            if blocks:
                parts = []
                for block in blocks:
                    if block.get("block_type") != 10000:
                        continue
                    content = block["content"]
                    if isinstance(content, str):
                        content = json.loads(content)
                    parts.append(content.get("text_block", content)["text"])
                yield role, "\n".join(parts)
            elif message.get("content_type") == 1:
                yield role, json.loads(message["content"])["text"]
        return


class DoubaoParser(BaseVideoParser):
    """解析豆包的匿名对话分享。"""

    def __init__(self) -> None:
        """初始化豆包解析器。"""
        super().__init__("doubao")
        self.semaphore = asyncio.Semaphore(Config.PARSER_MAX_CONCURRENT)

    def can_parse(self, url: str) -> bool:
        """判断是否为豆包对话分享链接。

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
        """获取豆包公开对话。

        Args:
            session: 网络会话。
            url: 对话分享链接。

        Returns:
            包含有序发言的元数据。
        """
        match = LINK.fullmatch(url or "")
        if not match:
            raise ValueError("无效的豆包分享链接")
        share_id = match[1]
        try:
            async with self.semaphore:
                async with session.get(
                    BASE_URL + share_id,
                    headers=build_request_headers(custom_headers={"Accept": "text/html,application/xhtml+xml"}),
                    timeout=aiohttp.ClientTimeout(total=Config.DEFAULT_TIMEOUT),
                    allow_redirects=False,
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"豆包分享不可访问（HTTP {response.status}）")
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        data.extend(chunk)
                        if len(data) > MAX_RESPONSE_BYTES:
                            raise RuntimeError("豆包分享内容过大")
            turns = [
                ChatTurn(role, text.strip()) for role, text in _messages(data.decode("utf-8"), share_id)
                if role in ("user", "assistant") and isinstance(text, str) and text.strip()
            ]
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            raise RuntimeError("豆包分享请求失败") from exc
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise RuntimeError("豆包分享已失效或页面结构发生变化") from exc
        if not turns:
            raise RuntimeError("豆包分享未提供可匿名读取的对话文字")
        return {"url": BASE_URL + share_id, "conversation": turns}
