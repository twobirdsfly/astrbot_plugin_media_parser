// 调整 B 站网页播放器收到的媒体候选地址顺序。
(() => {
  "use strict";

  const PLAY_API = /^https:\/\/(?:api|www)\.bilibili\.com\/(?:x\/player\/(?:wbi\/)?playurl|pgc\/player\/web\/(?:v2\/)?playurl)(?:[?#]|$)/;
  const UPOS_HOST = /^upos-[a-z0-9-]+\.bilivideo\.(?:com|cn)$/i;

  function is_upos(value) {
    if (typeof value !== "string" || !/^(?:https?:)?\/\//i.test(value)) return false;
    try {
      return UPOS_HOST.test(new URL(value, location.href).hostname);
    } catch {
      return false;
    }
  }

  function prefer_cdn(stream) {
    if (!stream || typeof stream !== "object") return false;
    const primary_keys = ["baseUrl", "base_url", "url"].filter(key => typeof stream[key] === "string");
    const backup_keys = ["backupUrl", "backup_url"].filter(key => Array.isArray(stream[key]));
    if (!primary_keys.length || !backup_keys.length) return false;

    // 两套字段名可能同时存在，按完整地址去重以保留不同的签名。
    const ordered = primary_keys.map(key => stream[key]);
    for (const key of backup_keys) {
      ordered.push(...stream[key]);
    }
    const candidates = new Set(ordered.filter(url => typeof url === "string" && url));
    const preferred = [];
    const others = [];
    for (const url of candidates) {
      (is_upos(url) ? preferred : others).push(url);
    }
    if (!preferred.length || !others.length) return false;

    const [primary, ...backups] = preferred.concat(others);
    const matches = backup_keys.every(key => stream[key].length === backups.length
      && backups.every((url, index) => url === stream[key][index]));
    if (matches && primary_keys.every(key => stream[key] === primary)) return false;
    for (const key of primary_keys) stream[key] = primary;
    for (const key of backup_keys) stream[key] = backups.slice();
    return true;
  }

  function reorder_payload(payload) {
    const wrapper = typeof payload?.result === "object" && payload.result
      ? payload.result : payload?.data || payload;
    const media = wrapper?.video_info || wrapper;
    const dash = media?.dash;
    let changed = false;
    for (const group of [media?.durl, dash?.video, dash?.audio, dash?.dolby?.audio, dash?.flac?.audio]) {
      for (const stream of Array.isArray(group) ? group : [group]) {
        if (prefer_cdn(stream)) changed = true;
      }
    }
    return changed;
  }

  function reorder_text(value) {
    try {
      const payload = JSON.parse(value);
      if (reorder_payload(payload)) return JSON.stringify(payload);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    return value;
  }

  // 首屏可能内嵌播放数据，番剧也会通过单独的变量交给播放器。
  for (const key of ["__playinfo__", "__PLAYURL_HYDRATE_DATA__"]) {
    if (Object.hasOwn(window, key)) {
      reorder_payload(window[key]);
      continue;
    }
    let current;
    Object.defineProperty(window, key, {
      configurable: true,
      enumerable: true,
      get() { return current; },
      set(value) {
        reorder_payload(value);
        current = value;
      }
    });
  }

  // 保留原生响应及其克隆、响应头和异常，仅处理播放器读取的播放接口数据。
  for (const method of ["json", "text"]) {
    const read = Response.prototype[method];
    Response.prototype[method] = function (...args) {
      const result = read.apply(this, args);
      if (!PLAY_API.test(this.url)) return result;
      return result.then(value => {
        if (method === "text") return reorder_text(value);
        reorder_payload(value);
        return value;
      });
    };
  }

  // 在读取时处理 XHR，让先注册的回调也能读到调整后的地址。
  const text_cache = new WeakMap();
  const processed_json = new WeakSet();
  for (const key of ["response", "responseText"]) {
    const descriptor = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, key);
    Object.defineProperty(XMLHttpRequest.prototype, key, {
      ...descriptor,
      get() {
        const value = descriptor.get.call(this);
        if (this.readyState !== 4 || !PLAY_API.test(this.responseURL)) return value;
        if (this.responseType === "json") {
          if (value && typeof value === "object" && !processed_json.has(value)) {
            reorder_payload(value);
            processed_json.add(value);
          }
          return value;
        }
        if (typeof value !== "string") return value;
        const cached = text_cache.get(this);
        if (cached?.original === value) return cached.updated;
        const updated = reorder_text(value);
        text_cache.set(this, { original: value, updated });
        return updated;
      }
    });
  }
})();
