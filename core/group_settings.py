"""管理全局与群聊的解析设置，按消息选用独立的配置和解析器。"""

import asyncio
import copy
import json
import math
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, TypedDict

from .logger import logger

from .config_manager import ConfigManager, get_group_settings_path
from .message_text import MAX_MESSAGE_TEXT_LENGTH
from .parser import ParserManager

if TYPE_CHECKING:
    from astrbot.core.config.astrbot_config import AstrBotConfig


# 只向面板开放消息级别的字段。凭据、权限以及下载器等共享资源始终由宿主管理。
_FIELDS = (
    "trigger.enabled", "trigger.auto_parse", "trigger.reply_trigger", "trigger.keywords",
    "parsers.text_platforms", "parsers.media_platforms", "parsers.video_without_text",
    "parsers.card_platforms", "parsers.plain_platforms", "parsers.card_original_images",
    "parsers.card_original_videos", "parsers.card_audio",
    "message.text_metadata.fields", "message.text_metadata.render_to_image",
    "message.text_metadata.render_layout", "message.text_metadata.render_style",
    "message.text_metadata.render_font_family", "message.text_metadata.render_font_size",
    "message.text_metadata.render_line_spacing", "message.text_metadata.render_paragraph_spacing",
    "message.text_metadata.render_paginate", "message.text_metadata.original_keyword",
    "message.text_metadata.link_keyword", "message.archive.command", "message.packing.forward_text_length",
    "message.text_metadata.card_media_mode", "message.text_metadata.card_media",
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
_COMMANDS = (
    "message.archive.command", "message.text_metadata.original_keyword",
    "message.text_metadata.link_keyword",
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
    slider: dict


FieldDefinitions = dict[str, FieldDefinition]


class GroupEntry(TypedDict):
    """单个群聊的显示名称和独立选项。"""

    name: str
    follow: bool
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
            slider=item.get("slider", {}),
        )
    fields["message.packing.forward_text_length"]["slider"] = {"min": 1, "max": MAX_MESSAGE_TEXT_LENGTH}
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

    def __init__(self, config: "AstrBotConfig", default: MessageScope) -> None:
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
        # 避免群聊局部覆盖将损坏的全局触发或平台配置补成默认开启。
        if not isinstance(self._raw["trigger"], dict):
            self._raw["trigger"] = {"enabled": False, "auto_parse": False, "keywords": []}
        if not isinstance(self._raw["parsers"], dict):
            self._raw["parsers"] = {"text_platforms": [], "media_platforms": []}
        self._scopes: ScopeCache = {}
        self._lock = asyncio.Lock()
        self._revision = uuid.uuid4().hex
        self.seen: GroupNames = {}
        self.groups: GroupEntries = {}
        self._path = get_group_settings_path()
        self._load_error = False
        self.can_save_global = callable(getattr(config, "save_config_async", None))
        if self._path and self._path.is_file():
            try:
                stored = json.loads(self._path.read_text("utf-8"))
                if not isinstance(stored, dict):
                    raise ValueError("群聊配置格式不正确")
                for key, entry in stored.items():
                    if not _valid_group(key) or not isinstance(entry, dict):
                        logger.warning("群聊标识或设置格式无效，已禁止覆盖原文件。")
                        self._load_error = True
                        continue
                    try:
                        self.groups[key] = self._entry(entry)
                    except ValueError as exc:
                        self._load_error = True
                        logger.warning(f"跳过无效的群聊设置，已禁止覆盖原文件：{exc}")
            except (OSError, ValueError) as exc:
                self._load_error = True
                logger.error(f"群聊设置读取失败，已禁止覆盖原文件：{exc}")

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
            if kind in ("int", "float") and type(value) in (int, float):
                slider = field["slider"]
                if (slider.get("min", 0) <= value <= slider.get("max", 10000)
                        and (type(value) is int or (kind == "float" and math.isfinite(value)))):
                    return
            if (kind == "string" and isinstance(value, str) and len(value) <= 4000
                    and (value in options or (not options and (key in _COMMANDS or value.strip())))):
                return
            if (key == "trigger.keywords" and isinstance(value, list) and len(value) <= 100
                    and all(isinstance(word, str) and word.strip() and len(word) <= 128 for word in value)):
                return
            if (key == "message.reaction.emoji_ids" and isinstance(value, list) and len(value) <= 5
                    and all(type(item) is int and 0 < item <= 2**53 - 1 for item in value)):
                return
        label = field["description"] if field else "设置项"
        raise ValueError(f"{label}无效，请检查选项、数字范围或输入内容。")

    def _entry(self, data: dict) -> GroupEntry:
        """校验单个群聊或全局的修改。"""
        name, values = data.get("name", ""), data.get("values")
        if not isinstance(name, str) or len(name) > 128 or not isinstance(values, dict):
            raise ValueError("请检查群名称和设置内容。")
        # 既有群聊只保存差异。有差异的群继续使用独立设置，空记录默认跟随全局。
        follow = data.get("follow", not values)
        if not isinstance(follow, bool):
            raise ValueError("跟随全局配置必须为开关值。")
        values = copy.deepcopy(values)
        for path, value in values.items():
            self._validate(path, value)
            if path in _COMMANDS:
                values[path] = value.strip()
        return GroupEntry(name=name.strip(), follow=follow, values=values)

    def _merge(self, values: SettingsMap, base_raw: dict | None = None) -> dict:
        """多选字段按单个选项合并，避免修改一个平台时固定其他平台。"""
        raw = copy.deepcopy(self._raw if base_raw is None else base_raw)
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
            cfg.parser_output == base.parser_output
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
        entry = self.groups.get(key)
        if not entry or entry["follow"] or not entry["values"]:
            return self.default
        if key not in self._scopes:
            scope = self._scope(self._merge(entry["values"]))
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
        cfg = self.default.config
        return {
            "revision": self._revision,
            "groupError": self._load_error,
            "globalWritable": self.can_save_global,
            "limits": {
                "video": cfg.download.max_video_size_mb,
                "duration": cfg.download.max_video_duration_seconds,
                "audio": cfg.download.max_audio_size_mb,
                "archive": cfg.message.archive.max_total_size_mb,
                "translation": cfg.translation.enabled,
                "summary": bool(cfg.translation.summary_categories),
                "permissions": cfg.permission.whitelist_enable or cfg.permission.blacklist_enable,
                "rate": cfg.parse_rate_limit.enabled,
            },
            "fields": self.fields,
            "values": values,
            "groups": self.groups,
            "seen": self.seen.copy(),
        }

    def check_message(self, data: dict) -> SettingsMap:
        """使用草稿检查普通消息的触发和链接路由，不发起网络请求。

        Args:
            data: 消息文本、草稿和配置版本。

        Returns:
            匹配结果与按出现顺序去重的平台列表。
        """
        text = data.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise ValueError("请填写不超过 2000 字的分享消息。")
        if data.get("revision") != self._revision:
            raise ValueError("配置已更新，请重新载入。")
        entry = self._entry(data)
        scope = self.default if entry["follow"] else self._scope(self._merge(entry["values"]))
        cfg = scope.config
        if not cfg.trigger.enabled:
            return {"message": "当前已暂停媒体解析。"}
        command = text.strip()
        if command == cfg.message.text_metadata.original_keyword:
            return {"message": "匹配取原图命令，需引用仍有原图缓存的解析结果。"}
        if command == cfg.message.text_metadata.link_keyword:
            return {"message": "匹配取链接命令，需引用包含正文链接的解析结果。"}
        if not cfg.parser_output.has_any_output():
            return {"message": "所有平台均已关闭，分享链接不会触发解析。"}
        if command == cfg.message.archive.command:
            return {"message": "匹配归档命令，需引用含链接的原始消息。"}
        if not cfg.trigger.should_parse(text):
            return {"message": "自动解析已关闭，消息没有匹配到触发关键词。"}
        links = scope.parsers.extract_all_links(text)
        if not links:
            if cfg.trigger.reply_trigger and cfg.trigger.has_keyword(text):
                return {"message": "匹配回复触发关键词，需引用含链接的消息。"}
            return {"message": "没有识别到已开启的平台链接，请检查链接格式或平台输出。"}
        return {
            "message": f"匹配 {len(links)} 条链接。未检查权限、限流和原帖可用性。",
            "platforms": list(dict.fromkeys(parser.name for _, parser in links)),
        }

    def _check_commands(self, raw: dict) -> None:
        """复用入口的命令优先级，阻止保存后悄悄失效的命令。"""
        settings = self.default.config.with_message_settings(raw).message
        effective = (
            settings.archive.command, settings.text_metadata.original_keyword,
            settings.text_metadata.link_keyword,
        )
        for path, result in zip(_COMMANDS, effective):
            parent = _parent(raw, path)
            value = parent.get(path.split(".")[-1], self.fields[path]["default"])
            if str(value or "").strip() != result:
                raise ValueError(f"{self.fields[path]['description']}与其他命令重名，请修改或留空。")

    async def _save_groups(self, changes: dict) -> None:
        """一次替换所有目标群的差异，失败时不切换内存配置。"""
        if self._load_error or self._path is None:
            raise ValueError("群聊设置文件不可用，请检查插件数据目录及日志。")
        groups = self.groups.copy()
        for key, data in changes.items():
            if not isinstance(key, str) or not _valid_group(key) or not isinstance(data, dict):
                raise ValueError("请检查平台实例、群号和设置内容。")
            entry = self._entry(data)
            if not entry["follow"] or entry["values"]:
                if not entry["follow"] and any(path in entry["values"] for path in _COMMANDS):
                    self._check_commands(self._merge(entry["values"]))
                groups[key] = entry
            else:
                groups.pop(key, None)
        await asyncio.to_thread(ConfigManager.write_config_file, self._path, groups)
        self.groups = groups
        for key in changes:
            self._scopes.pop(key, None)

    async def _save_global(self, data: dict) -> None:
        """仅提交已修改的原生配置分组，群聊设置始终独立保存。"""
        if not self.can_save_global:
            raise ValueError("当前宿主不支持异步保存，请在原生插件配置中修改全局设置。")
        values = self._entry(data)["values"]
        raw = self._merge(values)
        if any(path in values for path in _COMMANDS):
            self._check_commands(raw)
            for entry in self.groups.values():
                if not entry["follow"] and any(path in entry["values"] for path in _COMMANDS):
                    self._check_commands(self._merge(entry["values"], raw))
        scope = self._scope(raw)
        changes = {path.split(".")[0]: raw[path.split(".")[0]] for path in values}
        previous = {name: self._config.get(name) for name in changes}
        try:
            committed = await self._config.save_config_async(changes)
        except (OSError, ValueError, TypeError) as exc:
            self._config.update(previous)
            raise OSError("写入媒体解析配置失败") from exc
        if not committed:
            raise ValueError("配置已被其他操作更新，请刷新后重试。")
        self._raw = raw
        self.default = scope
        self._scopes.clear()
        if self.bilibili_parser is None:
            self.bilibili_parser = scope.config.bilibili_parser

    async def save(self, data: dict) -> None:
        """保存全局变更或一批群聊差异。

        Args:
            data: 版本标记及全局修改或各目标群完整的差异。
        """
        async with self._lock:
            if data.get("revision") != self._revision:
                raise ValueError("配置已更新，请重新载入后再编辑。")
            if "groups" in data:
                groups = data["groups"]
                if not isinstance(groups, dict) or not groups or "values" in data:
                    raise ValueError("请选择要保存的群聊。")
                await self._save_groups(groups)
            else:
                await self._save_global(data)
            self._revision = uuid.uuid4().hex
