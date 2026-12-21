/* ==========================================================================
   猫抓 popup — 链接解析
   - 从粘贴的分享文本中提取链接（如抖音分享口令）
   - 抖音分享链接：跟随短链、读取分享页 _ROUTER_DATA，提取无水印视频/原声
   - 直链媒体：mp4 / m3u8 / mpd / mp3 / m4a 等直接生成资源卡片
   - 其他网页：从 og:video / og:audio / video / audio / JSON-LD 中提取媒体
   ========================================================================== */
(function () {
  "use strict";

  const DNR_RULE_ID = 9003;
  const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

  const MIME_BY_EXT = {
    mp4: "video/mp4",
    m4v: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    flv: "video/x-flv",
    ts: "video/mp2t",
    m3u8: "application/vnd.apple.mpegurl",
    m3u: "application/vnd.apple.mpegurl",
    mpd: "application/dash+xml",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    wav: "audio/wav",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    flac: "audio/flac",
    opus: "audio/ogg"
  };

  const VIDEO_EXTS = ["mp4", "m4v", "webm", "mov", "mkv", "flv", "ts", "m3u8", "m3u", "mpd"];
  const AUDIO_EXTS = ["mp3", "m4a", "aac", "wav", "ogg", "oga", "flac", "opus"];
  const MEDIA_EXTS = VIDEO_EXTS.concat(AUDIO_EXTS);

  const $btn = $("#linkParserBtn");
  const $panel = $("#linkParserPanel");
  const $input = $("#linkParserInput");
  const $status = $("#linkParserStatus");
  const $go = $("#linkParserGo");
  const $paste = $("#linkParserPaste");
  const $close = $("#linkParserClose");

  let parsing = false;
  let uaRuleDepth = 0;

  /* ---------------- 基础工具 ---------------- */
  function setStatus(text, isError) {
    if (!$status.length) { return; }
    $status.text(text || "");
    $status.toggleClass("err", !!isError);
  }

  function setOpen(open) {
    $panel.toggleClass("hide", !open);
    $btn.toggleClass("Active", open);
    $("body").toggleClass("lp-open", open);
    if (open) {
      setTimeout(function () { $input.trigger("focus"); }, 0);
    }
  }

  function isPanelOpen() {
    return !$panel.hasClass("hide");
  }

  function cleanUrl(raw) {
    let url = String(raw || "").trim();
    if (!url) { return ""; }
    url = url.replace(/[)\]}>,.;!?，。；：！？、）】》」』”’]+$/g, "");
    // 去掉多余的不配对右括号
    while (url && /[)\]}]$/.test(url)) {
      const close = url.slice(-1);
      const open = close === ")" ? "(" : (close === "]" ? "[" : "{");
      const openCount = (url.match(new RegExp("\\" + open, "g")) || []).length;
      const closeCount = (url.match(new RegExp("\\" + close, "g")) || []).length;
      if (closeCount > openCount) {
        url = url.slice(0, -1);
      } else {
        break;
      }
    }
    return url;
  }

  function extractUrls(text) {
    const source = String(text || "");
    const urls = [];
    const seen = new Set();
    const re = /https?:\/\/[^\s<>"'`]+/gi;
    let match;
    while ((match = re.exec(source))) {
      const url = cleanUrl(match[0]);
      if (!url || seen.has(url)) { continue; }
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { continue; }
      } catch (error) {
        continue;
      }
      seen.add(url);
      urls.push(url);
    }
    if (!urls.length) {
      const bare = source.match(/(?:v\.)?douyin\.com\/[A-Za-z0-9_\-/?=&.%#]+/i);
      if (bare) {
        const url = "https://" + cleanUrl(bare[0]);
        if (!seen.has(url)) { urls.push(url); }
      }
    }
    return urls;
  }

  function safeHost(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (error) { return ""; }
  }

  function isDouyinUrl(url) {
    const host = safeHost(url);
    return /(^|\.)(douyin\.com|iesdouyin\.com)$/.test(host);
  }

  function getExtFromUrl(url) {
    let parsed;
    try { parsed = new URL(url); } catch (error) { return ""; }
    const path = parsed.pathname.toLowerCase();
    const m = /\.([a-z0-9]{2,5})$/.exec(path);
    if (m && MEDIA_EXTS.includes(m[1])) { return m[1]; }
    if (/\/aweme\/v1\/play(?:wm)?\/?$/i.test(path)) { return "mp4"; }
    const mime = (parsed.searchParams.get("mime_type") || "").toLowerCase();
    if (mime.includes("video")) { return "mp4"; }
    if (mime.includes("audio")) { return "mp3"; }
    return "";
  }

  function mimeForExt(ext, kindHint) {
    if (ext === "ogg" && kindHint === "video") { return "video/ogg"; }
    if (MIME_BY_EXT[ext]) { return MIME_BY_EXT[ext]; }
    return kindHint === "audio" ? "audio/mpeg" : "video/mp4";
  }

  function isAudioExt(ext) {
    return AUDIO_EXTS.includes(String(ext || "").toLowerCase());
  }

  function firstUrl(obj) {
    if (!obj) { return ""; }
    if (typeof obj === "string") { return obj; }
    const lists = [obj.url_list, obj.urlList, obj.urls, obj.url];
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i];
      if (typeof list === "string" && list) { return list; }
      if (Array.isArray(list)) {
        for (let j = 0; j < list.length; j++) {
          if (typeof list[j] === "string" && list[j]) { return list[j]; }
        }
      }
    }
    return "";
  }

  function decodeHtmlEntities(text) {
    return String(text || "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x2F;/gi, "/");
  }

  function normalizeTitle(text) {
    return decodeHtmlEntities(String(text || ""))
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  function shorten(text, max) {
    const value = normalizeTitle(text);
    if (!value) { return ""; }
    return value.length > max ? value.slice(0, max).trim() + "…" : value;
  }

  function fileNameFromUrl(url) {
    try {
      const parsed = new URL(url);
      const base = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "");
      return base || parsed.hostname;
    } catch (error) {
      return "";
    }
  }

  function makeName(title, ext, fallback) {
    let name = normalizeTitle(title).replace(/[\\/:*?"<>|~]/g, " ").replace(/\s+/g, " ").trim();
    if (!name) { name = fallback || "链接媒体"; }
    if (name.length > 80) { name = name.slice(0, 80).trim(); }
    if (ext) {
      const hasExt = new RegExp("\\." + ext + "$", "i").test(name);
      if (!hasExt) { name += "." + ext; }
    }
    return name;
  }

  function absoluteUrl(raw, base) {
    if (!raw) { return ""; }
    let value = decodeHtmlEntities(String(raw).trim()).replace(/\\\//g, "/");
    if (!value || /^(?:blob|data|javascript|about):/i.test(value)) { return ""; }
    try {
      const parsed = new URL(value, base || location.href);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { return ""; }
      return parsed.href;
    } catch (error) {
      return "";
    }
  }

  /* ---------------- 网络请求（抖音手机 UA） ---------------- */
  function canUseDnrForUA() {
    if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) { return false; }
    const version = Number(typeof G !== "undefined" && G.version) || 0;
    if (typeof G !== "undefined" && G.isFirefox) { return version >= 113; }
    return version === 0 || version >= 101;
  }

  function updateSessionRules(options) {
    return new Promise(function (resolve) {
      try {
        chrome.declarativeNetRequest.updateSessionRules(options, function () {
          void chrome.runtime.lastError;
          resolve();
        });
      } catch (error) {
        resolve();
      }
    });
  }

  function extensionInitiatorDomain() {
    try {
      if (typeof G !== "undefined" && G.isFirefox) {
        return new URL(chrome.runtime.getURL("")).hostname;
      }
      return chrome.runtime.id;
    } catch (error) {
      return chrome.runtime.id;
    }
  }

  async function withDouyinMobileUA(task) {
    if (!canUseDnrForUA()) { return task(); }
    uaRuleDepth++;
    const rule = {
      id: DNR_RULE_ID,
      priority: DNR_RULE_ID,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          { header: "User-Agent", operation: "set", value: MOBILE_UA }
        ]
      },
      condition: {
        initiatorDomains: [extensionInitiatorDomain()],
        requestDomains: ["douyin.com", "iesdouyin.com"],
        resourceTypes: ["xmlhttprequest", "other"]
      }
    };
    await updateSessionRules({ removeRuleIds: [DNR_RULE_ID], addRules: [rule] });
    try {
      return await task();
    } finally {
      uaRuleDepth--;
      if (uaRuleDepth <= 0) {
        uaRuleDepth = 0;
        await updateSessionRules({ removeRuleIds: [DNR_RULE_ID] });
      }
    }
  }

  async function fetchResource(url, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeout || 20000);
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: controller.signal
      });
      return response;
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error("请求超时");
      }
      throw new Error("网络请求失败，请检查链接是否有效");
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------------- 媒体描述生成 ---------------- */
  function buildMediaItem(options) {
    const ext = options.ext || (options.kind === "audio" ? "mp3" : "mp4");
    const kind = options.kind || (isAudioExt(ext) ? "audio" : "video");
    const title = normalizeTitle(options.title) || (kind === "audio" ? "在线音频" : "在线视频");
    const name = options.name || makeName(title, ext, kind === "audio" ? "在线音频" : "在线视频");
    let webUrl = options.webUrl || "";
    if (!webUrl) {
      try { webUrl = new URL(options.url).origin + "/"; } catch (error) { webUrl = ""; }
    }
    let favIconUrl = options.favIconUrl || "";
    if (!favIconUrl && webUrl) {
      try { favIconUrl = new URL(webUrl).origin + "/favicon.ico"; } catch (error) { favIconUrl = ""; }
    }
    return {
      url: options.url,
      ext: ext,
      type: options.type || mimeForExt(ext, kind),
      title: title,
      name: name,
      tabId: -1,
      webUrl: webUrl,
      initiator: webUrl,
      favIconUrl: favIconUrl,
      requestHeaders: options.requestHeaders || undefined,
      cover: options.cover || "",
      duration: options.duration || undefined,
      size: options.size || undefined,
      kind: kind
    };
  }

  function directMediaFromUrl(url, extra) {
    const ext = getExtFromUrl(url);
    if (!ext) { return null; }
    const kind = isAudioExt(ext) ? "audio" : "video";
    const baseName = fileNameFromUrl(url);
    const title = normalizeTitle((extra && extra.title) || baseName.replace(/\.(?:mp4|m4v|webm|mov|mkv|flv|ts|m3u8|m3u|mpd|mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i, "")) || "在线媒体";
    return buildMediaItem({
      url: url,
      ext: ext,
      kind: kind,
      type: (extra && extra.type) || mimeForExt(ext, kind),
      title: title,
      name: baseName && /\.[a-z0-9]{2,5}$/i.test(baseName) ? baseName : makeName(title, ext, "在线媒体"),
      cover: extra && extra.cover,
      webUrl: extra && extra.webUrl,
      favIconUrl: extra && extra.favIconUrl,
      requestHeaders: extra && extra.requestHeaders,
      duration: extra && extra.duration
    });
  }

  /* ---------------- 抖音解析 ---------------- */
  function extractAssignedJson(html, marker) {
    const index = String(html || "").indexOf(marker);
    if (index < 0) { return null; }
    const start = html.indexOf("{", index + marker.length);
    if (start < 0) { return null; }
    let depth = 0;
    let inString = false;
    let quote = "";
    let escaped = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inString) {
        if (escaped) { escaped = false; continue; }
        if (ch === "\\") { escaped = true; continue; }
        if (ch === quote) { inString = false; }
        continue;
      }
      if (ch === '"' || ch === "'") { inString = true; quote = ch; continue; }
      if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); } catch (error) { return null; }
        }
      }
    }
    return null;
  }

  function findDouyinItem(value, depth) {
    if (!value || typeof value !== "object" || (depth || 0) > 8) { return null; }
    if (value.videoInfoRes && Array.isArray(value.videoInfoRes.item_list) && value.videoInfoRes.item_list.length) {
      return value.videoInfoRes.item_list[0];
    }
    if (Array.isArray(value.item_list) && value.item_list.length) {
      const first = value.item_list[0];
      if (first && (first.video || first.aweme_id)) { return first; }
    }
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === "comment_list" || key === "video_text") { continue; }
      const found = findDouyinItem(value[key], (depth || 0) + 1);
      if (found) { return found; }
    }
    return null;
  }

  function extractDouyinVideoId(text) {
    const source = String(text || "");
    const patterns = [
      /(?:douyin\.com|iesdouyin\.com)\/(?:share\/)?(?:video|note)\/(\d{15,})/i,
      /[?&](?:aweme_id|item_id|modal_id)=(\d{15,})/i,
      /["']?\baweme_id\b["']?\s*[:=]\s*["']?(\d{15,})/i,
      /["']?\bvideo_id\b["']?\s*[:=]\s*["']?(\d{15,})/i
    ];
    for (let i = 0; i < patterns.length; i++) {
      const match = patterns[i].exec(source);
      if (match) { return match[1]; }
    }
    return "";
  }

  function normalizeDouyinPlayUrl(url) {
    let value = String(url || "").replace(/\\u002F/gi, "/");
    if (!/^https?:\/\//i.test(value)) { return ""; }
    value = value.replace(/\/playwm\//i, "/play/");
    // play 接口支持 ratio 参数，优先尝试 1080p；源视频不够清晰时服务端会自动回退
    value = value.replace(/([?&])ratio=720p\b/i, "$1ratio=1080p");
    return value;
  }

  function pickDouyinVideoUrl(video) {
    if (!video) { return ""; }
    const candidates = [];
    function addCandidate(playAddr, bitrate) {
      const url = normalizeDouyinPlayUrl(firstUrl(playAddr));
      if (url) { candidates.push({ url: url, bitrate: Number(bitrate) || 0 }); }
    }
    if (Array.isArray(video.bit_rate)) {
      video.bit_rate.forEach(function (item) {
        if (!item) { return; }
        addCandidate(item.play_addr, item.bit_rate);
        addCandidate(item.play_addr_265, item.bit_rate);
      });
    }
    addCandidate(video.play_addr, 0);
    addCandidate(video.play_addr_h264, 0);
    addCandidate(video.play_addr_265, 0);
    if (!candidates.length) { return ""; }
    candidates.sort(function (a, b) { return b.bitrate - a.bitrate; });
    return candidates[0].url;
  }

  function extractDouyinMedia(item, videoId, sourceUrl) {
    if (!item) { return []; }
    const media = [];
    const video = item.video || {};
    const id = item.aweme_id || videoId || "";
    const videoUrl = pickDouyinVideoUrl(video);
    const title = normalizeTitle(item.desc || item.title || (item.author && item.author.nickname) || ("抖音视频" + (id ? " " + id : "")));
    const cover = firstUrl(video.cover) || firstUrl(video.origin_cover) || firstUrl(video.dynamic_cover) || firstUrl(item.cover);
    const webUrl = id ? "https://www.douyin.com/video/" + id : (sourceUrl || "https://www.douyin.com/");
    const durationRaw = Number(video.duration);
    const duration = durationRaw > 1000 ? durationRaw / 1000 : (durationRaw > 0 ? durationRaw : undefined);

    if (videoUrl) {
      media.push(buildMediaItem({
        url: videoUrl,
        ext: "mp4",
        type: "video/mp4",
        kind: "video",
        title: title || ("抖音视频" + (id ? " " + id : "")),
        name: makeName(title, "mp4", "抖音视频" + (id ? "_" + id : "")),
        cover: cover,
        webUrl: webUrl,
        favIconUrl: "https://www.douyin.com/favicon.ico",
        requestHeaders: { referer: "https://www.douyin.com/" },
        duration: duration
      }));
    }

    // 部分视频带有可单独下载的原声/配乐
    const music = item.music || {};
    const audioUrl = firstUrl(music.play_url) || firstUrl(music.play_url_h265);
    if (audioUrl && audioUrl !== videoUrl) {
      const audioExt = getExtFromUrl(audioUrl) || "mp3";
      const audioTitle = normalizeTitle(music.title || music.author || "抖音原声");
      media.push(buildMediaItem({
        url: audioUrl,
        ext: isAudioExt(audioExt) ? audioExt : "mp3",
        type: mimeForExt(isAudioExt(audioExt) ? audioExt : "mp3", "audio"),
        kind: "audio",
        title: audioTitle,
        name: makeName(audioTitle, isAudioExt(audioExt) ? audioExt : "mp3", "抖音音频" + (id ? "_" + id : "")),
        cover: firstUrl(music.cover_large) || firstUrl(music.cover_medium) || cover,
        webUrl: webUrl,
        favIconUrl: "https://www.douyin.com/favicon.ico",
        requestHeaders: { referer: "https://www.douyin.com/" }
      }));
    }
    return media;
  }

  async function resolveDouyin(rawUrl) {
    const response = await fetchResource(rawUrl, 20000);
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const finalUrl = response.url || rawUrl;

    if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
      const item = directMediaFromUrl(finalUrl, { type: contentType.split(";")[0] });
      if (item) { return [item]; }
    }

    const html = await response.text();
    let item = findDouyinItem(extractAssignedJson(html, "window._ROUTER_DATA"));
    let videoId = extractDouyinVideoId(finalUrl) || extractDouyinVideoId(html);

    // 桌面 UA 会被重定向到 www.douyin.com/video/{id} 的反爬页面；
    // 拿到视频 ID 后再请求一次移动分享页，桌面页面拿不到 _ROUTER_DATA。
    if (!item && videoId) {
      const shareUrl = "https://www.iesdouyin.com/share/video/" + videoId + "/";
      const shareResponse = await fetchResource(shareUrl, 20000);
      const shareHtml = await shareResponse.text();
      item = findDouyinItem(extractAssignedJson(shareHtml, "window._ROUTER_DATA"));
      finalUrl = shareResponse.url || shareUrl;
    }

    if (!item) {
      const fallback = extractGenericMedia(html, finalUrl);
      if (fallback.length) { return fallback; }
      throw new Error("未在抖音页面中找到视频或音频");
    }

    if (!videoId) { videoId = extractDouyinVideoId(finalUrl); }
    const media = extractDouyinMedia(item, videoId, finalUrl);
    if (!media.length) {
      throw new Error("该抖音链接未包含可提取的视频或音频");
    }
    return media;
  }

  /* ---------------- 通用网页解析 ---------------- */
  function walkJsonLd(value, out, depth) {
    if (!value || typeof value !== "object" || (depth || 0) > 8) { return; }
    if (Array.isArray(value)) {
      value.forEach(function (item) { walkJsonLd(item, out, (depth || 0) + 1); });
      return;
    }
    const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
    const isMediaObject = types.some(function (type) {
      return /VideoObject|AudioObject|MusicRecording|Movie/i.test(String(type || ""));
    });
    const kindHint = types.some(function (type) { return /Audio|Music/i.test(String(type || "")); }) ? "audio" : "video";
    if (value.contentUrl && (isMediaObject || value.encodingFormat || /^(?:https?:)?\/\//i.test(String(value.contentUrl)))) {
      if (typeof value.contentUrl === "string") {
        out.push({ url: value.contentUrl, kind: kindHint, title: value.name || value.headline || "" });
      } else if (value.contentUrl && typeof value.contentUrl === "object") {
        const nested = firstUrl(value.contentUrl);
        if (nested) { out.push({ url: nested, kind: kindHint, title: value.name || value.headline || "" }); }
      }
    }
    Object.keys(value).forEach(function (key) {
      if (key === "contentUrl") { return; }
      walkJsonLd(value[key], out, (depth || 0) + 1);
    });
  }

  function extractGenericMedia(html, baseUrl) {
    const source = String(html || "");
    const doc = new DOMParser().parseFromString(source, "text/html");
    const pageTitle = normalizeTitle(
      (doc.querySelector('meta[property="og:title"]') || {}).content ||
      (doc.querySelector('meta[name="twitter:title"]') || {}).content ||
      (doc.querySelector("title") || {}).textContent || ""
    );
    const cover = absoluteUrl(
      (doc.querySelector('meta[property="og:image"]') || {}).content ||
      (doc.querySelector('meta[name="twitter:image"]') || {}).content || "",
      baseUrl
    );
    const candidates = [];
    const seen = new Set();

    function push(raw, kindHint, title) {
      const url = absoluteUrl(raw, baseUrl);
      if (!url || seen.has(url)) { return; }
      if (/\.(?:js|css|jpg|jpeg|png|gif|webp|svg|html?|php)(?:[?#]|$)/i.test(url)) { return; }
      const ext = getExtFromUrl(url);
      if (!ext && !kindHint) { return; }
      if (!ext && /\/(?:embed|player|iframe)(?:\/|$)/i.test(url)) { return; }
      seen.add(url);
      candidates.push({ url: url, kind: kindHint || (isAudioExt(ext) ? "audio" : "video"), title: title || pageTitle });
    }

    const videoMeta = [
      'meta[property="og:video"]',
      'meta[property="og:video:url"]',
      'meta[property="og:video:secure_url"]',
      'meta[name="og:video"]',
      'meta[name="twitter:player:stream"]',
      'meta[property="twitter:player:stream"]'
    ];
    videoMeta.forEach(function (selector) {
      doc.querySelectorAll(selector).forEach(function (el) {
        push(el.getAttribute("content") || el.getAttribute("value"), "video", pageTitle);
      });
    });

    const audioMeta = [
      'meta[property="og:audio"]',
      'meta[property="og:audio:url"]',
      'meta[property="og:audio:secure_url"]',
      'meta[name="og:audio"]'
    ];
    audioMeta.forEach(function (selector) {
      doc.querySelectorAll(selector).forEach(function (el) {
        push(el.getAttribute("content") || el.getAttribute("value"), "audio", pageTitle);
      });
    });

    doc.querySelectorAll("video[src], video source[src], audio[src], audio source[src]").forEach(function (el) {
      const tag = el.tagName.toLowerCase();
      const isAudio = tag === "audio" || (el.closest && el.closest("audio")) || /^audio\//i.test(el.getAttribute("type") || "");
      push(el.getAttribute("src"), isAudio ? "audio" : "video", pageTitle);
    });

    doc.querySelectorAll('link[rel="alternate"][type="application/x-mpegURL"]').forEach(function (el) {
      push(el.getAttribute("href"), "video", pageTitle);
    });

    doc.querySelectorAll('script[type="application/ld+json"]').forEach(function (script) {
      try {
        const data = JSON.parse(script.textContent || "");
        const found = [];
        walkJsonLd(data, found, 0);
        found.forEach(function (entry) { push(entry.url, entry.kind, entry.title || pageTitle); });
      } catch (error) { /* ignore invalid JSON-LD */ }
    });

    // 兜底：从页面源码里找带媒体扩展名的链接
    if (!candidates.length) {
      const unescaped = source.replace(/\\\//g, "/");
      const re = /https?:\/\/[^\s"'<>\\]+?\.(?:mp4|m4v|webm|mov|mkv|m3u8|mp3|m4a|aac|wav|ogg|flac)(?:\?[^\s"'<>\\]*)?/gi;
      let match;
      let count = 0;
      while ((match = re.exec(unescaped)) && count < 10) {
        const url = cleanUrl(match[0]);
        if (!seen.has(url)) {
          seen.add(url);
          const ext = getExtFromUrl(url);
          candidates.push({ url: url, kind: isAudioExt(ext) ? "audio" : "video", title: pageTitle });
          count++;
        }
      }
    }

    return candidates.slice(0, 10).map(function (entry) {
      const ext = getExtFromUrl(entry.url) || (entry.kind === "audio" ? "mp3" : "mp4");
      const kind = entry.kind === "audio" || entry.kind === "video" ? entry.kind : (isAudioExt(ext) ? "audio" : "video");
      const baseFile = fileNameFromUrl(entry.url);
      const title = normalizeTitle(entry.title) || baseFile || (kind === "audio" ? "在线音频" : "在线视频");
      return buildMediaItem({
        url: entry.url,
        ext: ext,
        kind: kind,
        type: mimeForExt(ext, kind),
        title: title,
        name: makeName(title, ext, kind === "audio" ? "在线音频" : "在线视频"),
        cover: kind === "video" ? cover : "",
        webUrl: baseUrl,
        favIconUrl: (function () {
          try { return new URL(baseUrl).origin + "/favicon.ico"; } catch (error) { return ""; }
        })(),
        requestHeaders: { referer: baseUrl }
      });
    });
  }

  async function resolveGenericPage(rawUrl) {
    const response = await fetchResource(rawUrl, 15000);
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const finalUrl = response.url || rawUrl;
    if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
      const media = directMediaFromUrl(finalUrl, { type: contentType.split(";")[0], webUrl: rawUrl });
      if (media) { return [media]; }
    }
    const direct = directMediaFromUrl(finalUrl, { webUrl: rawUrl });
    if (direct) { return [direct]; }
    const html = await response.text();
    const media = extractGenericMedia(html, finalUrl);
    if (!media.length) {
      throw new Error("未在该网页中找到可直接获取的视频或音频");
    }
    return media;
  }

  async function resolveOne(rawUrl) {
    const direct = directMediaFromUrl(rawUrl, { webUrl: rawUrl });
    if (direct) { return [direct]; }
    if (isDouyinUrl(rawUrl)) {
      return await resolveDouyin(rawUrl);
    }
    return await resolveGenericPage(rawUrl);
  }

  /* ---------------- 添加到当前列表 ---------------- */
  function addParsedMedia(mediaList) {
    if (!mediaList.length) { return 0; }
    const existingUrls = new Set();
    try {
      allData.get(true).forEach(function (item) {
        if (item && item.url) { existingUrls.add(item.url); }
      });
    } catch (error) { /* ignore */ }

    const unique = [];
    const seen = new Set();
    mediaList.forEach(function (item) {
      if (!item || !item.url || existingUrls.has(item.url) || seen.has(item.url)) { return; }
      seen.add(item.url);
      unique.push(item);
    });
    if (!unique.length) { return 0; }

    if (!$current[0].parentNode) {
      $mediaList.append($current);
    }

    let added = 0;
    unique.forEach(function (media) {
      const data = Object.assign({
        requestId: "link-parse-" + Date.now() + "-" + Math.random().toString(36).slice(2, 9),
        isRegex: false,
        getTime: Date.now()
      }, media);
      // 使用原始标题做展示，由 AddMedia 负责转义
      data._title = data.title;
      const html = AddMedia(data, true);
      $current[G.reverse ? "prepend" : "append"](html);
      added++;
    });

    if (added) {
      if ($(".TabShow").attr("id") !== "mediaList") {
        $("#currentTab").trigger("click");
      }
      currentCount = typeof window.vdhVisibleCount === "function" ? window.vdhVisibleCount() : currentCount + added;
      UItoggle();
    }
    return added;
  }

  /* ---------------- 入口绑定 ---------------- */
  function setBusy(busy) {
    parsing = busy;
    $go.prop("disabled", busy).text(busy ? "解析中…" : "解析");
    $paste.prop("disabled", busy);
    $input.prop("disabled", busy);
  }

  async function startParse() {
    if (parsing) { return; }
    const text = $input.val().trim();
    if (!text) {
      setStatus("请先粘贴分享文本或链接", true);
      $input.trigger("focus");
      return;
    }
    const urls = extractUrls(text);
    if (!urls.length) {
      setStatus("未找到 http/https 链接，请检查粘贴内容", true);
      return;
    }

    setBusy(true);
    setStatus("正在解析 " + urls.length + " 个链接…");
    const allMedia = [];
    const errors = [];
    const hasDouyin = urls.some(isDouyinUrl);

    const run = async function () {
      for (let i = 0; i < urls.length; i++) {
        if (urls.length > 1) {
          setStatus("正在解析 " + (i + 1) + "/" + urls.length + "…");
        }
        try {
          const media = await resolveOne(urls[i]);
          allMedia.push.apply(allMedia, media);
        } catch (error) {
          const message = (error && error.message) ? error.message : "解析失败";
          errors.push(message);
        }
      }
    };

    try {
      if (hasDouyin) {
        await withDouyinMobileUA(run);
      } else {
        await run();
      }
      const added = addParsedMedia(allMedia);
      const total = allMedia.length;
      if (total && added) {
        const videoCount = allMedia.filter(function (item) { return item.kind !== "audio"; }).length;
        const audioCount = total - videoCount;
        const parts = [];
        if (videoCount) { parts.push("视频 " + videoCount); }
        if (audioCount) { parts.push("音频 " + audioCount); }
        let message = "已解析并加入 " + parts.join("、");
        if (errors.length) { message += "；" + errors.length + " 个链接失败"; }
        setStatus(message, false);
      } else if (total && !added) {
        setStatus("解析到的媒体已在当前列表中", false);
      } else {
        setStatus(errors[0] || "未发现可获取的视频或音频", true);
      }
    } catch (error) {
      setStatus((error && error.message) || "解析失败", true);
    } finally {
      setBusy(false);
    }
  }

  function bindUI() {
    if (!$btn.length || !$panel.length) { return; }
    $btn.on("click", function () {
      setOpen(!isPanelOpen());
    });
    $close.on("click", function () {
      setOpen(false);
    });
    $paste.on("click", async function () {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          $input.val(text);
          setStatus("已从剪贴板粘贴，点击“解析”开始");
        } else {
          setStatus("剪贴板为空", false);
        }
      } catch (error) {
        setStatus("无法读取剪贴板，请直接在输入框中粘贴", true);
        $input.trigger("focus");
      }
    });
    $go.on("click", startParse);
    $input.on("keydown", function (event) {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        startParse();
      }
    });
    // popup 关闭时清掉临时 UA 规则，避免残留
    window.addEventListener("pagehide", function () {
      try {
        if (chrome.declarativeNetRequest && chrome.declarativeNetRequest.updateSessionRules) {
          chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_RULE_ID] });
        }
      } catch (error) { /* ignore */ }
    });
  }

  $(bindUI);
})();