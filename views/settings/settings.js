"use strict";

const bridge = window.AstrBotPluginView;
const $ = id => document.getElementById(id);
const paths = {
  play: "M9 5l11 7-11 7z",
  eye: "M2 12q10-16 20 0-10 16-20 0m7 0a3 3 0 1 1 6 0 3 3 0 0 1-6 0",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2C6 7 6 17 12 22c6-5 6-15 0-20",
  right: "m9 6 6 6-6 6", plus: "M5 12h14M12 5v14", close: "m6 6 12 12M18 6 6 18",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0m-2 6 6 6",
  refresh: "M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5M4 14a8 8 0 0 0 14 4l3-3m0 5v-5h-5",
  undo: "M3 5v6h6M3 11a9 9 0 1 1 2 7", menu: "M3 5h18M3 12h18M3 19h18",
  tune: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  image: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 5 5 4-4 4 4M17 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  send: "m3 10 18-7-7 18-3-8-8-3Zm8 3L21 3",
  bolt: "M14 2 4 14h7l-1 8 10-12h-7Z",
  chat: "M5 3h14q2 0 2 2v11q0 2-2 2H9l-6 4V5q0-2 2-2Zm2 5h10M7 13h6",
  text: "M4 8V4h16v4m-8-4v16m-4 0h8",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  for (const [key, val] of Object.entries({viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true"})) {
    svg.setAttribute(key, val);
  }
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
for (const element of document.querySelectorAll("[data-icon]")) element.prepend(icon(element.dataset.icon));

function el(tag, cls = "", text = "") {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}
function button(text, cls, action, symbol) {
  const node = el("button", cls, text);
  node.type = "button";
  if (symbol) node.prepend(icon(symbol));
  node.onclick = action;
  return node;
}
let timer;
function notify(text, error = false) {
  clearTimeout(timer);
  $("toast").textContent = text;
  $("toast").className = error ? "error" : "";
  $("toast").hidden = false;
  timer = setTimeout(() => $("toast").hidden = true, error ? 6000 : 2500);
}
function confirmChange(title, body, action, details) {
  $("details").replaceChildren(...(details ? [details] : []));
  $("confirm-title").textContent = title;
  $("confirm-body").textContent = body;
  $("proceed").textContent = action;
  const dialog = $("confirm");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise(resolve => dialog.onclose = () => resolve(dialog.returnValue === "ok"));
}

// 全局只提交本次改动，群聊只提交独立字段。切换分类不会丢失草稿。
let model;
let active = "";
let draft = {};
let follow = false;
let section = 0;
let saving = false;
let directory = {};
let platformFilter = "";
const manual = new Map();
const separator = ":GroupMessage:";
const initial = () => active ? model.groups[active]?.values ?? {} : {};
const followsGlobal = key => Boolean(key && (model.groups[key]?.follow ?? !model.groups[key]));
const followChanged = () => follow !== followsGlobal(active);
function resetDraft() {
  draft = {...initial()};
  follow = followsGlobal(active);
}
const value = key => !follow && Object.hasOwn(draft, key) ? draft[key] : model.values[key];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const custom = key => Boolean(active && Object.hasOwn(draft, key));
function dirty() {
  const old = initial();
  return followChanged() || Object.keys(draft).length !== Object.keys(old).length ||
    Object.keys(draft).some(key => !equal(draft[key], old[key]));
}
const platformNames = () => {
  const {options, labels} = model.fields["parsers.text_platforms"];
  return Object.fromEntries(options.map((id, i) => [id, labels[i] || id]));
};
const allGroups = () => [...new Set([
  ...Object.keys(model.groups), ...manual.keys(), ...Object.keys(directory), ...Object.keys(model.seen)
])];
const meta = "message.text_metadata.";
const media = "message.media_display.";
const pack = "message.packing.";
const hot = "message.hot_comments.";
const modeKeys = id => ["text_platforms", "media_platforms", "video_without_text"]
  .filter(key => model.fields["parsers." + key].options.includes(id)).map(key => "parsers." + key + "." + id);
const conversationOnly = id => !model.fields["parsers.media_platforms"].options.includes(id);
const attachments = {card_original_images:"原图", card_original_videos:"原视频", card_audio:"音频"};
const cardMode = meta + "card_media_mode";
const cardMedia = meta + "card_media.";
const cardKeys = () => [cardMode, ...model.fields[meta + "card_media"].options.map(k => cardMedia + k)];
const extraKeys = id => ["card_platforms", "plain_platforms", ...Object.keys(attachments)]
  .filter(key => model.fields["parsers." + key].options.includes(id));
const outputKeys = id => [...modeKeys(id), ...extraKeys(id).map(k => "parsers." + k + "." + id)];
const modes = [
  ["关闭", false, false, false], ["仅文本", true, false, false], ["仅媒体", false, true, false],
  ["文本和媒体", true, true, false], ["视频直发，帖子图文", true, true, true],
];
const modeIndex = (id, get = value) => {
  const [text, rich = false, video] = modeKeys(id).map(get);
  return text && rich && video ? 4 : Number(text) + 2 * Number(rich);
};
const hotKey = id => hot + "excluded." + id;
const changed = () => [...new Set([...Object.keys(initial()), ...Object.keys(draft)])]
  .filter(key => !equal(initial()[key], draft[key]));
const fullName = key => groupName(key) || "群聊 " + splitKey(key)[1];
let platformCategory = "";

let testVersion = 0;

// 平台输出和分享卡的默认媒体组合分别作为一个完整选项保存、核对和恢复。
function units(keys) {
  return [...new Set(keys.map(key => {
    if (key.startsWith("parsers.")) return "mode." + key.split(".").pop();
    return key.startsWith(cardMedia) ? cardMode : key;
  }))];
}
function unitKeys(key) {
  if (key === cardMode) return cardKeys();
  return key.startsWith("mode.") ? outputKeys(key.slice(5)) : [key];
}
function describe(key, get) {
  if (key === cardMode) {
    if (get(cardMode) !== "自选") return "自动";
    const selected = Object.entries(attachments).filter(([k]) => get(cardMedia + k.slice(5)));
    return selected.map(([, label]) => label).join("、") || "仅分享卡";
  }
  return key.startsWith("mode.") ? outputLabel(key.slice(5), get) : display(key, get(key));
}
function actions() {
  const count = units(changed()).length + Number(followChanged());
  $("save").disabled = saving || !count || (active ? model.groupError : !model.globalWritable);
  $("save-text").textContent = saving ? "保存中…" : "保存设置" + (count ? " (" + count + ")" : "");
  $("undo").hidden = !count || saving;
  $("copy").hidden = !active || follow || count > 0 || !Object.keys(draft).length || model.groupError;
  $("description").textContent = active
    ? splitKey(active).join(" · ") + (follow ? "" : "　" + units(Object.keys(draft)).length + " 项独立设置")
    : "适用于私聊和所有群聊，群聊单独设置的选项优先。";
  $("save").hidden = follow && !count;
  if (!follow) preview();
}
function renderScope() {
  $("editor").classList.toggle("group", !!active);
  $("follow-row").hidden = !active;
  $("follow").setAttribute("aria-checked", String(follow));
  $("follow-hint").textContent = follow ? "关闭后可为本群单独设置。" : "未单独修改的选项仍跟随全局。";
  $("tabs").hidden = $("workspace").hidden = $("show-preview").hidden = follow;
  $("following").hidden = !follow;
  if (!follow) return;
  const count = units(Object.keys(draft)).length;
  $("follow-state").textContent = dirty() ? "保存后将跟随全局配置" : "本群使用全局配置";
  $("follow-detail").textContent = count
    ? "本群的 " + count + " 项独立设置已保留，关闭跟随后可重新使用。"
    : "全局配置更新后，本群会自动应用新的设置。";
}
function setValue(key, next) {
  if (!Object.hasOwn(initial(), key) && equal(next, model.values[key])) delete draft[key];
  else draft[key] = next;
  clearVerdict();
  actions();
}
function restore(keys) {
  for (const key of keys) delete draft[key];
  clearVerdict();
  renderPanel();
}
function clearVerdict() {
  testVersion++;
  $("verdict").textContent = "只在插件内检查链接和触发条件，不访问原站或发送消息。";
}
function outputFormat(id, get = value) {
  const mode = modeIndex(id, get);
  if (!mode) return "off";
  if (mode === 2) return "media";
  if (get("parsers.card_platforms." + id)) return "card";
  if (get("parsers.plain_platforms." + id)) return "plain";
  return "default";
}
// 平台显式选择分享卡时使用本站组合，跟随样式时才读取群聊或全局组合。
function cardSelection(id, get = value) {
  const format = outputFormat(id, get);
  if (format !== "card" && !(format === "default" && get(meta + "render_to_image") &&
      get(meta + "render_layout") === "分享卡" && get(cardMode) === "自选")) return null;
  const mode = modeIndex(id, get);
  return extraKeys(id).filter(key => {
    if (mode === 1 || !Object.hasOwn(attachments, key)) return false;
    if (mode === 4 && key === "card_original_videos") return false;
    if (id === "douyin" && key === "card_audio" && !get(media + "send_douyin_music")) return false;
    return format === "card" ? get("parsers." + key + "." + id) : get(cardMedia + key.slice(5));
  });
}
function outputLabel(id, get = value) {
  const format = outputFormat(id, get);
  const mode = modeIndex(id, get);
  if (mode && conversationOnly(id)) {
    if (format === "default") return get(meta + "render_to_image") ? "默认 · 对话卡" : "默认 · 对话文字";
    return format === "card" ? "对话卡" : "对话文字";
  }
  const selected = cardSelection(id, get);
  if (selected) {
    const extras = selected.map(key => attachments[key]);
    const summary = extras.length ? "分享卡 + " + extras.join("、") : mode === 1 ? "分享卡（无配图）" : "仅分享卡";
    const label = mode === 4 ? "视频直发，帖子" + summary : summary;
    return format === "default" ? "默认 · " + label : label;
  }
  if (format === "plain") return mode === 4 ? "视频直发，帖子文字与媒体" : mode === 1 ? "仅普通文字" : "普通文字 + 媒体";
  if (format === "default" && get(meta + "render_to_image")) {
    const layout = get(meta + "render_layout");
    return "默认" + layout + (mode === 4 ? "，视频直发" : mode === 3 ? "与媒体" : "");
  }
  return modes[mode][0];
}
function outputValues(id, mode, format, extras = []) {
  const values = {};
  if (mode === 2 && conversationOnly(id)) return values;
  modeKeys(id).forEach((key, idx) => values[key] = modes[mode][idx + 1]);
  for (const k of extraKeys(id)) {
    const enabled = k === "card_platforms" ? format === "card" : k === "plain_platforms" ? format === "plain" : extras.includes(k);
    values["parsers." + k + "." + id] = enabled;
  }
  return values;
}
function changeMode(values) {
  for (const [key, next] of Object.entries(values)) {
    if (!active && next === model.values[key]) delete draft[key];
    else draft[key] = next;
  }
  clearVerdict();
}
function editOutput(ids) {
  const dialog = $("output");
  const id = ids[0];
  const batch = ids.length > 1;
  const mode = modeIndex(id);
  if (!batch) choosePlatform(id);
  const canUse = key => ids.some(item => model.fields["parsers." + key].options.includes(item));
  const hasMedia = canUse("media_platforms");
  const inherited = value(meta + "render_to_image") ? value(meta + "render_layout") : "普通文字";
  $("output-title").textContent = batch ? "设置 " + ids.length + " 个平台的输出" : platformNames()[id] + " · 输出方式";
  $("output-note").textContent = batch ? "覆盖筛选结果的输出组合。仅支持对应媒体的平台会应用该选项。" : "跟随样式会随「消息样式」一起变更。也可为这个平台单独指定分享卡或普通文字。";
  if (!hasMedia) $("output-note").textContent = "公开对话只读取文字。图片模式统一使用对话卡，合并转发文字时按用户和 AI 区分发言。";
  $("formats").replaceChildren();
  for (const [key, title] of [["default", "跟随样式 · " + inherited], ["card", "分享卡"], ["plain", "普通文字"], ["media", "仅媒体"], ["off", "关闭"]]) {
    if (!hasMedia && key === "media") continue;
    const row = el("label");
    const radio = el("input");
    radio.type = "radio";
    radio.name = "format";
    radio.value = key;
    radio.checked = key === (batch ? "default" : outputFormat(id));
    row.append(radio, !hasMedia ? title.replace(/分享卡|文字卡/g, "对话卡") : title);
    $("formats").append(row);
  }
  $("rich").checked = batch || mode !== 1;
  $("direct").checked = !batch && mode === 4;
  for (const key of Object.keys(attachments)) {
    $(key).parentElement.hidden = !canUse(key);
    $(key).checked = !batch && !!value("parsers." + key + "." + id);
  }
  function selection(item) {
    const format = $("output-form").elements.format.value;
    const card = format === "card";
    const rich = $("rich").checked;
    const direct = rich && $("direct").checked && modeKeys(item).length === 3;
    const next = format === "off" ? 0 : format === "media" ? 2 : !rich ? 1 : direct ? 4 : 3;
    const extras = Object.keys(attachments).filter(k => card && $(k).checked && !(direct && k === "card_original_videos"));
    return outputValues(item, next, format, extras);
  }
  function update() {
    const format = $("output-form").elements.format.value;
    const card = format === "card";
    $("attachments").hidden = !hasMedia || ["off", "media"].includes(format);
    const share = card || (format === "default" && inherited === "分享卡");
    $("rich-title").textContent = share ? "允许卡内配图和附加媒体" : "发送媒体";
    $("card-options").hidden = !card || !$("rich").checked;
    $("direct-option").hidden = !canUse("video_without_text") || !$("rich").checked;
    $("card_original_videos").disabled = $("direct").checked;

    $("card-hint").textContent = (value(meta + "share_cover") ? "封面与图集会放进卡内。" : "消息样式中已关闭卡内封面与图集。") +
      ($("direct").checked ? "视频帖仅发媒体。" : "不勾选时只发卡片。") + ($("card_original_videos").checked && !$("direct").checked ? "原视频仍受下载限制。" : "") +
      (ids.includes("douyin") && $("card_audio").checked && !value(media + "send_douyin_music") ? "请在发送行为里开启抖音配乐。" : "");
    const summaries = [...new Set(ids.map(item => {
      const values = selection(item);
      return outputLabel(item, key => values[key] ?? value(key));
    }))];
    $("composition").textContent = summaries.join(" / ");
  }
  const original = selection(id);
  $("output-form").onchange = event => {
    if (event.target.name === "format" && event.target.value === "card") $("rich").checked = true;
    update();
  };
  $("output-form").onsubmit = event => {
    event.preventDefault();
    for (const item of ids) {
      const next = selection(item);
      if (batch || !equal(original, next)) changeMode(next);
    }
    dialog.close();
    choosePlatform(id);
    renderPanel("mode-" + id);
  };
  $("cancel-output").onclick = () => dialog.close();
  update();
  dialog.showModal();
}
function select(choices, current, label, onChange) {
  const control = el("select");
  for (const [key, text] of choices) control.append(new Option(text, key));
  control.value = current;
  control.setAttribute("aria-label", label);
  control.onchange = () => onChange(control.value);
  return control;
}
function single(key, title, hint) {
  const row = el("div", "row");
  const label = el("div", "label", title);
  if (hint) label.append(el("p", "", hint));
  const right = el("div", "right");
  right.append(resetField([key]), toggle(key, title));
  row.append(label, right);
  return row;
}
function summaryLine() {
  const count = Object.keys(platformNames()).filter(id => modeIndex(id)).length;
  const enabled = value("trigger.enabled");
  const row = single("trigger.enabled", enabled ? "启用媒体解析" : "媒体解析已暂停",
    enabled ? count + " 个平台已启用" : "暂停解析、引用取图、取链接与归档");
  row.classList.add("master");
  $("panel").append(row);
  if (enabled && !count) $("panel").append(el("p", "warning", "所有平台都已关闭，分享链接不会触发解析。"));
}
function platforms() {
  summaryLine();
  const tools = el("div", "tools");
  const search = el("label", "search");
  const input = el("input");
  input.type = "search";
  input.placeholder = "搜索平台";
  input.setAttribute("aria-label", "搜索平台");
  input.value = platformFilter;
  input.oninput = () => { platformFilter = input.value; draw(); };
  search.append(icon("search"), input);
  const categories = {bilibili: "国内视频与音频", weibo: "国内资讯", tiktok: "国外视频", steam: "国外资讯"};
  const filter = select([["", "所有平台"], ...Object.entries(categories), ["off", "已关闭"],
    ...(active ? [["custom", "独立设置"]] : [])], platformCategory, "筛选平台", key => {
    platformCategory = key;
    draw();
  });
  const presets = value(meta + "render_to_image")
    ? ["关闭", "跟随样式（无媒体）", "仅媒体", "跟随样式（允许媒体）"]
    : modes.slice(0, 4).map(([title]) => title);
  const batch = select([["", "批量设置"], ["compose", "自定义组合…"], ...presets.map((title, i) => [i, title]),
    ...(active ? [["follow", "跟随全局"]] : [])], "", "批量设置输出", async mode => {
    batch.value = "";
    if (!mode || !visible.length) return;
    const ids = visible.filter(id => mode !== "2" || !conversationOnly(id));
    if (!ids.length) return notify("当前筛选的平台只提供对话文字。");
    if (mode === "compose") return editOutput(ids);
    const title = mode === "follow" ? "跟随全局" : presets[mode];
    const changes = ids.map(id => mode === "follow" ? null : outputValues(id, Number(mode), "default"));
    const results = new Set(ids.map((id, i) => outputLabel(id, key => {
      if (!key.startsWith("parsers.")) return value(key);
      return changes[i]?.[key] ?? model.values[key];
    })));
    const summary = results.size === 1 && results.has(title) ? "" : "预计输出为" + [...results].join(" / ") + "。";
    if (!await confirmChange("修改 " + ids.length + " 个平台的输出？",
      "当前筛选结果将统一设为「" + title + "」。" + summary + "热评设置保持不变。保存后生效。", "应用到草稿")) return;
    ids.forEach((id, i) => {
      if (changes[i]) changeMode(changes[i]);
      else outputKeys(id).forEach(key => delete draft[key]);
    });
    clearVerdict();
    renderPanel();
  });
  tools.append(search, filter, batch);
  const list = el("div", "platforms");
  const head = el("div", "platform header-row");
  for (const text of ["平台", "输出方式", "热评"]) head.append(el("span", "", text));
  const visible = [];
  function draw() {
    list.replaceChildren();
    visible.length = 0;
    let sectionId, last;
    const pattern = platformFilter.toLowerCase().trim();
    for (const [id, name] of Object.entries(platformNames())) {
      if (categories[id]) sectionId = id;
      const keys = outputKeys(id);
      const key = hotKey(id);
      const overrides = [...keys, key].some(custom);
      const mode = modeIndex(id);
      if (!((id + " " + name).toLowerCase().includes(pattern))) continue;
      if (platformCategory && platformCategory !== sectionId &&
          !(platformCategory === "off" && !mode) && !(platformCategory === "custom" && overrides)) continue;
      visible.push(id);
      if (sectionId !== last) {
        list.append(el("h3", "category", categories[sectionId]));
        last = sectionId;
      }
      const row = el("div", "platform" + (mode ? "" : " muted"));
      const platform = button(name, "platform-name", () => choosePlatform(id));
      platform.title = "预览" + name + "的输出";
      platform.prepend(platformIcon(id, name));
      const output = button("", "output-choice", () => editOutput([id]));
      output.append(el("span", "", outputLabel(id)), icon("right"));
      output.setAttribute("aria-label", name + "输出方式 · " + outputLabel(id));
      output.setAttribute("aria-haspopup", "dialog");
      output.dataset.key = "mode-" + id;
      output.classList.toggle("changed", keys.some(custom));
      const note = el("div", "platform-control");
      note.append(output);
      if (keys.some(custom)) note.append(resetField(keys));
      row.append(platform, note);
      const comments = el("div", "platform-control comments");
      if (Object.hasOwn(model.values, key)) {
        const available = !!modes[mode][1] && value(hot + "count") > 0;
        const control = button("", "switch", () => {
          setValue(key, !value(key));
          choosePlatform(id);
          renderPanel(key);
        });
        control.setAttribute("role", "switch");
        control.setAttribute("aria-label", name + "热评");
        control.dataset.key = key;
        control.setAttribute("aria-checked", String(available && !value(key)));
        control.disabled = !available;
        control.title = available ? name + "热评" : "开启文本输出并将热评条数设为正数后生效";
        comments.append(control, resetField([key]));
      } else comments.append(el("span", "", "不支持"));
      row.append(comments);
      list.append(row);
    }
    if (!visible.length) list.append(el("p", "empty", "没有匹配的平台，请更换筛选条件。"));
    batch.disabled = !visible.length;
  }
  draw();
  $("panel").append(tools, head, list);
  const box = card("热评设置", "chat");
  field(box, hot + "count", "每条链接最多获取的评论数，填 0 关闭所有热评。");
}
function basic() {
  summaryLine();
  const box = card("触发方式", "bolt");
  field(box, "trigger.auto_parse", "关闭后，普通消息需要同时包含链接和关键词。", "自动解析链接");
  field(box, "trigger.reply_trigger", "引用带链接的消息，再发送关键词。");
  field(box, "trigger.keywords", "普通消息和引用消息共用，任意一个词匹配即可。");
  const warning = el("p", "warning", "未设置关键词，手动触发和回复触发不可用。");
  warning.id = "no-trigger";
  box.append(warning);
  updateWarning();
  const compose = card("消息回应", "chat");
  field(compose, "message.quote_user_message", "发送结果时引用原消息。", "引用用户消息");
  field(compose, "message.opening.enable", "每条通过检查的链接只提示一次。");
  if (value("message.opening.enable")) {
    field(compose, "message.opening.content");
    field(compose, "message.opening.archive_content");
  }
  field(compose, "message.reaction.enable", "仅适用于支持表情回应的 OneBot 群聊。", "识别链接后回应表情");
  if (value("message.reaction.enable")) {
    field(compose, "message.reaction.emoji_ids", "例如 76 为赞，66 为爱心。最多添加 5 个。", "回应表情 ID");
    field(compose, "message.reaction.strategy");
  }
  const cmds = card("引用命令", "tune", "留空关闭");
  field(cmds, meta + "original_keyword", "引用已发送的图片结果，取回缓存的原图。");
  field(cmds, meta + "link_keyword", "引用分享卡，取回正文中的链接。");
  field(cmds, "message.archive.command", "引用原始分享消息，打包下载媒体。归档使用全局大小限制。");
}
function cardMediaField(box) {
  const keys = cardKeys();
  const override = value(cardMode) === "自选";
  const row = el("div", "row stack");
  const title = model.fields[cardMode].description;
  const text = el("div", "label", title);
  const right = el("div", "right");
  function apply(mode, key, checked) {
    if (mode === "自动") {
      // 切回自动时，撤销尚未保存的勾选，保留上次保存的组合。
      for (const path of keys.slice(1)) {
        if (Object.hasOwn(initial(), path)) draft[path] = initial()[path];
        else delete draft[path];
      }
      setValue(cardMode, mode);
    } else {
      const next = {[cardMode]:mode};
      for (const path of keys.slice(1)) next[path] = path === key ? checked : value(path);
      changeMode(next);
    }
    renderPanel(key || cardMode);
  }
  const control = select(model.fields[cardMode].options.map(name => [name, name]), value(cardMode), title, mode => apply(mode));
  control.dataset.key = cardMode;
  right.append(resetField(keys), control);
  row.append(text, right);
  if (override) {
    const choices = el("div", "checks");
    const field = model.fields[meta + "card_media"];
    field.options.forEach((option, idx) => {
      const key = cardMedia + option;
      const label = el("label");
      const check = el("input");
      check.type = "checkbox";
      check.dataset.key = key;
      check.checked = value(key);
      check.onchange = () => apply("自选", key, check.checked);
      label.append(check, field.labels[idx]);
      choices.append(label);
    });
    row.append(choices);
    let hint = "留空只发分享卡。原图包括仓库 README 截图。";
    if (value(cardMedia + "original_videos")) hint += "原视频优先于仅发封面，仍受大小和时长限制。";
    if (value(cardMedia + "audio") && !value(media + "send_douyin_music")) hint += "抖音图集配乐已关闭。";
    row.append(el("p", "", hint));
  } else {
    row.append(el("p", "", "沿用发送行为，已嵌入卡内的配图不重复发送。选「自选」可指定原图、原视频或音频。"));
  }
  box.append(row);
}
function appearance() {
  const box = card("文本内容", "text");
  field(box, meta + "fields", model.limits.summary ? "仅符合全局总结条件的内容会生成 AI 总结。" : "全局未选择总结类型，勾选 AI 总结也不会调用模型。");
  field(box, hot + "count", "填 0 关闭所有平台的热评。");
  const style = card("卡片样式", "image");
  field(style, meta + "render_to_image", "关闭时直接发送文字。", "将文字渲染为图片");
  const hasCards = Object.keys(platformNames()).some(id => outputFormat(id) === "card");
  if (hasCards) style.append(el("p", "", "已单独指定分享卡的平台使用各自的附加媒体组合。主题和排版对这些平台也生效。"));
  if (value(meta + "render_to_image") || hasCards) {
    if (value(meta + "render_to_image")) field(style, meta + "render_layout");
    field(style, meta + "render_style");
    if (hasCards || value(meta + "render_layout") === "分享卡") field(style, meta + "share_cover");
    if (value(meta + "render_to_image") && value(meta + "render_layout") === "分享卡") cardMediaField(style);
    field(style, meta + "render_separate_sections");
    for (const opt of ["render_font_family", "render_font_size", "render_line_spacing", "render_paragraph_spacing"]) field(style, meta + opt);
  }
  field(style, meta + "render_paginate", "同时影响长图和仓库 README 截图。");
}
function delivery() {
  const box = card("媒体发送", "image");
  for (const key of ["image_send_mode", "audio_send_mode", "interleave_images"]) field(box, media + key);
  field(box, media + "video_cover_only", "分享卡自选媒体时，是否另发原视频由分享卡设置决定。");
  field(box, media + "send_douyin_music", "分享卡自选媒体时，还需勾选「音频」。");
  const group = card("消息聚合", "send");
  field(group, pack + "mode", "归档不受聚合方式影响。");
  if (value(pack + "mode") === "按条件聚合") {
    for (const key of ["image_count", "video_count", "node_count"]) field(group, pack + "thresholds." + key, "达到此数量时聚合，填 0 忽略。");
  }
  field(group, pack + "forward_text_length", "合并转发时，每段最多 4000 个字符。");
}
function splitKey(key) {
  const pos = key.indexOf(separator);
  return [key.slice(0, pos), key.slice(pos + separator.length)];
}
function groupName(key) {
  return manual.get(key) || model.groups[key]?.name || directory[key] || model.seen[key] || "";
}
function renderList() {
  const filter = $("search").value.trim().toLowerCase();
  const list = $("groups");
  const keys = allGroups().filter(key => !$("custom-only").checked || !followsGlobal(key));
  $("global").classList.toggle("selected", !active);
  list.replaceChildren();
  for (const key of keys) {
    const [platform, id] = splitKey(key);
    const name = groupName(key) || "群聊 " + id;
    if (!(platform + " " + name + " " + id).toLowerCase().includes(filter)) continue;
    const row = button("", "scope" + (key === active ? " selected" : ""), () => switchTo(key));
    row.title = name + " · " + platform + " · " + id;
    const label = el("span", "group-label");
    label.append(el("b", "", name), el("small", "", platform + " · " + id));
    const tint = [...key].reduce((sum, c) => sum + c.codePointAt(0), 0) % 5;
    const avatar = el("span", "avatar t" + tint, groupName(key) ? Array.from(name)[0] : "#");
    avatar.setAttribute("aria-hidden", "true");
    row.append(avatar, label);
    if (!followsGlobal(key)) {
      const mark = el("span", "mark");
      mark.title = "已单独设置";
      mark.setAttribute("aria-label", mark.title);
      row.append(mark);
    }
    list.append(row);
  }
  $("count").textContent = list.childElementCount;
  if (!list.childElementCount) list.append(el("p", "empty", filter ? "没有匹配的群聊" : "暂无匹配群聊。可手动添加或在群内发送消息后刷新。"));
}
function menu(open) {
  $("sidebar").classList.toggle("open", open);
  $("menu").setAttribute("aria-expanded", String(open));
  $("shade").hidden = !open;
  document.querySelector("main").inert = open;
  $("sidebar").inert = !open && matchMedia("(max-width: 760px)").matches;
  if (open) $("search").focus();
}
function render() {
  $("title").textContent = active ? (groupName(active) || "群聊 " + splitKey(active)[1]) : "全局设置";

  renderList();
  renderPanel();
}
async function switchTo(key, name) {
  if (saving) return;
  if (key !== active && dirty() && !await confirmChange("放弃未保存的修改？", "切换设置范围后，当前修改将丢失。", "放弃并切换")) return;
  if (name !== undefined) {
    manual.set(key, name);
    $("custom-only").checked = false;
    $("search").value = "";
  }
  if (active !== key) {
    $("test-message").value = "";
    active = key;
    resetDraft();
    section = 0;
    platformFilter = "";
    platformCategory = "";
    clearVerdict();
    if (!model.groupError) showError(!active && !model.globalWritable ? "请在原生插件配置中修改全局设置。" : "");
  }
  menu(false);
  render();
  window.scrollTo(0, 0);
}

// 表单控件
function toggle(key, title) {
  const control = button("", "switch", () => {
    setValue(key, !value(key));
    renderPanel(key);
  });
  control.setAttribute("role", "switch");
  control.setAttribute("aria-label", title);
  control.setAttribute("aria-checked", String(value(key)));
  control.dataset.key = key;
  return control;
}
function resetField(keys) {
  const control = button("跟随全局", "reset-field", () => restore(keys), "undo");
  control.title = labelOf(units(keys)[0]) + " 跟随全局";
  control.setAttribute("aria-label", control.title);
  control.hidden = !keys.some(custom);
  return control;
}
function card(title, symbol, hint = "") {
  const box = el("section", "card");
  const heading = el("h2", "heading");
  heading.append(icon(symbol), title);
  if (hint) heading.append(el("small", "", hint));
  box.append(heading);
  $("panel").append(box);
  return box;
}
function tags(key, title, reset) {
  const numeric = key === "message.reaction.emoji_ids";
  const wrap = el("div", "tags");
  const input = el("input");
  input.setAttribute("aria-label", title);
  input.placeholder = numeric ? "输入 ID 后按回车" : "输入关键词后按回车";
  input.maxLength = numeric ? 16 : 128;
  if (numeric) input.inputMode = "numeric";
  function draw() {
    wrap.replaceChildren();
    for (const word of value(key)) {
      const chip = el("span", "chip", word);
      const remove = button("", "", () => {
        setValue(key, value(key).filter(item => item !== word));
        draw();
      }, "close");
      remove.setAttribute("aria-label", "移除 " + word);
      chip.append(remove);
      wrap.append(chip);
    }
    wrap.append(input);
    reset.hidden = !custom(key);
    if (!numeric) updateWarning();
  }
  function add() {
    const text = input.value.trim();
    if (!text) return;
    const item = numeric ? Number(text) : text;
    if (numeric && (!Number.isSafeInteger(item) || item < 1)) {
      notify("表情 ID 需要填写正整数。", true);
      input.value = "";
      return;
    }
    const next = [...new Set([...value(key), item])];
    input.value = "";
    if (next.length > (numeric ? 5 : 100)) return notify(numeric ? "最多添加 5 个表情。" : "最多添加 100 个关键词。", true);
    if (next.length === value(key).length) return;
    setValue(key, next);
    draw();
  }
  input.onblur = add;
  input.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      add();
      input.focus();
    }
  };
  draw();
  return wrap;
}
function checkbox(key, title, onChange) {
  const control = el("input");
  control.type = "checkbox";
  control.checked = value(key);
  control.setAttribute("aria-label", title);
  control.classList.toggle("changed", custom(key));
  control.onchange = () => {
    setValue(key, control.checked);
    control.classList.toggle("changed", custom(key));
    onChange();
  };
  return control;
}
function field(box, key, hint = "", title = model.fields[key].description) {
  const {type, labels} = model.fields[key];
  const options = model.fields[key].options.length ? model.fields[key].options : null;
  const row = el("div", "row");
  const text = el("div", "label", title);
  if (hint) text.append(el("p", "", hint));
  const right = el("div", "right");
  const keys = type === "list" && options ? options.map(item => key + "." + item) : [key];
  const reset = resetField(keys);
  if (keys.length > 1) {
    reset.title = title + "全部跟随全局";
    reset.setAttribute("aria-label", reset.title);
  }
  right.append(reset);
  row.append(text, right);
  if (type === "bool") right.append(toggle(key, title));
  else if (type === "list") {
    row.classList.add("stack");
    if (options) {
      const choices = el("div", "checks");
      keys.forEach((path, idx) => {
        const label = el("label");
        const name = labels[idx];
        label.append(checkbox(path, name, () => reset.hidden = !keys.some(custom)), name);
        choices.append(label);
      });
      row.append(choices);
    } else row.append(tags(key, title, reset));
  } else {
    const control = el(options ? "select" : ["int", "float"].includes(type) ? "input" : "textarea");
    control.setAttribute("aria-label", title);
    control.dataset.key = key;
    if (options) {
      for (const option of options) control.append(new Option(option, option));
      control.onchange = () => {
        setValue(key, control.value);
        renderPanel(key);
      };
    } else {
      if (["int", "float"].includes(type)) {
        control.type = "number";
        control.min = model.fields[key].slider.min ?? 0;
        control.max = model.fields[key].slider.max ?? 10000;
        control.step = model.fields[key].slider.step ?? 1;
      } else {
        control.rows = key.startsWith("message.opening.") ? 2 : 1;
        control.maxLength = 4000;
        row.classList.add("stack");
      }
      control.oninput = () => {
        const next = ["int", "float"].includes(type) ? control.valueAsNumber : control.value;
        setValue(key, next);
        reset.hidden = !custom(key);
      };
    }
    control.value = value(key);
    if (control.tagName === "TEXTAREA") row.append(control);
    else right.append(control);
  }
  box.append(row);
}

// 分类内容
function updateWarning() {
  const warning = $("no-trigger");
  if (warning) warning.hidden = value("trigger.auto_parse") && !value("trigger.reply_trigger") || value("trigger.keywords").length > 0;
}

// 对比和恢复都按实际保存的字段处理，关闭的上级开关不会藏起已有差异。
function labelOf(key) {
  if (key.startsWith("mode.")) return platformNames()[key.slice(5)] + " · 输出方式";
  if (model.fields[key]) return model.fields[key].description;
  const base = key.slice(0, key.lastIndexOf("."));
  const name = key.slice(base.length + 1);
  const field = model.fields[base];
  const label = field.labels[field.options.indexOf(name)] || name;
  return label + " · " + (base === hot + "excluded" ? "热评" : field.description);
}
function display(key, val) {
  if (typeof val === "boolean") return (key.startsWith(hot + "excluded.") ? !val : val) ? "开启" : "关闭";
  return (Array.isArray(val) ? val.join("、") : String(val)) || "留空";
}
function comparison(keys, saved = false) {
  const list = el("div", "comparisons");
  for (const key of units(keys)) {
    const row = el("div", "comparison");
    const before = describe(key, k => saved && !followsGlobal(active) && Object.hasOwn(initial(), k) ? initial()[k] : model.values[k]);
    const after = describe(key, value);
    const text = el("div", "", labelOf(key));
    const detail = el("p", "", before + " → " + after);
    if (follow && unitKeys(key).some(custom)) detail.append("（暂停使用）");
    else if (active && !unitKeys(key).some(custom)) detail.append("（跟随全局）");
    else if (active && after === describe(key, k => model.values[k])) detail.append("（固定此值）");
    text.append(detail);
    row.append(text);
    if (!saved) row.append(button(active ? "跟随全局" : "撤销", "quiet", () => restore(unitKeys(key)), "undo"));
    list.append(row);
  }
  return list;
}
function differences() {
  const keys = Object.keys(draft);
  const box = card(active ? "本群独立设置" : "尚未保存的全局修改", "tune");
  box.append(el("p", "", active ? "左侧是全局值，右侧是本群使用的值。跟随全局后，此项会随全局变化。" :
    "保存后，所有未单独设置这些选项的群聊和私聊都会使用新值。"));
  if (keys.length) {
    box.append(comparison(keys));
    if (active) box.append(button("整群恢复全局", "soft", async () => {
      if (await confirmChange("清除本群独立设置？", "保存后会删除本群的独立设置。若要保留，请直接打开上方的跟随开关。", "清除并跟随")) {
        follow = true;
        restore(keys);
      }
    }, "undo"));
  } else box.append(el("p", "empty", active ? "当前全部跟随全局。" : "暂无修改。"));
  if (active && changed().length) {
    card("本次修改", "tune").append(comparison(changed(), true));
  }
}
const tabs = [["平台输出", platforms], ["触发与命令", basic], ["消息样式", appearance], ["发送行为", delivery], ["差异", differences]];
function renderPanel(focusKey) {
  renderScope();
  $("tabs").replaceChildren();
  $("panel").replaceChildren();
  if (follow) {
    actions();
    return;
  }
  tabs.forEach(([name, fn], idx) => {
    const tab = button(name, idx === section ? "active" : "", () => {
      section = idx;
      renderPanel();
      $("tabs").children[idx].focus({preventScroll: true});
      window.scrollTo(0, 0);
    });
    tab.setAttribute("aria-pressed", String(idx === section));
    $("tabs").append(tab);
  });
  tabs[section][1]();
  actions();
  if (focusKey) $("panel").querySelector('[data-key="' + focusKey + '"]')?.focus({preventScroll: true});
}

// 消息预览只使用示例素材，平台、字段和触发条件来自当前草稿。
function platformIcon(id, name) {
  const marks = {
    bilibili: ["#db547d", "M8 3l3 3m5-3-3 3M4 7h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V9q0-2 2-2M8 12v3m8-3v3"],
    douyin: ["#212128", "M14 4v12a4 4 0 1 1-4-4M14 4q1 5 6 5"],
    kuaishou: ["#e26331", "M11 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0m9 0a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M4 13h11v7H4zm12 3 4-2v6l-4-2"],
    netease: ["#d33736", "M15 3q-7 1-2 10a3 3 0 1 1-4-2q6-4 8 2 2 6-5 7a8 8 0 1 1 8-9"],
    youtube: ["#d9342f", "M5 5h14q3 0 3 7t-3 7H5q-3 0-3-7t3-7m5 4 5 3-5 3z"],
    twitter: ["#232223","M4 4h5l11 16h-5zM4 20l6-7m4-4 6-5"],
    hongguo: ["#dc4338", "M7 8q5-2 10 0c7 5 2 13-5 13S0 13 7 8M12 7Q8 7 8 3q4 0 4 4l4-4M10 11l5 3-5 3z"],
    ximalaya: ["#e07631","M4 10v5m4-9v13m4-16v18m4-15v12m4-8v4"],
  };
  const mark = el("span", "platform-icon");
  if (marks[id]) {
    mark.style.background = marks[id][0];
    const svg = icon("image");
    svg.firstChild.setAttribute("d", marks[id][1]);
    mark.append(svg);
  } else {
    const colors = {acfun:"#c94147", weibo:"#db4337",xiaohongshu:"#de3452",wechat:"#318952",zhihu:"#3677bc", github:"#353439", tiktok:"#25252a", steam:"#315571"};
    mark.style.background = colors[id] || "#766e65";
    mark.textContent = id === "acfun" ? "Ac" : Array.from(name)[0];
  }
  return mark;
}
function choosePlatform(id) {
  $("sample-platform").value = id;
  $("preview-home").scrollTop = 0;
  const items = $("sample-type");
  const previous = items.value;
  items.replaceChildren();
  const audio = ["netease", "ximalaya"].includes(id);
  if (modeKeys(id).length === 3) items.append(new Option("视频", "video"));
  if (audio) items.append(new Option("音频", "audio"));
  if (conversationOnly(id)) items.append(new Option("对话", "conversation"));
  else items.append(new Option("图文", "post"), new Option("纯文字", "text"));
  if ([...items.options].some(opt => opt.value === previous)) items.value = previous;
  preview();
}
function preview() {
  if (!$("sample-platform").value) return;
  const id = $("sample-platform").value;
  const name = platformNames()[id];
  const type = $("sample-type").value;
  const video = type === "video";
  const audio = type === "audio";
  const mode = modeIndex(id);
  const text = modes[mode][1] && !(video && mode === 4);
  const rich = modes[mode][2] && type !== "text";
  const format = outputFormat(id);
  const selected = cardSelection(id);
  const card = text && selected !== null;
  const attach = key => !card || selected.includes("card_" + key);
  const cover = video && !card && value(media + "video_cover_only");
  const rendered = card || (text && format !== "plain" && value(meta + "render_to_image"));
  const share = card || (rendered && value(meta + "render_layout") === "分享卡");
  const comments = text && Object.hasOwn(model.values, hotKey(id)) && !value(hotKey(id)) && value(hot + "count");
  const example = $("example");
  const keywords = value("trigger.keywords");
  example.replaceChildren();
  const stop = reason => example.append(el("p", "empty", reason));
  if (!value("trigger.enabled")) return stop("当前已暂停媒体解析。");
  if (!mode) return stop(name + " 已关闭，不会解析此链接。");
  if (!value("trigger.auto_parse") && !keywords.length) return stop("自动解析已关闭，且没有触发关键词。");
  const prompt = (value("trigger.auto_parse") ? "" : keywords[0] + " ") + name + "分享链接";
  example.append(el("div", "question", prompt));
  const author = el("div", "bot-name");
  const logo = el("img");
  logo.alt = "";
  logo.src = "./mark.svg";
  author.append(logo, "媒体解析");
  example.append(author);
  if (value("message.quote_user_message")) example.append(el("p", "quoted", prompt));
  if (value("message.opening.enable")) example.append(el("p", "opening", value("message.opening.content")));
  const node = el("div", "reply");
  if (rendered) {
    const index = model.fields[meta + "render_style"].options.indexOf(value(meta + "render_style"));
    node.classList.add("theme", "theme" + index);
    node.style.fontSize = Math.max(12, Math.min(21, value(meta + "render_font_size") * .57)) + "px";
    node.style.lineHeight = value(meta + "render_line_spacing");
    node.style.gap = value(meta + "render_paragraph_spacing") + "em";
    node.style.fontFamily = {"思源黑体":"sans-serif", "霞鹜文楷":"KaiTi,serif", "思源宋体":"SimSun,serif"}[value(meta + "render_font_family")];
  }
  const field = key => text && value(meta + "fields." + key);
  if (type === "conversation") {
    if (!field("body")) return stop("请在文本字段中开启「简介/正文」。");
    const turns = [["用户", "为什么日落时天空会变红？"], ["AI", "傍晚阳光穿过的大气层更厚，蓝光更容易被散射，留下的红光和橙光就更明显。"]];
    const packing = value(pack + "mode");
    if (rendered || packing === "全部聚合") {
      node.append(el("small", "", rendered ? "AI 对话分享 · 2 条消息" : "合并转发"));
      for (const [role, content] of turns) node.append(el("strong", "", role), el("span", "", content));
      example.append(node);
    } else {
      for (const [role, content] of turns) example.append(el("div", "reply", "【" + role + "】" + content));
    }
    if (packing === "按条件聚合") example.append(el("p", "notes", packing));
    return;
  }
  if (field("title")) node.append(el("strong", "", "山湖日记 · 追一场日落"));
  const info = [field("author") && "林间来信", field("timestamp") && "昨天 18:26"].filter(Boolean);
  if (info.length) node.append(el("small", "", info.join("  ·  ")));
  if (field("body")) node.append(el("span", "", "沿着湖岸走到傍晚，等到了最后一束光。"));
  if (field("original_link")) node.append(el("small", "link", name + " · 原始链接"));
  if (field("summary") && model.limits.summary) node.append(el("span", "", "AI 总结 · 湖畔的日落与归舟"));
  if (node.childElementCount) example.append(node);
  if (rich) {
    if (audio) {
      if (attach("audio")) example.append(el("div", "audio", value(media + "audio_send_mode") === "文件" ? "山湖日记.mp3" : "语音 · 36 秒"));
    } else if (card) {
      if (value(meta + "share_cover")) {
        node.append(el("div", "scene"));
        if (!node.isConnected) example.append(node);
      }
      if (attach(video ? "original_videos" : "original_images")) {
        const original = el("div", "scene");
        if (video) original.append(icon("play"));
        original.append(el("span", "", video ? "原视频 · 01:24" : "原图"));
        example.append(original);
      }
    } else {
      const picture = el("div", "scene");
      if (video && !cover) picture.append(icon("play"), el("span", "", "01:24"));
      if (share && value(meta + "share_cover") && (!video || cover) && node.isConnected) node.append(picture);
      else {
        if (share && video && !cover && value(meta + "share_cover") && node.isConnected) node.append(el("div", "scene"));
        example.append(picture);
      }
    }
  }
  if (comments) {
    const comment = el("div", "comment", "热评 · 这片湖像一幅画。");
    if (rendered && value(meta + "render_separate_sections")) {
      comment.className = node.className;
      comment.style.cssText = node.style.cssText;
      example.append(comment);
    } else if (rendered && node.isConnected) node.append(comment);
    else example.append(comment);
  }
  if (!node.childElementCount && !comments && !example.querySelector(".scene,.audio")) {
    return stop("此示例没有可发送的内容，请检查输出方式和文本字段。");
  }
  const notes = [];
  if (card) {
    const extra = video ? "原视频" : audio ? "音频" : "原图";
    const include = type !== "text" && attach(video ? "original_videos" : audio ? "audio" : "original_images");
    const music = type === "post" && id === "douyin" && attach("audio") && value(media + "send_douyin_music");
    if (include) notes.push("分享卡后另发" + extra);
    else if (!music) notes.push("仅分享卡");
  }
  if (cover && rich) notes.push("仅发视频封面");
  if (comments) notes.push("最多 " + comments + " 条热评");
  if (type === "post" && rich && id === "douyin" && attach("audio") && value(media + "send_douyin_music")) notes.push("有独立配乐时附送" + value(media + "audio_send_mode"));
  if (type === "post" && rich && attach("original_images") && (card || !share || !value(meta + "share_cover"))) notes.push(value(media + "image_send_mode"));
  if (mode === 4) notes.push(video ? "视频省略文本" : "帖子保留正文");
  if (value(pack + "mode") !== "不聚合") notes.push(value(pack + "mode"));
  if (notes.length) example.append(el("p", "notes", notes.join(" · ")));
}
// 宿主交互
async function refreshGroups() {
  $("refresh").disabled = true;
  $("discovery").hidden = true;
  try {
    const data = await bridge.apiGet("groups");
    if (!data.platforms) throw new Error();
    directory = data.groups;
    $("platform-list").replaceChildren();
    for (const [id, name] of Object.entries(data.platforms)) {
      $("platform-list").append(new Option(name, id));
    }
    if (data.failed) {
      $("discovery").textContent = "部分机器人未返回群聊，可手动添加。";
      $("discovery").hidden = false;
    }
    renderList();
  } catch {
    $("discovery").textContent = "群聊同步失败，仍可手动添加。";
    $("discovery").hidden = false;
  } finally {
    $("refresh").disabled = false;
  }
}
async function load() {
  if (!bridge) {
    $("loading").textContent = "请从 AstrBot 的「扩展功能」打开媒体解析设置。";
    return;
  }
  try {
    await bridge.ready();
    const data = await bridge.apiGet("settings");
    if (!data.revision) throw new Error();
    model = data;
    setup();
    $("loading").hidden = true;
    $("editor").hidden = false;
    menu(false);
    render();
    await refreshGroups();
  } catch {
    $("loading").hidden = false;
    $("loading").replaceChildren("无法读取配置，请确认插件已启用。 ", button("重试", "soft", load));
  }
}

// 常用修改可以跨群复用，只合并所选分类，保留目标群的其他设置。
const categories = [
  ["平台与热评", ["parsers.", hot]], ["触发与回应", ["trigger.", "message.opening.", "message.reaction.", "message.quote_user_message"]],
  ["引用命令", ["message.archive.", meta + "original_keyword", meta + "link_keyword"]],
  ["消息样式", [meta]], ["发送行为", [media, pack]]
];
function batchEditor() {
  const dialog = $("batch");
  const selected = new Set();
  const fields = new Set();
  $("batch-options").replaceChildren();
  $("batch-description").textContent = "从「" + fullName(active) + "」复制已保存的独立设置。只覆盖同名选项，其他设置保留。";
  const include = (parent, title, checked, change) => {
    const row = el("label");
    const check = el("input");
    check.type = "checkbox";
    check.checked = checked;
    check.onchange = () => { change(check.checked); status(); };
    row.append(check, title);
    parent.append(row);
  };
  const status = () => {
    $("batch-status").textContent = "已选 " + selected.size + " 个群聊，共 " + units([...fields]).length + " 项设置";
    $("apply").disabled = !selected.size || !fields.size;
  };
  categories.forEach(([title], i) => {
    const keys = Object.keys(draft).filter(key => categories.findIndex(([, prefixes]) => prefixes.some(p => key.startsWith(p))) === i);
    if (!keys.length) return;
    keys.forEach(k => fields.add(k));
    include($("batch-options"), title + " (" + units(keys).length + ")", true, on => keys.forEach(k => on ? fields.add(k) : fields.delete(k)));
  });
  function targets() {
    const list = $("targets");
    list.replaceChildren();
    const filter = $("target-filter").value.toLowerCase().trim();
    const keys = allGroups().filter(k => k !== active && (fullName(k) + " " + k).toLowerCase().includes(filter));
    if (!keys.length) list.append(el("p", "empty", "没有可选的群聊。可先在侧栏添加群聊。"));
    else include(list, "全选当前结果 (" + keys.length + ")", keys.every(k => selected.has(k)), on => {
      keys.forEach(k => on ? selected.add(k) : selected.delete(k));
      targets();
    });
    for (const key of keys) include(list, fullName(key) + " · " + splitKey(key).join(" / "), selected.has(key), on => {
      if (on) selected.add(key);
      else selected.delete(key);
      list.querySelector("input").checked = keys.every(k => selected.has(k));
    });
  }
  $("target-filter").value = "";
  $("target-filter").oninput = targets;
  $("cancel-batch").onclick = () => dialog.close();
  $("apply").onclick = async () => {
    const groups = {};
    const review = el("div");
    for (const key of selected) {
      const values = {...model.groups[key]?.values};
      const replaced = [];
      for (const path of fields) {
        if (Object.hasOwn(values, path) && !equal(values[path], draft[path])) replaced.push(path);
        values[path] = draft[path];
      }
      const activation = followsGlobal(key) ? (model.groups[key] ? "关闭跟随并恢复已保留的设置，" : "关闭跟随，") : "";
      review.append(el("p", "comparison", fullName(key) + " · " + splitKey(key).join(" / ") + "　" +
        activation + "覆盖 " + units(replaced).length + " 项已有设置"));
      groups[key] = {name: groupName(key), follow:false, values};
    }
    for (const key of units([...fields])) review.append(el("p", "", labelOf(key) + " · " + describe(key, value)));
    if (!await confirmChange("保存到 " + selected.size + " 个群聊？", "将复制以下 " + units([...fields]).length + " 项，保存后各群可独立调整。", "确认应用", review)) return;
    dialog.close();
    await persist({groups});
  };
  targets();
  status();
  dialog.showModal();
}
function showError(message) {
  const box = $("error");
  box.hidden = !message;
  box.replaceChildren(message || "");
  if (message) {
    box.append(button("重新载入", "quiet", async () => {
      if (!dirty() || await confirmChange("放弃当前修改？", "重新读取已保存的设置。", "重新载入")) {
        resetDraft();
        location.reload();
      }
    }));
    box.scrollIntoView({block:"nearest"});
  }
}
async function persist(payload) {
  if (saving) return;
  saving = true;
  actions();
  $("editor").inert = true;
  try {
    const data = await bridge.apiPost("settings", {...payload, revision:model.revision});
    if (data.error) return showError(data.error);
    if (!data.revision || !data.values) throw new Error();
    model = data;
    resetDraft();
    showError("");
    clearVerdict();
    render();
    notify(payload.groups ? "已保存 " + Object.keys(payload.groups).length + " 个群聊的设置" : "全局设置已保存");
  } catch {
    showError("保存结果未知，草稿已保留。请检查连接后重试，或重新载入核对。");
  } finally {
    saving = false;
    $("editor").inert = false;
    actions();
  }
}
$("save").onclick = async () => {
  if (!dirty() || saving) return;
  for (const [key, val] of Object.entries(draft)) {
    const field = model.fields[key];
    if (!field) continue;
    const {min = 0, max = 10000} = field.slider;
    if (typeof val === "number" && (!Number.isFinite(val) || val < min || val > max || field.type === "int" && !Number.isInteger(val))) {
      return notify(field.description + "需要填写 " + min + " 至 " + max + " 的有效数字。", true);
    }
    if (key.startsWith("message.opening.") && typeof val === "string" && !val.trim()) return notify("请填写开场语内容。", true);
  }
  const changes = followChanged() ? [...Object.keys(initial()), ...Object.keys(draft)] : changed();
  const title = active ? "保存「" + fullName(active) + "」的修改？" : "更新全局设置？";
  let body = active ? splitKey(active).join(" · ") + "，仅修改本群。" :
    "将更新私聊和跟随全局的群聊。独立设置的值保持不变。";
  if (followChanged()) {
    if (!follow) body += "关闭跟随，启用本群独立设置。未修改的选项继续使用全局值。";
    else if (Object.keys(draft).length) body += "开启跟随，保留本群的独立设置。";
    else body += changes.length ? "清除独立设置，跟随全局配置。" : "本群将跟随全局配置。";
  }
  if (!await confirmChange(title, body, "确认保存", comparison(changes, true))) return;
  await persist(active ? {groups:{[active]:{name:groupName(active), follow, values:draft}}} : {values:draft});
};
$("copy").onclick = batchEditor;
$("custom-only").onchange = renderList;
$("show-preview").onclick = () => {
  $("preview-modal").append($("preview"));
  $("preview-modal").showModal();
};
$("close-preview").onclick = () => $("preview-modal").close();
$("preview-modal").onclose = () => $("preview-home").append($("preview"));
$("sample-platform").onchange = event => choosePlatform(event.target.value);
$("sample-type").onchange = preview;
$("test-message").oninput = clearVerdict;
$("check").onclick = async () => {
  const text = $("test-message").value.trim();
  if (!text) return $("test-message").focus();
  const version = ++testVersion;
  $("check").disabled = true;
  try {
    const data = await bridge.apiPost("check", {text, follow, values:draft, revision:model.revision});
    if (version !== testVersion) return;
    const hits = (data.platforms || []).filter(id => Object.hasOwn(platformNames(), id));
    const names = hits.map(id => platformNames()[id] + "（" + outputLabel(id) + "）");
    $("verdict").textContent = data.error || [names.join("、"), data.message].filter(Boolean).join("。");
    if (hits.length) {
      choosePlatform(hits[0]);
      $("verdict").scrollIntoView({block:"nearest"});
    }
  } catch {
    if (version === testVersion) $("verdict").textContent = "检查失败，请确认插件连接。";
  } finally {
    $("check").disabled = false;
  }
};
function setup() {
  $("sample-platform").replaceChildren();
  for (const [id, name] of Object.entries(platformNames())) $("sample-platform").append(new Option(name, id));
  choosePlatform("bilibili");
  const l = model.limits;
  const limit = (x, unit) => x ? x + " " + unit : "未设上限";
  $("limits").replaceChildren();
  for (const [key, info] of [
    ["视频大小", limit(l.video, "MB")], ["视频时长", limit(l.duration, "秒")],
    ["音频大小", limit(l.audio, "MB")], ["归档大小", limit(l.archive, "MB")],
    ["权限名单", l.permissions], ["解析频率限制", l.rate], ["翻译", l.translation], ["AI 总结", l.summary]
  ]) {
    const line = el("p", "limit", key);
    line.append(el("span", "", typeof info === "boolean" ? info ? "已开启" : "未开启" : info));
    $("limits").append(line);
  }
  $("limits").append(el("p", "", "请在 AstrBot 原生插件配置中管理以上选项、平台凭据、代理与模型。"));
  if (model.groupError) showError("群聊文件读取异常，已停止写入。请检查插件日志。");
  else if (!model.globalWritable) showError("请在原生插件配置中修改全局设置。");
}
$("undo").onclick = () => { resetDraft(); clearVerdict(); renderPanel(); };
$("view-global").onclick = () => switchTo("");
$("follow").onclick = async () => {
  if (!active || saving) return;
  if (!follow && changed().length) {
    if (!await confirmChange("放弃未保存的独立设置？", "开启跟随后只保留本群上次保存的设置。", "放弃并跟随")) return;
    draft = {...initial()};
  }
  follow = !follow;
  section = 0;
  platformFilter = "";
  platformCategory = "";
  clearVerdict();
  renderPanel();
  window.scrollTo(0, 0);
};
$("global").onclick = () => switchTo("");
$("search").oninput = renderList;
$("refresh").onclick = async () => {
  try {
    const data = await bridge.apiGet("settings");
    if (data.seen) model.seen = data.seen;
    renderList();
  } catch { notify("无法更新最近群聊。", true); }
  await refreshGroups();
};
$("menu").onclick = () => menu(true);
$("close-menu").onclick = $("shade").onclick = () => menu(false);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !document.querySelector("dialog[open]")) menu(false);
});
matchMedia("(max-width: 760px)").onchange = () => menu(false);
$("add").onclick = () => {
  $("new-group").reset();
  const options = $("platform-list").options;
  if (options.length === 1) $("platform").value = options[0].value;
  $("add-dialog").showModal();
};
$("cancel-add").onclick = () => $("add-dialog").close();
$("new-group").onsubmit = event => {
  event.preventDefault();
  const platform = $("platform").value.trim();
  const id = $("group-id").value.trim();
  if (!platform || !id) return;
  $("add-dialog").close();
  switchTo(platform + separator + id, $("group-name").value.trim());
};
window.addEventListener("beforeunload", event => {
  if (model && dirty()) {
    event.preventDefault();
    event.returnValue = true;
  }
});
$("sidebar").inert = true;
load();
