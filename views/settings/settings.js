"use strict";

const bridge = window.AstrBotPluginView;
const $ = id => document.getElementById(id);
const paths = {
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2C6 7 6 17 12 22c6-5 6-15 0-20",
  right: "m9 6 6 6-6 6", plus: "M5 12h14M12 5v14", close: "m6 6 12 12M18 6 6 18",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0m-2 6 6 6",
  refresh: "M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5M4 14a8 8 0 0 0 14 4l3-3m0 5v-5h-5",
  undo: "M3 5v6h6M3 11a9 9 0 1 1 2 7", menu: "M3 5h18M3 12h18M3 19h18",
  save: "M5 3h11l5 5v11q0 2-2 2H5q-2 0-2-2V5q0-2 2-2Zm3 0v6h7V3M7 21v-7h10v7",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5M12 7v.3",
  tune: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  grid: "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z",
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
function confirmChange(title, body, action) {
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
let section = 0;
let saving = false;
let directory = {};
let platformFilter = "";
const manual = new Map();
const separator = ":GroupMessage:";
const initial = () => active ? model.groups[active]?.values ?? {} : {};
const value = key => Object.hasOwn(draft, key) ? draft[key] : model.values[key];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const custom = key => Boolean(active && Object.hasOwn(draft, key));
function dirty() {
  const old = initial();
  return Object.keys(draft).length !== Object.keys(old).length ||
    Object.keys(draft).some(key => !equal(draft[key], old[key]));
}
function actions() {
  const changed = dirty();
  $("save").disabled = saving || !changed;
  $("save-text").textContent = saving ? "保存中…" : "保存设置";
  $("undo").hidden = !changed || saving;
  $("reset").hidden = !active || !Object.keys(draft).length;
  if (active) {
    const [platform, id] = splitKey(active);
    const count = Object.keys(draft).length;
    $("description").textContent = platform + " · " + id + "　" + (count ? count + " 项独立设置，其余跟随全局" : "全部跟随全局设置");
  }
}
function setValue(key, next) {
  if (!Object.hasOwn(initial(), key) && equal(next, model.values[key])) delete draft[key];
  else draft[key] = next;
  actions();
}
function restore(keys) {
  for (const key of keys) delete draft[key];
  renderPanel();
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
  const keys = [...new Set([...Object.keys(model.groups), ...manual.keys(), ...Object.keys(directory), ...Object.keys(model.seen)])];
  $("global").classList.toggle("selected", !active);
  $("count").textContent = keys.length;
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
    if (model.groups[key]) {
      const mark = el("span", "mark");
      mark.title = "已单独设置";
      mark.setAttribute("aria-label", mark.title);
      row.append(mark);
    }
    list.append(row);
  }
  if (!list.childElementCount) list.append(el("p", "empty", filter ? "没有匹配的群聊" : "暂未发现群聊。可点击 ＋ 手动添加，或在群内发送消息后刷新。"));
}
function menu(open) {
  $("sidebar").classList.toggle("open", open);
  $("menu").setAttribute("aria-expanded", String(open));
  $("shade").hidden = !open;
  document.querySelector("main").inert = open;
  if (open) $("search").focus();
}
function render() {
  $("title").textContent = active ? (groupName(active) || "群聊 " + splitKey(active)[1]) : "全局设置";
  if (!active) $("description").textContent = "适用于私聊和所有未单独设置的群聊";
  renderList();
  renderPanel();
}
async function switchTo(key, name) {
  if (saving) return;
  if (key !== active && dirty() && !await confirmChange("放弃未保存的修改？", "切换设置范围后，当前修改将丢失。", "放弃并切换")) return;
  if (name !== undefined) {
    manual.set(key, name);
    $("search").value = "";
  }
  if (active !== key) {
    active = key;
    draft = {...initial()};
    section = 0;
    platformFilter = "";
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
  control.title = "取消这项独立设置";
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
    const control = el(options ? "select" : type === "int" ? "input" : "textarea");
    control.setAttribute("aria-label", title);
    control.dataset.key = key;
    if (options) {
      for (const option of options) control.append(new Option(option, option));
      control.onchange = () => {
        setValue(key, control.value);
        renderPanel(key);
      };
    } else {
      if (type === "int") {
        control.type = "number";
        control.min = 0;
        control.max = 10000;
      } else {
        control.maxLength = 4000;
        row.classList.add("stack");
      }
      control.oninput = () => {
        const next = type === "int" ? control.valueAsNumber : control.value;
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
  if (warning) warning.hidden = value("trigger.auto_parse") || value("trigger.keywords").length > 0;
}
function basic() {
  const on = value("trigger.enabled");
  const hero = el("section", "hero" + (on ? "" : " off"));
  const art = el("img");
  art.src = "./media.svg";
  art.alt = "";
  const status = el("div");
  const count = model.fields["parsers.text_platforms"].options.filter(id =>
    value("parsers.text_platforms." + id) || value("parsers.media_platforms." + id)).length;
  status.append(el("h2", "", on ? "媒体解析已开启" : "媒体解析已关闭"),
    el("p", "", on ? "已启用 " + count + " 个平台" : "暂停解析、引用取图与归档"));
  const right = el("div", "right");
  right.append(resetField(["trigger.enabled"]), toggle("trigger.enabled", "启用媒体解析"));
  hero.append(art, status, right);
  $("panel").append(hero);
  const box = card("触发方式", "bolt");
  field(box, "trigger.auto_parse", "识别消息中的分享链接，直接发送解析结果。");
  field(box, "trigger.reply_trigger", "引用含链接的消息并发送关键词，即可触发解析。", "回复触发解析");
  field(box, "trigger.keywords", "关闭自动解析或使用回复触发时，消息中需包含任一关键词。");
  const warning = el("p", "warning", "自动解析已关闭，需添加关键词才能手动触发解析。");
  warning.id = "no-trigger";
  box.append(warning);
  updateWarning();
  const compose = card("消息回应", "chat");
  field(compose, "message.quote_user_message", "发送结果时引用原消息。", "引用用户消息");
  field(compose, "message.opening.enable", "开始处理每条链接时发送提示。");
  if (value("message.opening.enable")) {
    field(compose, "message.opening.content");
    field(compose, "message.opening.archive_content");
  }
  field(compose, "message.reaction.enable", "仅适用于支持表情回应的 OneBot 群聊。", "识别链接后回应表情");
  if (value("message.reaction.enable")) {
    field(compose, "message.reaction.emoji_ids", "例如 76 为赞，66 为爱心。最多添加 5 个。", "回应表情 ID");
    field(compose, "message.reaction.strategy");
  }
}
const columns = [
  ["parsers.text_platforms", "文本"], ["parsers.media_platforms", "媒体"],
  ["parsers.video_without_text", "视频直发"], ["message.hot_comments.excluded", "热评"],
];
function platforms() {
  const box = card("平台输出", "grid", active ? "描边项为本群独立设置" : "按平台选择发送内容");
  const tools = el("div", "table-tools");
  const search = el("label", "search");
  const input = el("input");
  input.type = "search";
  input.placeholder = "搜索平台";
  input.setAttribute("aria-label", "搜索平台");
  input.value = platformFilter;
  input.oninput = () => { platformFilter = input.value; draw(); };
  search.append(icon("search"), input);
  tools.append(search, el("p", "", "文本和媒体都取消勾选时，停止解析该平台。"));
  const wrap = el("div", "table-wrap");
  const table = el("table");
  const header = table.createTHead().insertRow();
  for (const title of ["平台", ...columns.map(col => col[1])]) {
    const cell = el("th", "", title.slice(0, 2));
    if (title.length > 2) cell.append(el("span", "", title.slice(2)));
    header.append(cell);
  }
  const body = table.createTBody();
  const titles = {bilibili: "国内视频与音频", weibo: "国内资讯", tiktok: "国外视频", steam: "国外资讯"};
  const {options, labels} = model.fields["parsers.text_platforms"];
  function draw() {
    body.replaceChildren();
    let group = "";
    options.forEach((id, idx) => {
      if (titles[id]) group = titles[id];
      const name = labels[idx];
      if (!(name + " " + id).toLowerCase().includes(platformFilter.trim().toLowerCase())) return;
      if (group) {
        const head = body.insertRow();
        head.className = "section";
        const cell = head.insertCell();
        cell.colSpan = columns.length + 1;
        cell.textContent = group;
        group = "";
      }
      const row = body.insertRow();
      const label = row.insertCell();
      label.textContent = name;
      const keys = columns.map(([key]) => key + "." + id);
      const reset = button("", "", () => restore(keys), "undo");
      reset.title = name + " 跟随全局";
      reset.setAttribute("aria-label", reset.title);
      reset.hidden = !keys.some(custom);
      label.append(reset);
      columns.forEach(([base, caption], col) => {
        const cell = row.insertCell();
        if (!model.fields[base].options.includes(id)) return;
        const key = keys[col];
        const control = checkbox(key, name + " " + caption, () => reset.hidden = !keys.some(custom));
        if (base === "message.hot_comments.excluded") {
          control.checked = !value(key);
          control.onchange = () => {
            setValue(key, !control.checked);
            control.classList.toggle("changed", custom(key));
            reset.hidden = !keys.some(custom);
          };
        }
        cell.append(control);
      });
    });
    if (!body.rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = columns.length + 1;
      cell.textContent = "没有匹配的平台";
    }
  }
  draw();
  wrap.append(table);
  box.append(tools, wrap);
  const note = el("p", "table-note", "视频直发仅在同时选中文本与媒体时生效。热评需开启文本并设置条数。");
  box.append(note);
}
function appearance() {
  const box = card("文本内容", "text");
  field(box, "message.text_metadata.fields", "生成 AI 总结还需在插件配置中选择总结类型。");
  field(box, "message.hot_comments.count", "填写 0 可关闭所有平台的热评。", "热评条数");
  const style = card("卡片样式", "image");
  field(style, "message.text_metadata.render_to_image", "关闭时直接发送文字。", "将文字渲染为图片");
  if (value("message.text_metadata.render_to_image")) {
    field(style, "message.text_metadata.render_layout");
    field(style, "message.text_metadata.render_style");
    if (value("message.text_metadata.render_layout") === "分享卡") field(style, "message.text_metadata.share_cover");
    field(style, "message.text_metadata.render_separate_sections");
  }
}
function delivery() {
  const box = card("媒体发送", "image");
  for (const key of ["image_send_mode", "audio_send_mode", "interleave_images", "video_cover_only", "send_douyin_music"]) {
    field(box, "message.media_display." + key);
  }
  const pack = card("消息聚合", "send");
  field(pack, "message.packing.mode", "选择何时将多个消息节点合并转发。");
  if (value("message.packing.mode") === "按条件聚合") {
    for (const key of ["image_count", "video_count", "node_count"]) {
      field(pack, "message.packing.thresholds." + key, "达到此数量时聚合，填写 0 忽略此条件。");
    }
  }
}
const tabs = [["基础设置", "tune", basic], ["平台输出", "grid", platforms], ["消息样式", "image", appearance], ["发送行为", "send", delivery]];
function renderPanel(focusKey) {
  const previous = $("panel").querySelector(".table-wrap")?.scrollTop ?? 0;
  $("tabs").replaceChildren();
  tabs.forEach(([name, symbol], idx) => {
    const tab = button(name, idx === section ? "active" : "", () => {
      section = idx;
      renderPanel();
      $("tabs").children[idx].focus({preventScroll: true});
    }, symbol);
    tab.setAttribute("aria-pressed", String(idx === section));
    $("tabs").append(tab);
  });
  $("panel").replaceChildren();
  tabs[section][2]();
  actions();
  const table = $("panel").querySelector(".table-wrap");
  if (table) table.scrollTop = previous;
  if (focusKey) $("panel").querySelector('[data-key="' + focusKey + '"]')?.focus({preventScroll: true});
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
    $("loading").hidden = true;
    $("editor").hidden = false;
    $("sidebar").inert = false;
    render();
    await refreshGroups();
  } catch {
    $("loading").hidden = false;
    $("loading").replaceChildren("无法读取配置，请确认插件已启用。 ", button("重试", "soft", load));
  }
}
$("save").onclick = async () => {
  if (!dirty() || saving) return;
  for (const [key, val] of Object.entries(draft)) {
    if (typeof val === "number" && (!Number.isInteger(val) || val < 0 || val > 10000)) {
      return notify(model.fields[key].description + "需要填写 0 至 10000 的整数。", true);
    }
    if (typeof val === "string" && !val.trim()) return notify("请填写开场语内容。", true);
  }
  saving = true;
  actions();
  $("panel").inert = true;
  $("tabs").inert = true;
  $("reset").disabled = true;
  try {
    const data = await bridge.apiPost("settings", {
      key: active, revision: model.revision, name: active ? groupName(active) : "", values: draft,
    });
    if (data.error) return notify(data.error, true);
    if (!data.revision || !data.values) throw new Error();
    model = data;
    draft = {...initial()};
    render();
    notify(active ? "本群设置已保存" : "全局设置已保存");
  } catch {
    notify("保存失败，请检查连接后重试。当前修改已保留。", true);
  } finally {
    saving = false;
    $("panel").inert = false;
    $("tabs").inert = false;
    $("reset").disabled = false;
    actions();
  }
};
$("reset").onclick = async () => {
  if (await confirmChange("恢复全局设置？", "本群所有独立选项将被清除，保存后生效。", "恢复全局")) {
    draft = {};
    renderPanel();
  }
};
$("undo").onclick = () => { draft = {...initial()}; renderPanel(); };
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
