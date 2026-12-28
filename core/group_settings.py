"""管理全局与群聊的解析设置，按消息选用独立的配置和解析器。"""

import asyncio
import copy
import json
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, TypedDict

from .logger import logger

from .config_manager import ConfigManager
from .parser import ParserManager

if TYPE_CHECKING:
    from astrbot.core.config.astrbot_config import AstrBotConfig


# 只向面板开放消息级别的字段。凭据、权限以及下载器等共享资源始终由宿主管理。
_FIELDS = (
    "trigger.enabled", "trigger.auto_parse", "trigger.reply_trigger", "trigger.keywords",
    "parsers.text_platforms", "parsers.media_platforms", "parsers.video_without_text",
    "message.text_metadata.fields", "message.text_metadata.render_to_image",
    "message.text_metadata.render_layout", "message.text_metadata.render_style",
    "message.text_metadata.share_cover", "message.text_metadata.render_separate_sections",
    "message.media_display.video_cover_only", "message.media_display.audio_send_mode",
    "message.media_display.send_douyin_music", "message.media_display.interleave_images",
    "message.media_display.image_send_mode", "message.hot_comments.count",
    "message.hot_comments.excluded", "message.reaction.enable", "message.reaction.emoji_ids",
    "message.reaction.strategy", "message.opening.enable", "message.opening.content",
    "message.opening.archive_content", "message.packing.mode",
    "message.packing.thresholds.image_count", "message.packing.thresholds.video_count",
    "message.packing.thresholds.node_count", "message.quote_user_message",
)
_GROUP_SEPARATOR = ":GroupMessage:"
SettingsMap = dict[str, object]
GroupNames = dict[str, str]
Choices = list[str]


class FieldDefinition(TypedDict):
    """宿主配置中可供面板渲染和校验的字段属性。"""

    type: str
    description: str
    options: Choices
    labels: Choices
    default: object


FieldDefinitions = dict[str, FieldDefinition]


class GroupEntry(TypedDict):
    """单个群聊的显示名称和独立选项。"""

    name: str
    values: SettingsMap


GroupEntries = dict[str, GroupEntry]


@dataclass(frozen=True)
class MessageScope:
    """一次消息处理所使用的配置和路由。"""

    config: ConfigManager
    parsers: ParserManager


ScopeCache = dict[str, MessageScope]


def group_key(platform: str, group: str) -> str:
    """构造群聊标识，忽略群内成员与话题的会话分隔。

    Args:
        platform: 平台实例标识。
        group: 群聊标识。

    Returns:
        能区分不同平台实例的群聊键。
    """
    return f"{platform}{_GROUP_SEPARATOR}{group}"


def _valid_group(key: str) -> bool:
    platform, _, group = key.partition(_GROUP_SEPARATOR)
    return bool(platform.strip() and group.strip() and len(key) <= 512 and key.isprintable())


def _definitions(config: "AstrBotConfig") -> FieldDefinitions:
    """从现有配置面板读取字段定义，保持平台顺序、名称和选项一致。"""
    schema = getattr(config, "schema", None)
    if not schema:
        # 本地调试使用普通字典，没有宿主加载好的配置定义。
        schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text("utf-8"))
    fields: FieldDefinitions = {}
    for path in _FIELDS:
        root, *parts = path.split(".")
        item = schema[root]
        for key in parts:
            item = item["items"][key]
        fields[path] = FieldDefinition(
            type=item["type"], description=item["description"], default=item["default"],
            options=item.get("options", []), labels=item.get("labels", []),
        )
    return fields


def _parent(config: dict, path: str) -> dict:
    """在隔离的配置副本中定位字段所属对象。"""
    for key in path.split(".")[:-1]:
        if not isinstance(config.get(key), dict):
            config[key] = {}
        config = config[key]
    return config


class GroupSettings:
    """保留原生全局配置，逐项合并群聊覆盖值，保存成功后切换到新配置。"""

    def __init__(self, config: "AstrBotConfig", default: MessageScope):
        self._config = config
        self.default = default
        self.bilibili_parser = default.config.bilibili_parser
        self.fields = _definitions(config)
        self._choices = {
            f"{path}.{option}"
            for path, field in self.fields.items()
            if field["type"] == "list"
            for option in field["options"]
        }
        source = config if isinstance(config, dict) else {"trigger": None, "parsers": None}
        self._raw = {key: copy.deepcopy(source.get(key, {})) for key in ("trigger", "parsers", "message")}
        self._scopes: ScopeCache = {}
        self._lock = asyncio.Lock()
        self._revision = uuid.uuid4().hex
        self.seen: GroupNames = {}
        self.groups: GroupEntries = {}
        stored = source.get("group_settings")
        if isinstance(stored, dict):
            for key, entry in stored.items():
                if not isinstance(key, str) or not _valid_group(key) or not isinstance(entry, dict):
                    continue
                try:
                    self.groups[key] = self._entry(entry)
                except ValueError as exc:
                    logger.warning(f"群聊解析配置无效，沿用全局设置：{exc}")

    def _validate(self, key: str, value: object) -> None:
        """只接受已声明的字段、选项和对应的 JSON 类型。"""
        field = self.fields.get(key)
        if key in self._choices:
            if isinstance(value, bool):
                return
        elif field:
            kind = field["type"]
            options = field["options"]
            if kind == "bool" and isinstance(value, bool):
                return
            if kind == "int" and type(value) is int and 0 <= value <= 10000:
                return
            if (kind == "string" and isinstance(value, str) and len(value) <= 4000
                    and (value in options or (not options and value.strip()))):
                return
            if (key == "trigger.keywords" and isinstance(value, list) and len(value) <= 100
                    and all(isinstance(word, str) and word.strip() and len(word) <= 128 for word in value)):
                return
            if (key == "message.reaction.emoji_ids" and isinstance(value, list) and len(value) <= 5
                    and all(type(item) is int and 0 < item <= 2**53 - 1 for item in value)):
                return
        raise ValueError("设置项无效，请检查选项、数字范围或输入内容。")

    def _entry(self, data: dict) -> GroupEntry:
        name, values = data.get("name", ""), data.get("values")
        if not isinstance(name, str) or len(name) > 128 or not isinstance(values, dict):
            raise ValueError("请检查群名称和设置内容。")
        for path, value in values.items():
            self._validate(path, value)
        return GroupEntry(name=name.strip(), values=values)

    def _merge(self, values: SettingsMap) -> dict:
        """多选字段按单个选项合并，避免修改一个平台时固定其他平台。"""
        raw = copy.deepcopy(self._raw)
        for path, value in values.items():
            if path in self._choices:
                base, _, option = path.rpartition(".")
                parent = _parent(raw, base)
                key = base.split(".")[-1]
                selected = parent.get(key, self.fields[base]["default"])
                options = self.fields[base]["options"]
                if not isinstance(selected, list):
                    selected = []
                parent[key] = [item for item in options if (value if item == option else item in selected)]
            else:
                _parent(raw, path)[path.split(".")[-1]] = value
        return raw

    def _scope(self, raw: dict) -> MessageScope:
        """仅在影响解析器构造参数时创建新路由，下载和限流始终共享。"""
        base = self.default.config
        cfg = base.with_message_settings(raw)
        if (
            cfg.parser_output.modes == base.parser_output.modes
            and cfg.message.hot_comments == base.message.hot_comments
            and cfg.message.text_metadata == base.message.text_metadata
            and cfg.message.media_display.send_douyin_music == base.message.media_display.send_douyin_music
        ):
            return MessageScope(cfg, self.default.parsers)
        parsers = ParserManager(cfg.create_parsers(self.bilibili_parser))
        return MessageScope(cfg, parsers)

    def resolve(self, key: str) -> MessageScope:
        """获取群聊的有效设置，私聊及未配置的群聊直接使用全局设置。

        Args:
            key: 群聊键，私聊使用空字符串。

        Returns:
            本次事件持有的配置与解析器。
        """
        if key not in self.groups:
            return self.default
        if key not in self._scopes:
            scope = self._scope(self._merge(self.groups[key]["values"]))
            self._scopes[key] = scope
            if self.bilibili_parser is None:
                self.bilibili_parser = scope.config.bilibili_parser
        return self._scopes[key]

    def snapshot(self) -> SettingsMap:
        """生成面板可读的全局和群聊配置。

        Returns:
            仅包含允许展示的字段及其选项。
        """
        values: SettingsMap = {}
        raw = copy.deepcopy(self._raw)
        for path, field in self.fields.items():
            value = _parent(raw, path).get(path.split(".")[-1], field["default"])
            options = field["options"]
            if field["type"] == "list" and options:
                for option in options:
                    values[f"{path}.{option}"] = isinstance(value, list) and option in value
            else:
                values[path] = value
        return {
            "revision": self._revision,
            "fields": self.fields,
            "values": values,
            "groups": self.groups,
            "seen": self.seen.copy(),
        }

    async def save(self, data: dict) -> None:
        """校验并保存单个作用域，不覆盖其他页面已提交的修改。

        Args:
            data: 版本标记、群聊键、群名称和变更内容。
        """
        async with self._lock:
            if data.get("revision") != self._revision:
                raise ValueError("配置已更新，请刷新后重新编辑。")
            key = data.get("key")
            if not isinstance(key, str) or (key and not _valid_group(key)):
                raise ValueError("请检查平台实例和群号。")
            entry = self._entry(data)
            values = entry["values"]
            groups = self.groups.copy()
            raw = self._raw
            scope = self.default
            changes: SettingsMap
            if key:
                if values:
                    groups[key] = entry
                else:
                    groups.pop(key, None)
                changes = {"group_settings": groups}
            else:
                raw = self._merge(values)
                scope = self._scope(raw)
                changes = {path.split(".")[0]: raw[path.split(".")[0]] for path in values}

            # 宿主先合并到内存再原子落盘，写入失败时恢复原来的根节点。
            previous = {name: self._config.get(name) for name in changes}
            try:
                committed = await self._config.save_config_async(changes)
            except (OSError, ValueError, TypeError) as exc:
                self._config.update(previous)
                raise OSError("写入媒体解析配置失败") from exc
            if not committed:
                raise ValueError("配置已被其他操作更新，请刷新后重试。")
            if key:
                self.groups = groups
                self._scopes.pop(key, None)
            else:
                self._raw = raw
                self.default = scope
                self._scopes.clear()
                if self.bilibili_parser is None:
                    self.bilibili_parser = scope.config.bilibili_parser
            self._revision = uuid.uuid4().hex
