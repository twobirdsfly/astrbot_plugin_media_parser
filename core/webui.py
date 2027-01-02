"""通过 AstrBot 独立插件页面提供设置读写与群聊发现。"""

import asyncio
from typing import Protocol, runtime_checkable

from astrbot.api.star import Context

from .logger import logger

from .constants import Config
from .group_settings import GroupNames, GroupSettings, SettingsMap, group_key


@runtime_checkable
class OneBotClient(Protocol):
    """提供 OneBot 群列表查询的协议客户端。"""

    async def call_action(self, action: str) -> object:
        """调用协议动作。

        Args:
            action: 动作名称。

        Returns:
            协议端返回的数据。
        """
        ...


async def _list_groups(platform: str, client: OneBotClient) -> GroupNames:
    """AstrBot 尚无统一群列表接口，通过适配器客户端查询 OneBot 群聊。"""
    result = await asyncio.wait_for(client.call_action("get_group_list"), timeout=5)
    if isinstance(result, dict):
        result = result.get("data")
    if not isinstance(result, list):
        raise TypeError("群聊列表格式异常")
    names: GroupNames = {}
    for item in result:
        if isinstance(item, dict) and item.get("group_id"):
            key = group_key(platform, str(item["group_id"]))
            names[key] = str(item.get("group_name") or "").strip()[:128]
    return names


class SettingsWebUI:
    """管理插件页面使用的接口，沿用宿主登录会话与请求上下文。"""

    def __init__(self, context: Context, settings: GroupSettings) -> None:
        self._context = context
        self._settings = settings
        self._registered = False

    def register(self) -> None:
        """向 AstrBot 注册面板路由。"""
        if self._registered or not callable(getattr(self._context, "register_web_api", None)):
            return
        try:
            from astrbot.api.web import request
        except ImportError:
            return
        self._request = request
        root = f"/{Config.PLUGIN_NAME}"
        self._context.register_web_api(f"{root}/settings", self._read, ["GET"], "读取媒体解析设置")
        self._context.register_web_api(f"{root}/settings", self._save, ["POST"], "保存媒体解析设置")
        self._context.register_web_api(f"{root}/groups", self._groups, ["GET"], "获取可配置群聊")
        self._context.register_web_api(f"{root}/check", self._check, ["POST"], "检查分享消息触发规则")
        self._registered = True

    def unregister(self) -> None:
        """宿主没有单独的注销方法，只移除仍归本实例所有的处理函数。"""
        if not self._registered:
            return
        routes = self._context.registered_web_apis
        routes[:] = [route for route in routes if getattr(route[1], "__self__", None) is not self]
        self._registered = False

    async def _groups(self) -> SettingsMap:
        """同时查询已连接的 OneBot 实例，保留单个平台失败时的其他结果。"""
        platforms: GroupNames = {}
        queries = []
        for adapter in self._context.platform_manager.get_insts():
            meta = adapter.meta()
            if not meta.id or meta.name == "webchat":
                continue
            platforms[meta.id] = meta.name
            if meta.name == "aiocqhttp":
                client = adapter.get_client()
                if isinstance(client, OneBotClient):
                    queries.append(_list_groups(meta.id, client))
        found: GroupNames = {}
        failed = 0
        for result in await asyncio.gather(*queries, return_exceptions=True):
            if isinstance(result, asyncio.CancelledError):
                raise result
            if isinstance(result, BaseException):
                failed += 1
                logger.warning(f"查询群聊列表失败：{type(result).__name__}")
            else:
                found.update(result)
        return {"platforms": platforms, "groups": found, "failed": failed}

    async def _read(self) -> SettingsMap:
        """仅返回展示和编辑所需的字段。"""
        return self._settings.snapshot()

    async def _check(self) -> SettingsMap:
        """只判断给定文本在草稿下能否触发，不记录或下载媒体。"""
        data = await self._request.json()
        if not isinstance(data, dict):
            return {"error": "请提交有效的消息。"}
        try:
            return self._settings.check_message(data)
        except ValueError as exc:
            return {"error": str(exc)}

    async def _save(self) -> SettingsMap:
        """只接收当前插件设置页面的变更，等待宿主完成持久化。"""
        data = await self._request.json()
        if not isinstance(data, dict):
            return {"error": "请提交有效的设置内容。"}
        task = asyncio.create_task(self._settings.save(data))
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            await asyncio.gather(task, return_exceptions=True)
            raise
        except ValueError as exc:
            return {"error": str(exc)}
        except (OSError, TypeError) as exc:
            logger.error(f"媒体解析设置保存失败：{type(exc).__name__}")
            return {"error": "保存失败，请检查插件配置文件的写入权限。"}
        logger.info("已更新媒体解析群聊设置" if "groups" in data else "已更新媒体解析全局设置")
        return self._settings.snapshot()
