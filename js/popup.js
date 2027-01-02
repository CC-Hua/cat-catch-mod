// 解析参数
const params = new URL(location.href).searchParams;
const _tabId = parseInt(params.get("tabId"));
const _type = params.get("type");
G.inPopup = true;

// 当前页面
const $mediaList = $('#mediaList');
const $current = $("<div></div>");
const $currentCount = $("#currentTab #quantity");
let currentCount = 0;
let isBlockedSite = false;
// 其他页面
const $allMediaList = $('#allMediaList');
const $all = $("<div></div>");
const $allCount = $("#allTab #quantity");
let allCount = 0;
// 疑似密钥
const $maybeKey = $("<div></div>");
// 提示 操作按钮 DOM
const $tips = $("#Tips");
const $down = $("#down");
const $mergeDown = $("#mergeDown");
// 储存所有资源数据
const allData = new Map([
  [true, new Map()],  // 当前页面
  [false, new Map()]  // 其他页面
]);
// 筛选
const $filter_ext = $("#filter #ext");
// 储存所有扩展名，保存是否筛选状态 来判断新加入的资源 立刻判断是否需要隐藏
const filterExt = new Map();
// 删除重复文件名
let duplicateFilenamesSet = null;
// 当前所在页面
let activeTab = true;
// 储存下载id
const downData = [];
// 图标地址
const favicon = new Map();
// 当前页面DOM
let pageDOM = undefined;
/**
 * 确认框文本解析：以引号（"..." 或 “...”）为分割点，
 * 每个引号内的内容作为单独一栏显示；原文完整保存在 .confirmRaw 中用于执行。
 */
function parseConfirmText(rawText) {
  const text = String(rawText ?? "");
  const parts = [];
  const re = /"([^"]*)"|“([^”]*)”/g;
  let lastIndex = 0;
  let hasQuotes = false;
  let match;
  while ((match = re.exec(text)) !== null) {
    hasQuotes = true;
    if (match.index > lastIndex) {
      parts.push({ type: "text", text: text.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      parts.push({ type: "quote", open: '"', close: '"', text: match[1] });
    } else {
      parts.push({ type: "quote", open: "“", close: "”", text: match[2] });
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push({ type: "text", text: text.slice(lastIndex) });
  }
  return { parts: parts, hasQuotes: hasQuotes };
}

// 用隐藏副本测量多行文本高度，避免把正在编辑的输入框瞬间压扁导致整页高度抖动
function measureConfirmTextareaHeight(ta, maxHeight) {
  const rect = ta.getBoundingClientRect();
  const computed = window.getComputedStyle(ta);
  const minHeight = parseFloat(computed.minHeight) || 0;
  const clone = ta.cloneNode(false);
  clone.removeAttribute("id");
  clone.removeAttribute("aria-label");
  clone.tabIndex = -1;
  clone.setAttribute("aria-hidden", "true");
  clone.rows = 1;
  clone.style.position = "absolute";
  clone.style.left = "-9999px";
  clone.style.top = "0";
  clone.style.visibility = "hidden";
  clone.style.pointerEvents = "none";
  clone.style.flex = "0 0 auto";
  clone.style.width = rect.width + "px";
  clone.style.height = "auto";
  clone.style.minHeight = "0";
  clone.style.maxHeight = maxHeight + "px";
  clone.style.overflow = "hidden";
  clone.value = ta.value;
  (ta.parentNode || document.body).appendChild(clone);
  const contentHeight = clone.scrollHeight;
  clone.remove();
  return Math.max(contentHeight, minHeight) + 2;
}

function fitSingleConfirmTextarea(ta) {
  if (!ta || ta.hidden || ta.offsetParent === null) { return; }
  const prevWindowX = window.scrollX;
  const prevWindowY = window.scrollY;
  const prevScrollTop = ta.scrollTop;
  const atBottom = prevScrollTop + ta.clientHeight >= ta.scrollHeight - 4;
  const caretAtEnd = ta.selectionStart >= ta.value.length - 1 && ta.selectionEnd >= ta.value.length - 1;
  const maxHeight = parseFloat(window.getComputedStyle(ta).maxHeight) || 240;
  // 不修改当前 textarea 的高度来测量，避免文档瞬时变矮触发滚动位置被夹紧
  const needed = measureConfirmTextareaHeight(ta, maxHeight);
  ta.style.height = Math.min(needed, maxHeight) + "px";
  const scrollable = needed > maxHeight + 1;
  ta.style.overflowY = scrollable ? "auto" : "hidden";
  if (scrollable) {
    // 正在末尾编辑时保持光标所在底部可见，否则保留原滚动位置
    ta.scrollTop = (atBottom || caretAtEnd) ? ta.scrollHeight : prevScrollTop;
  } else {
    ta.scrollTop = 0;
  }
  if (window.scrollX !== prevWindowX || window.scrollY !== prevWindowY) {
    window.scrollTo(prevWindowX, prevWindowY);
  }
}

function syncConfirmRawFromRows(bar) {
  if (!bar || !bar._ccParts) { return; }
  let quoteIndex = 0;
  const raw = bar._ccParts.map(function (part) {
    if (part.type === "text") { return part.text; }
    const rec = bar._ccQuoteMap[quoteIndex++];
    const value = rec && rec.input ? rec.input.value : part.text;
    return (rec ? rec.open : part.open) + value + (rec ? rec.close : part.close);
  }).join("");
  const rawTa = bar.querySelector(".confirmRaw");
  if (rawTa) { rawTa.value = raw; }
}

function renderConfirmStructured(confirm, rawText) {
  const bar = confirm[0] || confirm;
  if (!bar) { return; }
  const args = bar.querySelector(".confirmArgs");
  const rawTa = bar.querySelector(".confirmRaw");
  const toggle = bar.querySelector(".confirmRawToggle");
  if (!args || !rawTa || !toggle) { return; }
  const parsed = parseConfirmText(rawText);
  bar._ccParts = parsed.parts;
  bar._ccQuoteMap = [];
  rawTa.value = String(rawText ?? "");
  args.textContent = "";

  if (!parsed.hasQuotes) {
    bar.classList.add("confirmNoQuote");
    args.hidden = true;
    toggle.hidden = true;
    rawTa.hidden = false;
    fitConfirmTextarea(confirm);
    return;
  }

  bar.classList.remove("confirmNoQuote");
  args.hidden = false;
  toggle.hidden = false;
  toggle.textContent = "编辑完整文本";
  rawTa.hidden = true;

  const fragment = document.createDocumentFragment();
  parsed.parts.forEach(function (part) {
    if (part.type === "text") {
      if (!part.text.trim()) { return; }
      const div = document.createElement("div");
      div.className = "confirmArgText";
      div.textContent = part.text;
      fragment.appendChild(div);
      return;
    }
    const row = document.createElement("div");
    row.className = "confirmArgRow";
    row.hidden = part.text === "";
    const input = document.createElement("textarea");
    input.className = "confirmArgInput";
    input.rows = 1;
    input.spellcheck = false;
    input.value = part.text;
    input.setAttribute("aria-label", "参数内容");
    input.addEventListener("input", function () {
      // 用户清空已展开的参数栏时保持该栏可见，避免失焦后行高塌陷导致确认按钮位移、点击丢失
      syncConfirmRawFromRows(bar);
      fitConfirmTextarea(confirm);
    });
    row.appendChild(input);
    fragment.appendChild(row);
    bar._ccQuoteMap.push({ open: part.open, close: part.close, input: input });
  });
  args.appendChild(fragment);
  syncConfirmRawFromRows(bar);
  fitConfirmTextarea(confirm);
}

/**
 * 调用/下载确认框：文本框高度随内容自适应，超过上限后改为内部滚动
 * 有引号时按引号分段，每段内容单独一栏显示；完整文本仍可展开编辑
 */
function fitConfirmTextarea(confirm) {
  const bar = confirm[0] || confirm;
  if (!bar) { return; }
  const args = bar.querySelector(".confirmArgs");
  const rawTa = bar.querySelector(".confirmRaw");
  if (!rawTa) { return; }
  const prevWindowX = window.scrollX;
  const prevWindowY = window.scrollY;
  if (!rawTa._ccFitBound) {
    rawTa._ccFitBound = true;
    rawTa.addEventListener("input", function () { fitConfirmTextarea(confirm); });
  }
  if (bar.classList.contains("confirmNoQuote") || !rawTa.hidden) {
    fitSingleConfirmTextarea(rawTa);
    if (window.scrollX !== prevWindowX || window.scrollY !== prevWindowY) {
      window.scrollTo(prevWindowX, prevWindowY);
    }
    return;
  }
  if (!args || args.hidden) { return; }
  if (!args._ccFitBound) {
    args._ccFitBound = true;
    args.addEventListener("scroll", function () { /* keep scroll position */ });
  }
  bar.querySelectorAll(".confirmArgInput").forEach(function (input) {
    fitSingleConfirmTextarea(input);
  });
  const prevScrollTop = args.scrollTop;
  const maxHeight = 240;
  // 用 auto 直接按内容高度布局，禁止先压成 0px：高度瞬间塌陷会让滚动位置被夹紧或触发浏览器自动滚动
  args.style.height = "auto";
  const needed = args.scrollHeight + 2;
  args.style.height = Math.min(needed, maxHeight) + "px";
  const scrollable = needed > maxHeight + 1;
  args.style.overflowY = scrollable ? "auto" : "hidden";
  if (scrollable) {
    args.scrollTop = prevScrollTop;
  } else {
    args.scrollTop = 0;
  }
  if (window.scrollX !== prevWindowX || window.scrollY !== prevWindowY) {
    window.scrollTo(prevWindowX, prevWindowY);
  }
}

function createConfirmBar(rawText) {
  const confirm = $(`<div class="confirmBar">
                    <button type="button" class="confirmRawToggle" hidden>编辑完整文本</button>
                    <div class="confirmArgs"></div>
                    <textarea class="width100 confirmRaw" rows="4" spellcheck="false" hidden></textarea>
                    <div class="confirmBtns">
                      <button class="button2" id="confirm">${i18n.confirm}</button>
                      <button class="button2" id="close">${i18n.close}</button>
                    </div>
                </div>`);
  const bar = confirm[0];
  const rawTa = confirm.find(".confirmRaw")[0];
  const toggle = confirm.find(".confirmRawToggle")[0];
  toggle.addEventListener("click", function () {
    if (rawTa.hidden) {
      syncConfirmRawFromRows(bar);
      rawTa.hidden = false;
      const args = bar.querySelector(".confirmArgs");
      if (args) { args.hidden = true; }
      toggle.textContent = "收起完整文本";
      fitConfirmTextarea(confirm);
      rawTa.focus();
    } else {
      rawTa.hidden = true;
      toggle.textContent = "编辑完整文本";
      renderConfirmStructured(confirm, rawTa.value);
    }
  });
  renderConfirmStructured(confirm, rawText);
  return confirm;
}

function getConfirmText(confirm) {
  const rawTa = confirm.find(".confirmRaw");
  if (rawTa.length) { return rawTa.val(); }
  return confirm.find("textarea").val();
}
/**
 * 插入确认框后把窗口滚动到确认框位置：避开顶部粘性栏与底部工具栏
 */
function revealConfirmBar(confirm) {
  const bar = confirm && confirm[0];
  if (!bar) { return; }
  const topBar = document.querySelector(".cc-top");
  const downBar = document.getElementById("down");
  const topLimit = (topBar ? topBar.getBoundingClientRect().height : 0) + 6;
  const bottomLimit = window.innerHeight - ((downBar ? downBar.getBoundingClientRect().height : 0) + 8);
  const rect = bar.getBoundingClientRect();
  let delta = 0;
  if (rect.top < topLimit) {
    delta = rect.top - topLimit;
  } else if (rect.bottom > bottomLimit) {
    // 整块放得下就贴底对齐，放不下（内容很长）则对齐顶部，保证从第一行开始读
    delta = rect.height + topLimit <= bottomLimit ? rect.bottom - bottomLimit : rect.top - topLimit;
  }
  if (Math.abs(delta) > 1) { window.scrollBy(0, delta); }
}
// HeartBeat
chrome.runtime.sendMessage(chrome.runtime.id, { Message: "HeartBeat" });
// 清理冗余数据
chrome.runtime.sendMessage(chrome.runtime.id, { Message: "clearRedundant" });
// 监听下载 出现服务器拒绝错误 调用下载器
chrome.downloads.onChanged.addListener(function (item) {
  if (G.catDownload) { delete downData[item.id]; return; }
  const errorList = ["SERVER_BAD_CONTENT", "SERVER_UNAUTHORIZED", "SERVER_FORBIDDEN", "SERVER_UNREACHABLE", "SERVER_CROSS_ORIGIN_REDIRECT", "SERVER_FAILED", "NETWORK_FAILED"];
  if (item.error && errorList.includes(item.error.current) && downData[item.id]) {
    catDownload(downData[item.id]);
    delete downData[item.id];
  }
});
// 复选框状态 点击返回或者全选后 影响新加入的资源 复选框勾选状态
// 默认开启勾选：打开 popup 自动选中当前页面卡片
let checkboxState = true;

// 扩展内预览 m3u8 时，部分站点不给 chrome-extension:// 返回 CORS 头。
// 这里只在 popup 打开期间给目标媒体域名补上响应头，关闭 popup 后移除。
function enablePreviewCors(url, info) {
  if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) { return; }
  let host = "";
  try { host = new URL(url).hostname; } catch (error) { return; }
  const hosts = new Set([host]);
  // master 清单里的子清单/切片经常在另一个 CDN 域名（如 CCTV 的 dh5qq01），
  // 只给 master 域名补 CORS 会导致子清单请求失败。
  const variants = info && (info.variants || info.lines) || [];
  variants.forEach(function (variant) {
    try {
      const value = typeof variant === "string" ? variant : (variant && (variant.uri || variant.url || variant.src));
      if (value) { hosts.add(new URL(value, url).hostname); }
    } catch (error) { /* ignore */ }
  });
  const hostList = Array.from(hosts);
  const origin = chrome.runtime.getURL("").replace(/\/$/, "");
  const rule = {
    id: 9001,
    priority: 9001,
    action: {
      type: "modifyHeaders",
      responseHeaders: [
        { header: "access-control-allow-origin", operation: "set", value: origin },
        { header: "access-control-allow-credentials", operation: "set", value: "true" },
        { header: "access-control-allow-methods", operation: "set", value: "GET, HEAD, OPTIONS" },
        { header: "access-control-allow-headers", operation: "set", value: "*" },
        { header: "access-control-expose-headers", operation: "set", value: "Content-Length, Content-Range, Accept-Ranges" }
      ]
    },
    condition: {
      requestDomains: hostList,
      resourceTypes: ["xmlhttprequest", "media", "other"]
    }
  };
  try {
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [9001], addRules: [rule] }, function () {
      void chrome.runtime.lastError;
    });
  } catch (error) { /* ignore */ }
}

// CCTV 等站点的 HLS 切片视频层做了私有混淆/加密（不是标准 EXT-X-KEY AES）。
// hls.js 能解析出时长/分辨率，但解码出来是绿色/彩色花屏；浏览器自带播放器
// 用的是站点私有播放器。这里直接显示封面 + “在网页中播放”，不硬解。
function isPrivateHlsSite(data) {
  try {
    const url = new URL(data.url);
    return /(^|\.)(cntv\.cn|cctv\.com|cctvpic\.com|kcfbest\.com)$/i.test(url.hostname) ||
      /\/asp\/h5e\/hls\//i.test(url.pathname);
  } catch (error) {
    return false;
  }
}

function showPreviewBlocked(data, preview, mediaInfo) {
  const $panel = data.urlPanel && data.urlPanel.length ? data.urlPanel : data.html.find(".url");
  if (preview && preview.length) {
    try { preview[0].pause(); } catch (error) { /* ignore */ }
    preview.hide().removeAttr("src");
  }
  if (!$panel.length) { return; }
  if ($panel.find(".previewBlocked").length) { return; }

  // 兜底块里已经有一个“在网页中播放”，隐藏原来的按钮避免重复。
  data.html.find(".playPageBtn").addClass("hide");

  const cover = data.html.find(".thumb .cover").attr("src") || "";
  const $box = $('<div class="previewBlocked"></div>');
  if (cover) {
    $('<img alt="">').attr("src", cover).appendTo($box);
  }
  const $mask = $('<div class="previewBlockedMask"></div>').appendTo($box);
  $('<span></span>')
    .text(i18n.privateEncryptedPreview || "该站点使用私有加密，扩展内预览会花屏，请用网页播放或下载后转码。")
    .appendTo($mask);
  if (data.html.find(".playPageBtn").length) {
    $('<button type="button" class="button2"></button>')
      .text(i18n.playInPage || "在网页中播放")
      .on("click", function (event) {
        event.stopPropagation();
        data.html.find(".playPageBtn").trigger("click");
      })
      .appendTo($mask);
  }
  mediaInfo.after($box);
}
function AddMedia(data, currentTab = true) {
  data._title = data.title;
  data._pageTitle = data.title;
  data.title = stringModify(data.title);
  //文件名
  data.name = isEmpty(data.name) ? data.title + '.' + data.ext : decodeURIComponent(stringModify(data.name));
  //m3u8 文件名改为显示网页标题（只改显示，data.name 保留原名）
  let displayName = data.name;
  const pageTitle = (!isEmpty(data.title) && data.title != "NULL")
    ? data.title
    : (currentTab ? (G.tabTitle || "") : "");
  if (isM3U8(data) && !isEmpty(pageTitle)) {
    displayName = pageTitle + (data.ext ? '.' + data.ext : '');
  }
  //卡片标题最多显示两行，交给 CSS 截断，不再硬截字符
  let trimName = displayName;
  // 添加页面DOM引用
  Object.defineProperty(data, "pageDOM", {
    get() { return pageDOM; }
  });
  //添加下载文件名
  Object.defineProperty(data, "downFileName", {
    get() {
      let downFileName = G.TitleName ? templates(G.downFileName, data) : data.name;
      downFileName = filterFileName(downFileName);
      if (isEmpty(downFileName)) {
        downFileName = data.name;
      }
      return downFileName;
    },
    configurable: true
  });

  // 文件大小单位转换
  data._size = data.size;
  if (data.size) {
    data.size = byteToSize(data.size);
  }
  // 是否需要解析
  data.parsing = false;
  if (isM3U8(data)) {
    data.parsing = "m3u8";
  } else if (isMPD(data)) {
    data.parsing = "mpd";
  } else if (isJSON(data)) {
    data.parsing = "json";
  }
  // 网站图标
  if (data.favIconUrl && !favicon.has(data.webUrl)) {
    favicon.set(data.webUrl, data.favIconUrl);
  }
  data.isPlay = isPlay(data);

  if (allData.get(currentTab).has(data.requestId)) {
    data.requestId = data.requestId + "_" + Date.now().toString();
  }

  //添加html
  const typeLabel = (data.ext || data.parsing || "file").toString().toUpperCase().slice(0, 4);
  data.html = $(`
        <div class="panel">
            <div class="panel-heading">
                <input type="checkbox" class="DownCheck"/>
                <div class="thumb">
                    <div class="thumb-ph">
                        ${G.ShowWebIco ? `<img class="favicon ${!data.favIconUrl ? "faviconFlag" : ""}" requestId="${data.requestId}" src="${data.favIconUrl}"/>` : ""}
                        <span class="ph-ext">${typeLabel}</span>
                    </div>
                    <img class="cover hide" alt=""/>
                    <span class="typeBadge">${typeLabel}</span>
                    <span class="size ${data.size ? "" : "hide"}">${data.size}</span>
                </div>
                <div class="meta">
                    <div class="titleRow">
                        <span class="group">${data.group && G.showGroup ? `[${data.group}]` : ""}</span>
                        <img src="img/regex.png" class="regex ${data.isRegex ? "" : "hide"}" title="${i18n.regexTitle}"/>
                        <span class="name ${data.parsing || data.isRegex || data.tabId == -1 ? "bold" : ""}">${trimName}</span>
                    </div>
                    <div class="subRow">
                        <span class="host"></span>
                        <span class="chip chip-res hide"></span>
                        <span class="chip chip-est hide"></span>
                        <span class="chip chip-enc hide" title="AES-128">AES</span>
                    </div>
                </div>
                <div class="actions">
                    <button type="button" class="icon actionPrimary" title=""></button>
                    <button type="button" class="icon actionToggle" title="更多">⋯</button>
                    <div class="actionMenu hide"></div>
                    <img src="img/play.png" class="icon play ${data.isPlay ? "" : "hide"}" id="play" title="${i18n.preview}"/>
                    <img src="img/parsing.png" class="icon parsing ${data.parsing ? "" : "hide"}" id="parsing" data-type="${data.parsing}" title="${i18n.parser}"/>
                    <img src="img/aria2.png" class="icon aria2 ${G.enableAria2Rpc ? "" : "hide"}" id="aria2" title="Aria2"/>
                    <img src="img/invoke.svg" class="icon invoke ${G.invoke ? "" : "hide"}" id="invoke" title="${i18n.invoke}"/>
                    <img src="img/send.svg" class="icon send ${G.send2localManual || G.send2local ? "" : "hide"}" id="send2local" title="${i18n.send2local}"/>
                    <img src="img/mqtt.svg" class="icon mqtt ${G.mqttEnable ? "" : "hide"}" id="mqtt" title="${i18n.send2MQTT}"/>
                    <img src="img/copy.png" class="icon copy" id="copy" title="${i18n.copy}"/>
                    <img src="img/delete.svg" class="icon remove" title="${i18n.delete}"/>
                    <button class="btn-primary" id="download" title="${i18n.download}"><img src="img/download.svg" class="download btn-ico" alt=""/><span>${i18n.download}</span></button>
                </div>
            </div>
            <div class="url hide">
                <div id="mediaInfo" data-state="false">
                    ${data.title ? `<b>${i18n.title}:</b> ${data.title}` : ""}
                    ${data.type ? `<br><b>MIME:</b>  ${data.type}` : ""}
                </div>
                <div class="moreButton">
                    <div id="qrcode"><img src="img/qrcode.png" class="icon qrcode" title="二维码"/></div>
                    <div id="catDown"><img src="img/cat-down.png" class="icon cat-down" title="${i18n.downloadWithRequestHeader}"/></div>
                    <div id="catDownFFmpeg"><img src="img/send2ffmpeg.svg" class="icon send2ffmpeg" title="${i18n.sendFfmpeg}"/></div>
                    <div><img src="img/invoke.svg" class="icon invoke" title="${i18n.invoke}"/></div>
                </div>
                <a href="${data.url}" target="_blank">${data.url}</a>
                <br>
                ${data.tabId == G.tabId ? `<button type="button" class="button2 playPageBtn">${i18n.playInPage || "在网页中播放"}</button>` : ""}
                <img id="screenshots" class="hide"/>
                <video id="preview" class="hide" controls></video>
            </div>
        </div>`);
  data.sizeEl = data.html.find(".size");
  data.resEl = data.html.find(".chip-res");
  data.estEl = data.html.find(".chip-est");
  data.encEl = data.html.find(".chip-enc");
  if (displayName !== data.name && isOpaqueFileName(data.name)) {
    data.html.find(".name").attr("title", data.name);
  }
  if (isM3U8(data) && data.size) {
    data.sizeEl.attr("title", "原清单大小 " + data.size);
  }
  ////////////////////////绑定事件////////////////////////
  //展开网址
  data.urlPanel = data.html.find(".url");
  data.urlPanelShow = false;
  data.panelHeading = data.html.find(".panel-heading");
  data.panelHeading.click(function (event) {
    const fromThumb = $(event.target).closest(".thumb").length > 0;
    const isPlayControl = event.target.id == "play";
    const mediaInfo = data.html.find("#mediaInfo");
    const preview = data.html.find("#preview");
    // 面板已展开时点击缩略图：切换预览播放/暂停
    if (fromThumb && data.urlPanelShow) {
      if (isPicture(data)) {
        data.urlPanelShow = false;
        data.urlPanel.hide();
        return false;
      }
      if (preview.length && preview[0] && !preview.hasClass("hide")) {
        try {
          if (!preview[0].paused) {
            preview.trigger("pause");
          } else {
            const played = preview[0].play();
            if (played && played.catch) { played.catch(function () { /* ignore */ }); }
          }
        } catch (error) { /* ignore */ }
        return false;
      }
    }
    data.urlPanelShow = !data.urlPanelShow;
    if (!data.urlPanelShow) {
      if (isPlayControl && !fromThumb) {
        preview.show().trigger("play");
        return false;
      }
      data._thumbAutoPlay = false;
      data.urlPanel.hide();
      if (preview.length && preview[0] && !preview[0].paused) preview.trigger("pause");
      return false;
    }
    data.urlPanel.show();
    if (!mediaInfo.data("state")) {
      mediaInfo.data("state", true);
      if (isM3U8(data) && isPrivateHlsSite(data)) {
        showPreviewBlocked(data, preview, mediaInfo);
        return false;
      }
      if (isM3U8(data)) {
        enablePreviewCors(data.url, data._m3u8Info);
        const hls = new Hls({
          enableWorker: false,
          xhrSetup: function (xhr) {
            // CCTV 等站点的清单/切片需要页面 Cookie，默认 XHR 不带凭据会 403
            xhr.withCredentials = true;
          }
        });
        setRequestHeaders(data.requestHeaders, function () {
          hls.loadSource(data.url);
          hls.attachMedia(preview[0]);
        });
        hls.on(Hls.Events.BUFFER_CREATED, function (event, data) {
          if (data.tracks && !data.tracks.audiovideo) {
            !data.tracks.audio && mediaInfo.append(`<br><b>${i18n.noAudio}</b>`);
            !data.tracks.video && mediaInfo.append(`<br><b>${i18n.noVideo}</b>`);
          }
        });
        hls.on(Hls.Events.ERROR, function (event, info) {
          // 非致命错误（单切片 404、缓冲抖动等）交给 hls.js 自己恢复；
          // 之前无条件 stopLoad 会把还能救的流直接停死。
          if (!info || !info.fatal) { return; }
          hls.stopLoad();
          // 致命错误时不要再让原生 <video> 继续显示“无法播放媒体”和花屏，
          // 直接隐藏播放器，保留上面的线路/元信息与“在网页中播放”兜底。
          try { hls.destroy(); } catch (error) { /* ignore */ }
          preview.hide();
          if (!mediaInfo.text().includes(i18n.playbackFailed || "播放失败")) {
            const code = info && info.response && info.response.code;
            mediaInfo.append(`<br><b>${i18n.playbackFailed || "播放失败"}:</b> ${code ? "HTTP " + code + " · " : ""}${(info && info.details) || "unknown"}`);
          }
          if (!mediaInfo.find(".previewFallback").length && data.html.find(".playPageBtn").length) {
            $('<button type="button" class="button2 previewFallback"></button>')
              .text(i18n.playInPage || "在网页中播放")
              .on("click", function (event) {
                event.stopPropagation();
                data.html.find(".playPageBtn").trigger("click");
              })
              .appendTo(mediaInfo);
          }
        });
        hls.on(Hls.Events.MANIFEST_PARSED, function (event, data) {
          if (data.levels.length > 1 && !mediaInfo.text().includes(i18n.m3u8Playlist)) {
            mediaInfo.append(`<br><b>${i18n.m3u8Playlist}</b>`);
          }
        });
        let totalFragments = 0;
        hls.on(Hls.Events.LEVEL_LOADED, function (event, data) {
          totalFragments = data.details.fragments.length;
        });
        // 通过前5个片段的下载大小和下载时间来估算码率
        const fragments = [];
        function onFragLoaded(event, data) {
          const frag = data.frag;
          const stats = frag && frag.stats;
          if (!frag || !stats || !frag.duration) return;
          const bytes = stats.total || stats.loaded || 0;
          const duration = frag.duration || 0;
          if (!bytes || !duration) return;
          fragments.push({ bytes, duration });
          if (fragments.length >= 5) {
            const totalBytes = fragments.reduce((sum, item) => sum + item.bytes, 0);
            const totalDuration = fragments.reduce((sum, item) => sum + item.duration, 0);
            const bps = totalBytes * 8 / totalDuration;
            mediaInfo.append(`<br><b>${i18n.bitrate}:</b> ${formatBitrate(bps)}`);
            totalFragments && mediaInfo.append(`<br><b>${i18n.estimateSize}:</b> ${byteToSize(totalBytes / fragments.length * totalFragments)}`);
            hls.off(Hls.Events.FRAG_LOADED, onFragLoaded);
          }
        }
        hls.on(Hls.Events.FRAG_LOADED, onFragLoaded);
      } else if (data.isPlay) {
        setRequestHeaders(data.requestHeaders, function () {
          preview.attr("src", data.url);
        });
      } else if (isPicture(data)) {
        setRequestHeaders(data.requestHeaders, function () {
          data.html.find("#screenshots").show().attr("src", data.url);
        });
        return false;
      } else {
        return false;
      }
      preview.on("loadedmetadata", function () {
        preview.show();
        if (data._thumbAutoPlay) {
          data._thumbAutoPlay = false;
          try {
            const played = preview[0].play();
            if (played && played.catch) { played.catch(function () { /* ignore */ }); }
          } catch (error) { /* ignore */ }
        }
        if (this.duration && this.duration != Infinity) {
          data.duration = this.duration;
          mediaInfo.append(`<br><b>${i18n.duration}:</b> ${secToTime(this.duration)}`);
          typeof vdhSetDuration === "function" && vdhSetDuration(data);
        }
        if (this.videoHeight && this.videoWidth) {
          mediaInfo.append(`<br><b>${i18n.resolution}:</b> ${this.videoWidth}x${this.videoHeight}`);
          data.videoWidth = this.videoWidth;
          data.videoHeight = this.videoHeight;
        }
        !isM3U8(data) && getRemoteFileSize(data.url)
          .then(function (size) {
            if (!size || isNaN(size) || size < 1024) return;
            const bps = (size * 8) / data.duration;
            mediaInfo.append(`<br><b>${i18n.bitrate}:</b> ${formatBitrate(bps)}`);
          })
          .catch(function (error) {
            console.warn(error);
          });
      });
    }
    if (isPlayControl && !fromThumb) {
      preview.show().trigger("play");
    } else if (fromThumb && data.isPlay && !isPicture(data) && !(isM3U8(data) && isPrivateHlsSite(data))) {
      // 点击视频缩略图直接预览并播放
      preview.show();
      data._thumbAutoPlay = true;
      try {
        const played = preview[0].play();
        if (played && played.then) {
          played.then(function () { data._thumbAutoPlay = false; }).catch(function () { /* ignore */ });
        }
      } catch (error) { /* ignore */ }
    }
    return false;
  });
  // 二维码
  data.html.find("#qrcode").click(function () {
    const size = data.url.length >= 300 ? 400 : 256;
    $(this).html("").qrcode({ width: size, height: size, text: data.url }).off("click");
  });
  // 猫抓下载器 下载
  data.html.find("#catDown").click(async function () {
    await autoTitleResolveForData(data, true);
    await getClipboardText(data);
    catDownload(data);
  });
  data.html.find("#catDownFFmpeg").click(async function () {
    await autoTitleResolveForData(data, true);
    await getClipboardText(data);
    catDownload(data, { ffmpeg: "addFile" });
  });
  //点击复制网址
  data.html.find('#copy').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    const text = copyLink(data);
    navigator.clipboard.writeText(text);
    Tips(i18n.copiedToClipboard);
    return false;
  });
  // 发送到Aria2
  data.html.find('#aria2').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    aria2AddUri(data, function (data) {
      Tips(i18n.hasSent + JSON.stringify(data), 2000);
    }, function (errMsg) {
      Tips(i18n.sendFailed, 2000);
      console.error(errMsg);
    });
    return false;
  });
  // 下载
  data.html.find('#download').click(async function (event) {
    event.stopPropagation();
    await autoTitleResolveForData(data, true);
    await getClipboardText(data);
    if (G.m3u8dl && (isM3U8(data) || isMPD(data))) {
      if (!data.url.startsWith("blob:")) {
        const m3u8dlArg = templates(G.m3u8dlArg, data);
        const url = 'm3u8dl:' + (G.m3u8dl == 1 ? Base64.encode(m3u8dlArg) : m3u8dlArg);
        if (url.length >= 2046) {
          navigator.clipboard.writeText(m3u8dlArg);
          Tips(i18n.M3U8DLparameterLong, 2000);
          return false;
        }
        // 下载前确认参数
        if (G.m3u8dlConfirm) {
          $('.confirmBar').remove();
          const confirm = createConfirmBar(m3u8dlArg);
          confirm.find("#confirm").click(function () {
            const textarea = getConfirmText(confirm);
            const url = 'm3u8dl:' + (G.m3u8dl == 1 ? Base64.encode(textarea) : textarea);
            if (G.isFirefox) {
              window.location.href = url;
              confirm.remove();
              return false;
            }
            chrome.tabs.update({ url: url });
            confirm.remove();
            return false;
          });
          confirm.find("#close").click(function () {
            $('.confirmBar').remove();
          });
          // 插到当前卡片下方：确认框走正常文档流，popup 随之变高，内容不会被窗口裁掉
          data.html.after(confirm);
          fitConfirmTextarea(confirm);
          revealConfirmBar(confirm);
          requestAnimationFrame(function () { revealConfirmBar(confirm); });
          return false;
        }
        if (G.isFirefox) {
          window.location.href = url;
          return false;
        }
        chrome.tabs.update({ url: url });
        return false;
      }
      Tips(i18n.blobM3u8DLError, 1500);
    }
    if (G.m3u8AutoDown && data.parsing == "m3u8") {
      openParser(data, { autoDown: true });
      return false;
    }
    // B 站单文件/未被聚合的 m4s 分片都必须携带 Referer，浏览器 downloads API 不允许设置该请求头，
    // 改走内置下载器，由 DNR 规则补上 Referer/Origin。
    const isBiliHeaderMedia = data.isBiliSingle || (typeof window.vdhIsBiliSegment === "function" && window.vdhIsBiliSegment(data));
    if (isBiliHeaderMedia) {
      // downFileName 是 AddMedia 定义的非枚举 getter，JSON 传递时补一份普通字段，下载器才能用页面标题命名
      catDownload(Object.assign({}, data, { downFileName: data.downFileName }));
      return false;
    }
    chrome.downloads.download({
      url: data.url,
      filename: data.downFileName,
      saveAs: G.saveAs
    }, function (id) { downData[id] = data; });
    return false;
  });
  // 调用
  data.html.find('.invoke').click(async function (event) {
    event.stopPropagation();
    await autoTitleResolveForData(data, true);
    await getClipboardText(data);
    const url = templates(G.invokeText, data);

    // 下载前确认参数
    if (G.invokeConfirm) {
      $('.confirmBar').remove();
      const confirm = createConfirmBar(url);
      confirm.find("#confirm").click(function () {
        const url = getConfirmText(confirm);
        if (G.isFirefox) {
          window.location.href = url;
          confirm.remove();
          return false;
        }
        chrome.tabs.update({ url: url });
        confirm.remove();
        return false;
      });
      confirm.find("#close").click(function () {
        $('.confirmBar').remove();
      });
      data.html.after(confirm);
      fitConfirmTextarea(confirm);
      revealConfirmBar(confirm);
      requestAnimationFrame(function () { revealConfirmBar(confirm); });
      return false;
    }

    if (G.isFirefox) {
      window.location.href = url;
      return false;
    }
    chrome.tabs.update({ url: url });
    return false;
  });
  //播放
  data.html.find('#play').click(async function () {
    await getClipboardText(data);
    if (isEmpty(G.Player)) { return true; }
    if (G.Player == "$shareApi$" || G.Player == "${shareApi}") {
      navigator.share({ url: data.url });
      return false;
    }
    let url = templates(G.Player, data);
    if (G.isFirefox) {
      window.location.href = url;
      return false;
    }
    chrome.tabs.update({ url: url });
    return false;
  });
  //解析
  data.html.find('#parsing').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    openParser(data);
    return false;
  });
  //在网页中播放（共享页面的 Cookie / Referer，作为预览失败兜底）
  data.html.find(".playPageBtn").click(function (event) {
    event.stopPropagation();
    const fail = function () {
      Tips(i18n.playInPageFailed || "未找到可播放的网页视频");
    };
    const fallback = function () {
      try {
        chrome.tabs.sendMessage(G.tabId, { Message: "playPageVideo" }, function (resp) {
          if (chrome.runtime.lastError || !resp || !resp.ok) { fail(); }
        });
      } catch (error) {
        fail();
      }
    };
    if (chrome.scripting && typeof chrome.scripting.executeScript === "function") {
      try {
        chrome.scripting.executeScript({
          target: { tabId: G.tabId, allFrames: true },
          func: function () {
            const videos = Array.prototype.slice.call(document.querySelectorAll("video"));
            const ready = videos.filter(function (item) {
              return item.videoWidth > 0;
            }).sort(function (a, b) {
              return b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight;
            });
            const video = ready.filter(function (item) { return !item.paused; })[0] || ready[0] || videos[0];
            if (!video) { return false; }
            try {
              video.scrollIntoView({ block: "center", behavior: "smooth" });
              video.muted = false;
              const played = video.play();
              if (played && typeof played.catch === "function") {
                played.catch(function () {
                  video.muted = true;
                  video.play().catch(function () { /* ignore */ });
                });
              }
              return true;
            } catch (error) {
              return false;
            }
          }
        }, function (results) {
          if (chrome.runtime.lastError || !results || !results.some(function (entry) { return entry && entry.result; })) {
            fallback();
          }
        });
      } catch (error) {
        fallback();
      }
    } else {
      fallback();
    }
    return false;
  });
  // 多选框 创建checked属性 值和checked状态绑定
  data._checked = checkboxState;
  data.html.find(".DownCheck").prop("checked", data._checked);
  data.html.find('input').click(function (event) {
    data._checked = this.checked;
    mergeDownButton();
    event.originalEvent.cancelBubble = true;
  });
  Object.defineProperty(data, "checked", {
    get() {
      return data._checked;
    },
    set(newValue) {
      data._checked = newValue;
      data.html.find('input').prop("checked", newValue);
    }
  });
  // 数据发送
  data.html.find("#send2local").click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    send2local("catch", data, data.tabId).then(function (success) {
      success && success?.ok && Tips(i18n.hasSent, 1000);
    }).catch(function (error) {
      error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
    });
    return false;
  });

  // MQTT 发送
  data.html.find("#mqtt").click(async function (event) {
    event.stopPropagation();
    const $mqttButton = $(this);

    // 防止重复点击
    if ($mqttButton.hasClass('mqtt-sending')) {
      return false;
    }

    // 禁用按钮并添加发送中状态
    $mqttButton.addClass('mqtt-sending').prop('disabled', true);

    // 1. 点击后，提示 正在发送到MQTT服务器
    Tips(i18n.sendingToMQTT || "Sending to MQTT server...", 2000);

    await getClipboardText(data);

    sendToMQTT(data).then(function (success) {
      // 5. 已发送消息到 MQTT 服务器
      Tips(i18n.messageSentToMQTT || "Message sent to MQTT server", 2000);
    }).catch(function (error) {
      // 失败时显示详细错误信息
      const errorMsg = error ? error.toString() : (i18n.sendFailed || "Send failed");
      Tips(errorMsg, 10000);
      console.error("MQTT send error:", error);
    }).finally(function () {
      // 恢复按钮状态
      $mqttButton.removeClass('mqtt-sending').prop('disabled', false);
    });
    return false;
  });

  // 使用Map 储存数据
  allData.get(currentTab).set(data.requestId, data);

  // 筛选
  if (!filterExt.has(data.ext)) {
    filterExt.set(data.ext, true);
    const html = $(`<label class="flexFilter" id="${data.ext}"><input type="checkbox" checked>${data.ext}</label>`);
    html.click(function () {
      filterExt.set(this.id, html.find("input").prop("checked"));
      getAllData().forEach(function (value) {
        if (value._mergedAway) { return; }
        if (filterExt.get(value.ext)) {
          value.checked = true;
          value.html.show();
        } else {
          value.checked = false;
          value.html.hide();
        }
      });

      $filter_ext.find("input:checked").length ? $tips.hide() : $tips.html(i18n.noData).show();
    });
    $filter_ext.append(html);
  }
  // 如果被筛选出去 直接隐藏
  if (!filterExt.get(data.ext) || duplicateFilenamesSet?.has(data.name)) {
    data.html.hide();
    data.html.find("input").prop("checked", false);
  }
  duplicateFilenamesSet && duplicateFilenamesSet.add(data.name);

  // 当前页面 m3u8 异步获取总时长，替换“大小”显示
  if (currentTab && isM3U8(data)) {
    fillM3U8Duration(data, data.sizeEl);
  }

  // 卡片增强：域名、封面、删除、选中浮动条
  typeof vdhEnhance === "function" && vdhEnhance(data, currentTab);

  return data.html;
}

function AddKey(key) {
  // 检查key是否合法
  const base64Key = base64ToHex(key);
  if (!base64Key) { return; }

  const data = {};
  data.html = $(`
        <div class="panel">
            <div class="panel-heading">
                <span class="name bold">${key}</span>
                <img src="img/copy.png" class="icon copy" id="copy" title="${i18n.copy}"/>
                <img src="img/send.svg" class="icon send ${G.send2localManual || G.send2local ? "" : "hide"}"" id="send2local" title="${i18n.send2local}"/>
            </div>
            <div class="url hide">
                Hex: ${base64Key}
                <br>
                Base64: ${key}
            </div>
        </div>`);
  data.html.find('.panel-heading').click(function () {
    data.html.find(".url").toggle();
  });
  data.html.find('.copy').click(function () {
    navigator.clipboard.writeText(key);
    Tips(i18n.copiedToClipboard);
    return false;
  });
  data.html.find("#send2local").click(function () {
    send2local("addKey", key).then(function (success) {
      success && success?.ok && Tips(i18n.hasSent, 1000);
    }).catch(function (error) {
      error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
    });
    return false;
  });
  return data.html;
}

/********************绑定事件********************/
//标签切换
$(".Tabs .TabButton").click(function () {
  activeTab = this.id == "currentTab";
  const index = $(this).index();
  $(".Tabs .TabButton").removeClass('Active');
  $(this).addClass("Active");
  $(".container").removeClass("TabShow").eq(index).addClass("TabShow");
  UItoggle();
  $("#filter, #unfold").hide();
  $("#features").hide();
});
  // 其他页面
$('#allTab').click(function () {
  !allCount && chrome.runtime.sendMessage(chrome.runtime.id, { Message: "getAllData" }, function (data) {
    if (!data) { return; }
    const allItems = [];
    for (let key in data) {
      if (key == G.tabId || !Array.isArray(data[key])) { continue; }
      allCount += data[key].length;
      for (let i = 0; i < data[key].length; i++) {
        const item = data[key][i];
        allItems.push(item);
        $all[G.reverse ? 'prepend' : 'append'](AddMedia(item, false));
      }
    }
    allCount && $allMediaList.append($all);
    UItoggle();
    // 测试版：其他页面的卡片同样按各自标签页的 DOM 标题记录套用标题规则
    if (allItems.length) { autoTitleResolveBatch(allItems, true); }
  });
});
// 下载选中文件
$('#DownFile').click(async function () {
  const [checkedData, maxSize] = getCheckedData();
  if (!checkedData.length) {
    return;
  }
  if (checkedData.length >= 10 && !confirm(i18n("confirmDownload", [checkedData.length]))) {
    return;
  }
  await autoTitleResolveBatch(checkedData);
  if (G.enableAria2Rpc) {
    Tips(i18n.hasSent, 2000);
    checkedData.forEach(function (data) {
      aria2AddUri(data);
    });
    return;
  }
  const headerItems = [];
  let index = 0;
  for (let data of checkedData) {
    if (G.m3u8dl && (data.parsing == "m3u8" || data.parsing == "mpd") && !data.url.startsWith("blob:")) {
      const m3u8dlArg = templates(G.m3u8dlArg, data);
      const url = 'm3u8dl:' + (G.m3u8dl == 1 ? Base64.encode(m3u8dlArg) : m3u8dlArg);
      chrome.tabs.create({ url: url });
      continue;
    }
    if (G.m3u8AutoDown && data.parsing == "m3u8") {
      openParser(data, { autoDown: true, autoClose: true });
      continue;
    }
    // B 站单文件/原始 m4s 需要带 Referer，不能走 chrome.downloads.download（会 403 存成 .htm）
    const isBiliHeaderMedia = data.isBiliSingle || (typeof window.vdhIsBiliSegment === "function" && window.vdhIsBiliSegment(data));
    if (isBiliHeaderMedia) {
      headerItems.push(Object.assign({}, data, { downFileName: data.downFileName }));
      continue;
    }
    // 以防止popup页面被关闭 丢失下载数据 批量下载前临时修改为 后台下载
    G.downActive = true;

    index++;
    setTimeout(function () {
      chrome.downloads.download({
        url: data.url,
        filename: data.downFileName
      }, function (id) { downData[id] = data; });
    }, index * 100);
  };
  if (headerItems.length) {
    catDownload(headerItems);
  }
});
// 合并下载
$mergeDown.click(async function () {
  const [checkedData, maxSize] = getCheckedData();
  await autoTitleResolveBatch(checkedData);
  // for (let data of checkedData) {
  //   await getClipboardText(data);
  // }
  const taskId = Date.parse(new Date());
  // 都是m3u8 自动合并并发送到ffmpeg
  if (checkedData.every(data => isM3U8(data))) {
    checkedData.forEach(function (data, index) {
      openParser(data, { ffmpeg: "merge", quantity: checkedData.length, taskId: taskId, autoDown: true, autoClose: true, isMaster: index === 0 });
    });
    return true;
  }
  catDownload(checkedData, { ffmpeg: "merge" })
});
// 复制选中文件
$('#AllCopy').click(function () {
  const url = [];
  getData().forEach(function (data) {
    data.checked && url.push(copyLink(data));
  });
  navigator.clipboard.writeText(url.join("\n"));
  Tips(i18n.copiedToClipboard);
});
// 全选 反选
$('#AllSelect, #invertSelection').click(function () {
  checkboxState = !checkboxState;
  let checked = false;
  if (this.id == "AllSelect") {
    checked = true;
    checkboxState = true;
  }
  getData().forEach(function (data) {
    if (data._mergedAway) { return; }
    data.checked = checked ? checked : !data.checked;
  });
  mergeDownButton();
});
// unfoldAll展开全部  unfoldPlay展开可播放 unfoldFilter展开选中的 fold关闭展开
$('#unfoldAll, #unfoldPlay, #unfoldFilter, #fold').click(function () {
  $("#features").hide();
  if (this.id == "unfoldAll") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      !data.urlPanelShow && data.panelHeading.click();
    });
  } else if (this.id == "unfoldPlay") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      data.isPlay && !data.urlPanelShow && data.panelHeading.click();
    });
  } else if (this.id == "unfoldFilter") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      data.checked && !data.urlPanelShow && data.panelHeading.click();
    });
  } else if (this.id == "fold") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      data.urlPanelShow && data.panelHeading.click();
    });
  }
});
// 捕捉/录制 展开按钮 筛选按钮 按钮
// $('#Catch, #openUnfold, #openFilter, #more').click(function () {
$('#openFilter, #more').click(function () {
  const $panel = $(`#${this.getAttribute("panel")}`);
  $panel.css("bottom", $down[0].offsetHeight + "px");
  $(".more").not($panel).hide();
  if ($panel.is(":hidden")) {
    $panel.css("display", "flex");
    // const _height = $panel[0].offsetHeight + $down[0].offsetHeight;
    // $(".container").css("margin-bottom", _height);
    return;
  }
  // $(".container").css("margin-bottom", $down[0].offsetHeight + "px");
  $panel.hide();
});

// 正则筛选
$("#regularText").bind('keypress', function (event) {
  if (event.keyCode == "13") {
    $tips.hide();
    const input = $(this).val();
    if (input == "") {
      getData().forEach(function (data) {
        if (data._mergedAway) { return; }
        data.checked = true;
        data.html.show();
      });
      return;
    }
    const regex = new RegExp($(this).val());
    let remainingCount = 0;
    getData().forEach(function (data) {
      if (data._mergedAway) { return; }
      data.checked = true;
      data.html.show();
      if (!regex.test(data.url)) {
        data.checked = false;
        data.html.hide();
        return;
      }
      remainingCount++;
    });
    remainingCount === 0 && $tips.html(i18n.noData).show();
    $("#filter").hide();
  }
});

// 删除重复文件名
$("#filter-duplicateFilenames, #features-duplicateFilenames").click(function () {
  duplicateFilenamesSet = new Set();
  getData().forEach(function (value) {
    if (duplicateFilenamesSet.has(value.name)) {
      value.html.hide();
      value.checked = false;
      return;
    }
    duplicateFilenamesSet.add(value.name);
  });
  $("#filter").hide();
  mergeDownButton();
});

// 清空数据
$('#Clear').click(function () {
  chrome.runtime.sendMessage({ Message: "clearData", tabId: G.tabId, type: activeTab });
  chrome.runtime.sendMessage({ Message: "ClearIcon", type: activeTab, tabId: G.tabId });
  if (activeTab) {
    currentCount = 0;
    window._biliSingleAdded = false;
    window._biliAggregating = false;
    $current.empty();
  } else {
    allCount = 0;
    $all.empty();
  }
  allData.get(activeTab).clear();
  UItoggle();
});
// 模拟手机端
$("#MobileUserAgent").click(function () {
  chrome.runtime.sendMessage({ Message: "mobileUserAgent", tabId: G.tabId }, function () {
    G.refreshClear && $('#Clear').click();
    updateButton();
  });
});
// 自动下载
$("#AutoDown").click(function () {
  chrome.runtime.sendMessage({ Message: "autoDown", tabId: G.tabId }, function () {
    updateButton();
  });
});
// 深度搜索 缓存捕捉 注入脚本
$("[type='script']").click(function () {
  chrome.runtime.sendMessage({ Message: "script", tabId: G.tabId, script: this.id + ".js" }, function () {
    G.autoClearMode > 0 && $('#Clear').click();
    updateButton();
  });
});
// 102以上开启 捕获按钮/注入脚本
if (G.version >= 102) {
  $("[type='script']").show();
}
// Firefox 关闭一些功能 修复右边滚动条遮挡
if (G.isFirefox) {
  $("body").addClass("fixFirefoxRight");
  $(".firefoxHide").each(function () { $(this).hide(); });
  if (G.version < 128) {
    $(".firefoxHideScript").each(function () { $(this).hide(); });
  }
}
// 跳转页面
$("[go]").click(function () {
  let url = this.getAttribute("go");
  if (url == "ffmpegURL") {
    chrome.tabs.create({ url: G.ffmpegConfig.url })
    return;
  }
  chrome.tabs.create({ url: url });
});
// 暂停 启用
$("#enable").click(function () {
  chrome.runtime.sendMessage({ Message: "enable" }, function (state) {
    $("#enable").html(state ? i18n.pause : i18n.enable);
  });
});
// 弹出窗口
$("#popup").click(function () {
  chrome.tabs.get(G.tabId, function (tab) {
    switch (G.popupMode) {
      case 0:
        chrome.tabs.create({ url: `preview.html?tabId=${G.tabId}`, index: tab.index + 1 });
        break;
      case 1:
        chrome.tabs.create({ url: `popup.html?tabId=${G.tabId}&type=tab`, index: tab.index + 1 });
        break;
      case 2:
        chrome.windows.create({ url: `preview.html?tabId=${G.tabId}`, type: "popup", height: 1080, width: 1920 });
        break;
      case 3:
        chrome.windows.create({ url: `popup.html?tabId=${G.tabId}&type=window`, type: "popup", height: 1080, width: 1920 });
        break;
      default:
        chrome.tabs.create({ url: `preview.html?tabId=${G.tabId}`, index: tab.index + 1 });
        break;
    }
    window.close();
  });
});
$("#currentPage").click(function () {
  chrome.tabs.query({ active: true, currentWindow: false }, function (tabs) {
    chrome.tabs.update({ url: `popup.html?tabId=${tabs[0].id}${_type ? "&type=" + _type : ""}` });
  });
});

// 发送到本地 多个
$("#send2localSelect").click(function () {
  if (window.confirm(i18n("send2localTips")) && getData().size > 1) {
    const checkedData = [];
    getData().forEach(function (item) {
      if (item.checked) {
        checkedData.push(item);
      }
    });
    send2localArray("catch", checkedData, G.tabId).then(function (success) {
      success && success?.ok && Tips(i18n.hasSent, 1000);
    }).catch(function (error) {
      error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
    });
    return;
  }
  getData().forEach(function (item) {
    if (item.checked) {
      send2local("catch", item, item.tabId).then(function (success) {
        success && success?.ok && Tips(i18n.hasSent, 1000);
      }).catch(function (error) {
        error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
      });
    }
  });
});

// 复制所有疑似密钥
$("#maybeKeyCopy").click(function () {
  const keys = [];
  $("#maybeKey .name").each(function () {
    keys.push(`base64: ${$(this).text()}\nhex: ${base64ToHex($(this).text())}`);
  });
  if (keys.length == 0) { return; }
  navigator.clipboard.writeText(keys.join("\n\n"));
  Tips(i18n.copiedToClipboard);
});

async function getPageDOM() {
  try {
    const result = await new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(G.tabId, { Message: "getPage" }, { frameId: 0 }, (response) => {
        if (chrome.runtime.lastError) {
          reject(null);
        } else {
          resolve(response);
        }
      });
    });

    return result ? new DOMParser().parseFromString(sanitizeHtmlString(result), 'text/html') : null;
  } catch (error) {
    return null;
  }
}
// 一些需要等待G变量加载完整的操作
const interval = setInterval(async function () {
  if (!G.initSyncComplete || !G.initLocalComplete || !G.tabId) { return; }
  clearInterval(interval);

  if (G.popup && !_tabId) {
    $("#popup").click();
    return;
  }
  // 侧边面板模式 body 宽度100%
  if (_tabId) {
    G.tabId = _tabId;
    $("body").css("width", "100%");
    $("#down").css("justify-content", "center").find("button").css("margin-left", "5px");
    _type == "window" && $("#currentPage").show();
  }

  // 获取页面DOM
  if (G.getHtmlDOM) {
    getPageDOM().then(dom => {
      pageDOM = dom;
    }).catch(error => {
      console.error('Error getting page DOM:', error);
    });
  }

  // 填充数据
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "getData", tabId: G.tabId }, function (data) {
    if (!data || data === "OK") {
      $tips.html(isBlockedSite ? i18n("isBlockedSite") : i18n.noData);
      $tips.attr("data-i18n", isBlockedSite ? "isBlockedSite" : "noData");
      autoMergePageMediaCandidates();
      return;
    }
    currentCount = data.length;
    if (currentCount >= 500 && confirm(i18n("confirmLoading", [currentCount]))) {
      $mediaList.append($current);
      UItoggle();
      return;
    }

    /**
     * 通过计算时间差来判断是否为同一组资源。
     * 如果时间差小于等于G.groupTime，则认为是同一组资源，并为它们分配相同的组号。
     */
    // let group = 1;
    // for (let key = 0; key < currentCount; key += 2) {
    //   const current = data[key];
    //   const next = data[key + 1];
    //   const shouldGroup = next
    //     && Math.abs(current.getTime - next.getTime) <= G.groupTime
    //     && !(current.type?.startsWith('audio') && next.type?.startsWith('audio'))
    //     && (current.ext === 'm3u8') === (next.ext === 'm3u8');
    //   if (shouldGroup) {
    //     current.group = group;
    //     next.group = group;
    //     group++;
    //   }
    //   $current[G.reverse ? "prepend" : "append"](AddMedia(current));
    //   if (next) {
    //     $current[G.reverse ? "prepend" : "append"](AddMedia(next));
    //   }
    // }

    if (G.showGroup) {
      let group = 1;
      // 判断是否是一组
      const canGroup = (a, b) => {
        if (!a || !b) return false;
        return Math.abs(a.getTime - b.getTime) <= G.groupTime
          && !(a.type?.startsWith('audio') && b.type?.startsWith('audio'))
          && (a.ext === 'm3u8') === (b.ext === 'm3u8');
      };
      let i = 0;
      while (i < currentCount) {
        const current = data[i];
        const next1 = data[i + 1];
        const next2 = data[i + 2];

        const match1 = canGroup(current, next1);
        const match2 = canGroup(next1, next2);

        if (match1) {
          const diff1 = Math.abs(current.getTime - next1.getTime);
          const diff2 = match2 ? Math.abs(next1.getTime - next2.getTime) : Infinity;

          // 【最优匹配判断】：如果 next1 和 next2 也能成组，且它们的时间差更小
          // 说明 next1 应该和 next2 结合，当前项 current 应当被跳过（单列）
          if (match2 && diff2 < diff1) {
            $current[G.reverse ? "prepend" : "append"](AddMedia(current));
            i++; // 当前项未成组，游标只前进 1 步
            continue;
          } else {
            // current 和 next1 结合是当前最佳选择
            current.group = group;
            next1.group = group;
            group++;

            $current[G.reverse ? "prepend" : "append"](AddMedia(current));
            $current[G.reverse ? "prepend" : "append"](AddMedia(next1));
            i += 2; // 两项成功分组，游标前进 2 步
            continue;
          }
        } else {
          // current 和 next1 无法成组，直接渲染 current
          $current[G.reverse ? "prepend" : "append"](AddMedia(current));
          i++; // 游标前进 1 步
        }
      }
    } else {
      data.forEach(item => {
        $current[G.reverse ? "prepend" : "append"](AddMedia(item));
      });
    }

    $mediaList.append($current);
    UItoggle();
    // B 站 DASH 分片会先隐藏，这里统一换成一条可播放的 MP4
    typeof window.vdhBiliAggregate === "function" && window.vdhBiliAggregate();
    // 测试版：异步识别当前页面各视频自己的标题（仅用于调用/保存文件名，识别失败保留原网页标题）
    autoTitleResolveCurrentTab();
    autoMergePageMediaCandidates();
  });
  // 监听资源数据
  chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
    if (!Message.Message || !Message.data) { return; }
    // 添加资源
    if (Message.Message == "popupAddData") {
      const isCurrentTab = Message.data.tabId == G.tabId;
      // 已生成 B 站单文件 MP4 后，后续迟到的 m4s 分片不要再进 allData/DOM，否则重开 popup 会同时出现分片和 MP4 两张卡片
      if (isCurrentTab && window._biliSingleAdded && typeof window.vdhIsBiliSegment === "function" && window.vdhIsBiliSegment(Message.data)) {
        sendResponse("OK");
        return true;
      }
      // DOM 兜底条目已存在时，用真正抓包到的信息补全并去重，避免出现两张同地址卡片
      if (isCurrentTab) {
        const existingPageMedia = typeof autoFindPageMediaByUrl === "function" ? autoFindPageMediaByUrl(Message.data.url) : null;
        if (existingPageMedia && existingPageMedia._fromPageMedia) {
          if (Message.data.requestHeaders) { existingPageMedia.requestHeaders = Message.data.requestHeaders; }
          if (Message.data.cookie) { existingPageMedia.cookie = Message.data.cookie; }
          if (Message.data.type) { existingPageMedia.type = Message.data.type; }
          if (Message.data.size) {
            existingPageMedia._size = Message.data.size;
            existingPageMedia.size = byteToSize(Message.data.size);
            try { existingPageMedia.html.find(".size").text(existingPageMedia.size).removeClass("hide"); } catch (e) { /* ignore */ }
          }
          autoTitleResolveForData(existingPageMedia, false);
          sendResponse("OK");
          return true;
        }
      }
      const html = AddMedia(Message.data, isCurrentTab);
      if (!isCurrentTab) {
        autoTitleResolveForData(Message.data, false);
      }
      if (isCurrentTab) {
        autoTitleResolveForData(Message.data, false);
        !currentCount && $mediaList.append($current);
        currentCount = typeof window.vdhVisibleCount === "function" ? window.vdhVisibleCount() : currentCount + 1;
        $current[G.reverse ? 'prepend' : 'append'](html);
        UItoggle();
        // 新到的 B 站 m4s 分片：延迟合并成单文件
        if (typeof window.vdhIsBiliSegment === "function" && window.vdhIsBiliSegment(Message.data)) {
          setTimeout(function () {
            typeof window.vdhBiliAggregate === "function" && window.vdhBiliAggregate();
          }, 250);
        }
      } else if (allCount) {
        allCount++;
        $all[G.reverse ? 'prepend' : 'append'](html);
        UItoggle();
      }
      sendResponse("OK");
      return true;
    }
    // 添加疑似密钥
    if (Message.Message == "popupAddKey") {
      $("#maybeKeyTab").show();
      chrome.tabs.query({}, function (tabs) {
        let tabId = -1;
        for (let item of tabs) {
          if (item.url == Message.url) {
            tabId = item.id;
            break;
          }
        }
        if (tabId == -1 || tabId == G.tabId) {
          $maybeKey.append(AddKey(Message.data));
        }
        !$("#maybeKey .panel").length && $("#maybeKeyCopy").before($maybeKey);
      });
      sendResponse("OK");
      return true;
    }
  });
  // 获取模拟手机 自动下载 捕获 状态
  updateButton();

  // 上一次设定的倍数
  $("#playbackRate").val(G.playbackRate);

  loadCSS();

  const observer = new MutationObserver(updateDownHeight);
  observer.observe($down[0], { childList: true, subtree: true, attributes: true });
  setTimeout(updateDownHeight, 500);
  // 疑似密钥
  chrome.webNavigation.getAllFrames({ tabId: G.tabId }, function (frames) {
    if (!frames) { return; }
    for (let frame of frames) {
      chrome.tabs.sendMessage(G.tabId, { Message: "getKey" }, { frameId: frame.frameId }, function (result) {
        if (chrome.runtime.lastError || !result || result.length == 0) { return; }
        $("#maybeKeyTab").show();
        for (let key of result) {
          $maybeKey.append(AddKey(key));
        }
        $("#maybeKeyCopy").before($maybeKey);
        UItoggle();
      });
    }
  });

  // 是否屏蔽网站
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "blockUrlHas", tabId: G.tabId }, function (response) {
    if (response) {
      isBlockedSite = true;
      $tips.html(i18n("isBlockedSite")).show();
      $tips.attr("data-i18n", "isBlockedSite");
    }
  });
}, 0);
/********************绑定事件END********************/
window.addEventListener('beforeunload', function () {
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "clearRedundant" });
  try {
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [9001] });
  } catch (error) { /* ignore */ }
});

// 按钮状态更新
function updateButton() {
  chrome.runtime.sendMessage({ Message: "getButtonState", tabId: G.tabId }, function (state) {
    for (let key in state) {
      const $DOM = $(`#${key}`);
      if (key == "MobileUserAgent") {
        $DOM.html(state.MobileUserAgent ? i18n.closeSimulation : i18n.simulateMobile);
        continue;
      }
      if (key == "AutoDown") {
        $DOM.html(state.AutoDown ? i18n.closeDownload : i18n.autoDownload);
        continue;
      }
      if (key == "enable") {
        $DOM.html(state.enable ? i18n.pause : i18n.enable);
        continue;
      }
      const script = G.scriptList.get(key + ".js");
      $DOM.html(state[key] ? script.off : script.name);
    }
  });
}
/* 格式判断 */
function isPlay(data) {
  if (G.Player && !isJSON(data) && !isPicture(data)) { return true; }
  const typeArray = ['video/ogg', 'video/mp4', 'video/webm', 'audio/ogg', 'audio/mp3', 'audio/wav', 'audio/m4a', 'video/3gp', 'video/mpeg', 'video/mov'];
  return isMediaExt(data.ext) || typeArray.includes(data.type) || isM3U8(data);
}

// 猫抓下载器
let catDownloadIsProcessing = false;
function catDownload(data, extra = {}) {
  // 防止连续多次提交
  if (catDownloadIsProcessing) {
    setTimeout(() => {
      catDownload(data, extra);
    }, 233);
    return;
  }
  catDownloadIsProcessing = true;
  if (!Array.isArray(data)) { data = [data]; }

  // 储存数据到临时变量 提高检索速度
  localStorage.setItem('downloadData', JSON.stringify(data));

  // 如果大于2G 询问是否使用流式下载
  if (!extra.ffmpeg && !G.downStream && Math.max(...data.map(item => item._size)) > G.chromeLimitSize && confirm(i18n("fileTooLargeStream", ["2G"]))) {
    extra.downStream = 1;
  }
  // 发送消息给下载器
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "catDownload", data: data }, (message) => {
    // 不存在下载器或者下载器出错 新建一个下载器
    if (chrome.runtime.lastError || !message || message.message != "OK") {
      createCatDownload(data, extra);
      return;
    }
    catDownloadIsProcessing = false;
  });
}
function createCatDownload(data, extra) {
  chrome.tabs.get(G.tabId, function (tab) {
    const arg = {
      url: `/downloader.html?${new URLSearchParams({
        requestId: data.map(item => item.requestId).join(","),
        ...extra
      })}`,
      index: tab.index + 1,
      active: !G.downActive
    };
    chrome.tabs.create(arg, (tab) => {
      // 循环获取tab.id 的状态 准备就绪 重置任务状态
      const interval = setInterval(() => {
        chrome.tabs.get(tab.id, (tab) => {
          if (chrome.runtime.lastError || tab.status == "complete") {
            clearInterval(interval);
            catDownloadIsProcessing = false;
          }
        });
      });
    });
  });
}

// 提示
function Tips(text, delay = 200) {
  // 获取当前提示元素
  const $tips = $('#TipsFixed');

  // 停止当前所有动画
  $tips.stop(true, true);

  // 设置新内容并显示
  $tips
    .html(text)
    .fadeIn(500)
    .delay(delay)
    .fadeOut(500);
}
/*
* 有资源 隐藏无资源提示
* 更新数量显示
* 如果标签是其他设置 隐藏底部按钮
*/
function UItoggle() {
  const size = getData().size;
  size > 0 ? $tips.hide() : $tips.show().html(isBlockedSite ? i18n("isBlockedSite") : i18n.noData);
  $currentCount.text(currentCount ? `[${currentCount}]` : "");
  $allCount.text(allCount ? `[${allCount}]` : "");
  const id = $('.TabShow').attr("id");
  if (id != "mediaList" && id != "allMediaList") {
    $tips.hide();
    $down.hide();
  } else if ($down.is(":hidden")) {
    $down.show();
  }
  // 更新图标
  $(".faviconFlag").each(function () {
    const data = getData(this.getAttribute("requestId"));
    if (data && data.webUrl && favicon.has(data.webUrl)) {
      this.setAttribute("src", favicon.get(data.webUrl));
      this.classList.remove("faviconFlag");
    }
  });
  size >= 2 ? mergeDownButton() : $mergeDown.attr('disabled', true);
  // 工具栏角标跟当前页面数量一致（合并线路后也同步）
  typeof window.vdhSyncBadge === "function" && window.vdhSyncBadge();
}
// 检查是否符合条件 更改 合并下载 按钮状态
function mergeDownButtonCheck(data) {
  if (!data.type) {
    return isMediaExt(data.ext);
  }
  return isMediaExt(data.ext) || data.type.startsWith("video") || data.type.startsWith("audio") || data.type.endsWith("octet-stream");
}
function mergeDownButton() {
  const [checkedData, maxSize] = getCheckedData();
  if (checkedData.length != 2 || (!G.isFirefox && maxSize > G.chromeLimitSize)) {
    // $mergeDown.hide();
    $mergeDown.attr('disabled', true);
    return;
  }
  if (checkedData.every(mergeDownButtonCheck) || checkedData.every(data => isM3U8(data))) {
    // $mergeDown.show();
    $mergeDown.removeAttr('disabled');
  }
}
// 获取当前标签 所有选择的文件
function getCheckedData() {
  const checkedData = [];
  let maxSize = 0;
  getData().forEach(function (data) {
    if (data._mergedAway) { return; }
    if (data.checked) {
      const size = data._size ?? 0;
      maxSize = size > maxSize ? size : maxSize;
      checkedData.push(data);
    }
  });
  return [checkedData, maxSize];
}
/* ---------- 视频标题自动识别（猫抓测试版） ---------- */
// 从页面收集到的记录：{ urls: [媒体地址...], title: 视频标题, source, priority }
let autoTitleRecords = [];
let autoTitleRecordsTime = 0;
let autoTitleRecordPromise = null;

function autoTitleParseUrl(u) {
  try {
    const url = new URL(u, location.href);
    const pathname = url.pathname.replace(/\/{2,}/g, "/");
    let filename = "";
    try { filename = decodeURIComponent(pathname.split("/").pop() || ""); } catch (e) { filename = pathname.split("/").pop() || ""; }
    let href = url.href;
    if (url.origin && url.origin !== "null") { href = url.origin + pathname + url.search; }
    return { href: href, pathname: pathname, filename: filename };
  } catch (e) {
    return null;
  }
}

function autoTitleUrlKey(u) {
  const p = autoTitleParseUrl(u);
  return p ? p.href : String(u || "");
}

function autoTitleIsGenericFilename(name) {
  if (!name || name.length < 8) { return true; }
  return /^(index|playlist|master|main|media|video|stream|out|source|manifest|chunklist)[^/]*\.(m3u8|mpd|mp4|ts)$/i.test(name);
}

function autoTitleUrlScore(resourceUrl, recordUrl) {
  const a = autoTitleParseUrl(resourceUrl);
  const b = autoTitleParseUrl(recordUrl);
  if (!a || !b) { return 0; }
  if (a.href === b.href) { return 100; }
  if (a.pathname === b.pathname) { return 95; }
  const genericA = autoTitleIsGenericFilename(a.filename);
  const genericB = autoTitleIsGenericFilename(b.filename);
  if (!genericA && a.filename === b.filename) {
    return 85;
  }
  // 同一目录下的通用文件名（index.m3u8 / playlist.m3u8 等）按目录匹配
  if (genericA || genericB) {
    const dirA = a.pathname.slice(0, a.pathname.lastIndexOf("/") + 1);
    const dirB = b.pathname.slice(0, b.pathname.lastIndexOf("/") + 1);
    if (dirA && dirA === dirB && dirA.length > 8) { return 70; }
  }
  if (a.href.indexOf(b.href) >= 0 || b.href.indexOf(a.href) >= 0) { return 80; }
  // blob: 地址可能是播放器 script 里生成的，无法通过文件名匹配，交给其他记录或回退
  return 0;
}

function autoTitleFindForDataWithRecords(data, records) {
  if (!data || !data.url || !records || !records.length) { return ""; }
  const pageTitle = data._pageTitle || "";
  let best = { score: 0, title: "" };
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || !rec.title || !rec.urls || !rec.urls.length) { continue; }
    let bestUrlScore = 0;
    for (let j = 0; j < rec.urls.length; j++) {
      const s = autoTitleUrlScore(data.url, rec.urls[j]);
      if (s > bestUrlScore) { bestUrlScore = s; }
    }
    if (!bestUrlScore) { continue; }
    let score = bestUrlScore + (rec.priority || 0);
    if (rec.title === pageTitle) { score -= 30; }
    if (score > best.score) {
      best = { score: score, title: rec.title };
    }
  }
  return best.score > 0 ? best.title : "";
}

function autoTitleFindForData(data) {
  return autoTitleFindForDataWithRecords(data, autoTitleRecords);
}

function autoTitleWithTimeout(promise, ms, fallback) {
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (value) {
      if (done) { return; }
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(function () { finish(fallback); }, ms);
    promise.then(function (value) { finish(value); }, function () { finish(fallback); });
  });
}

function autoTitleGetFrameIds(tabId) {
  tabId = tabId || G.tabId;
  return new Promise(function (resolve) {
    if (!tabId) { resolve([0]); return; }
    try {
      chrome.webNavigation.getAllFrames({ tabId: tabId }, function (frames) {
        if (chrome.runtime.lastError || !frames || !frames.length) { resolve([0]); return; }
        resolve(frames.map(function (f) { return f.frameId; }));
      });
    } catch (e) {
      resolve([0]);
    }
  });
}

function autoTitleRequestFrame(tabId, frameId, message) {
  return new Promise(function (resolve) {
    if (!tabId) { resolve([]); return; }
    try {
      chrome.tabs.sendMessage(tabId, message || { Message: "autoVideoTitles" }, { frameId: frameId }, function (res) {
        if (chrome.runtime.lastError) { resolve([]); return; }
        resolve(Array.isArray(res) ? res : []);
      });
    } catch (e) {
      resolve([]);
    }
  });
}

async function autoTitleFetchRecordsForTab(tabId) {
  const frameIds = await autoTitleWithTimeout(autoTitleGetFrameIds(tabId), 800, [0]);
  const lists = await Promise.all(frameIds.map(function (fid) {
    return autoTitleWithTimeout(autoTitleRequestFrame(tabId, fid), 1000, []);
  }));
  let records = [];
  lists.forEach(function (list) {
    if (list && list.length) { records = records.concat(list); }
  });
  return records;
}

// 实时读取页面各 frame 的视频标题记录（短时间内复用，避免连续点击重复扫描）
function autoTitleRefreshRecords(force) {
  if (!G.autoVideoTitle || !G.tabId) { return Promise.resolve([]); }
  const now = Date.now();
  if (!force && autoTitleRecords.length && now - autoTitleRecordsTime < 800) {
    return Promise.resolve(autoTitleRecords);
  }
  if (autoTitleRecordPromise) { return autoTitleRecordPromise; }
  autoTitleRecordPromise = (async function () {
    const records = await autoTitleFetchRecordsForTab(G.tabId);
    autoTitleRecords = records;
    autoTitleRecordsTime = Date.now();
    return records;
  })();
  return autoTitleRecordPromise.then(function (records) {
    autoTitleRecordPromise = null;
    return records;
  }, function () {
    autoTitleRecordPromise = null;
    return autoTitleRecords;
  });
}

// 其他页面：按 tabId 读取对应标签页内容脚本的标题记录并缓存
const autoTitleOtherRecords = new Map();
function autoTitleRefreshRecordsForTab(tabId, force) {
  if (!tabId || String(tabId) === String(G.tabId)) {
    return autoTitleRefreshRecords(force);
  }
  if (!G.autoVideoTitle) { return Promise.resolve([]); }
  const now = Date.now();
  const entry = autoTitleOtherRecords.get(tabId);
  if (!force && entry && entry.records.length && now - entry.time < 800) {
    return Promise.resolve(entry.records);
  }
  if (entry && entry.promise) { return entry.promise; }
  const prevRecords = entry ? entry.records : [];
  const promise = autoTitleFetchRecordsForTab(tabId).then(function (records) {
    autoTitleOtherRecords.set(tabId, { records: records, time: Date.now(), promise: null });
    return records;
  }, function () {
    return prevRecords;
  });
  autoTitleOtherRecords.set(tabId, { records: prevRecords, time: entry ? entry.time : 0, promise: promise });
  return promise;
}

function autoTitleDataTabId(data) {
  let tabId = data && data.tabId;
  if (tabId === undefined || tabId === null || tabId === "" || Number(tabId) === -1) { tabId = G.tabId; }
  return tabId;
}

function autoTitleApply(data, title) {
  if (!data || !title) { return; }
  data._videoTitle = title;
  data._title = title; // 模板里的 ${title} 使用视频自己的标题
  try {
    if (data.html && data.html.find) {
      const shown = title + (data.ext ? "." + data.ext : "");
      data.html.find(".name").text(shown);
    }
  } catch (e) { /* ignore */ }
}

async function autoTitleResolveForData(data, force) {
  if (!G.autoVideoTitle || !data || !data.url) { return ""; }
  try {
    const targetTabId = autoTitleDataTabId(data);
    const records = String(targetTabId) === String(G.tabId)
      ? await autoTitleRefreshRecords(!!force)
      : await autoTitleRefreshRecordsForTab(targetTabId, !!force);
    const title = autoTitleFindForDataWithRecords(data, records);
    if (title) { autoTitleApply(data, title); }
    return title;
  } catch (e) {
    return "";
  }
}

async function autoTitleResolveBatch(list, force) {
  if (!G.autoVideoTitle || !Array.isArray(list) || !list.length) { return; }
  try {
    const groups = new Map();
    list.forEach(function (item) {
      if (!item || !item.url) { return; }
      const tabId = autoTitleDataTabId(item);
      const key = String(tabId);
      if (!groups.has(key)) { groups.set(key, { tabId: tabId, items: [] }); }
      groups.get(key).items.push(item);
    });
    for (const group of groups.values()) {
      let records;
      if (String(group.tabId) === String(G.tabId)) {
        records = await autoTitleRefreshRecords(force !== false);
      } else {
        records = await autoTitleRefreshRecordsForTab(group.tabId, force !== false);
      }
      group.items.forEach(function (item) {
        const title = autoTitleFindForDataWithRecords(item, records);
        if (title) { autoTitleApply(item, title); }
      });
    }
  } catch (e) { /* ignore */ }
}

async function autoTitleResolveCurrentTab() {
  if (!G.autoVideoTitle) { return; }
  try {
    await autoTitleRefreshRecords(true);
    allData.get(true).forEach(function (data) {
      if (!data || data._mergedAway || !data.url) { return; }
      const title = autoTitleFindForData(data);
      if (title) { autoTitleApply(data, title); }
    });
  } catch (e) { /* ignore */ }
}

/* ---------- 页面内媒体地址兜底（测试版） ---------- */
// 有些播放器 preload=none，点击播放前不会发出 m3u8 请求，扩展嗅探不到任何资源；
// 这里把页面 DOM/内联脚本里已经存在的媒体地址合并进列表，等真正播放时再用抓包信息补全。
let autoPageMediaMerging = false;

function autoFindPageMediaByUrl(url) {
  if (!url) { return null; }
  const key = autoTitleUrlKey(url);
  let found = null;
  allData.get(true).forEach(function (item) {
    if (found || !item || !item.url) { return; }
    if (autoTitleUrlKey(item.url) === key) { found = item; }
  });
  return found;
}

function autoBuildPageMediaData(candidate, index, pageInfo) {
  let filename = "";
  let ext = candidate.ext || "";
  const pageUrl = (pageInfo && pageInfo.url) || G.tabUrl || "";
  const pageTitle = (pageInfo && pageInfo.title) || G.tabTitle || "NULL";
  try {
    const u = new URL(candidate.url);
    const pathname = u.pathname.replace(/\/{2,}/g, "/");
    filename = decodeURIComponent(pathname.split("/").pop() || "");
    if (!ext) {
      const mm = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
      if (mm) { ext = mm[1]; }
    }
  } catch (e) { /* ignore */ }
  filename = filename || ("video" + (ext ? "." + ext : ""));
  let origin = "";
  let mediaOrigin = "";
  try { origin = pageUrl ? new URL(pageUrl).origin : ""; } catch (e) { /* ignore */ }
  try { mediaOrigin = new URL(candidate.url).origin; } catch (e) { /* ignore */ }
  // 浏览器默认的 strict-origin-when-cross-origin 策略：跨域只发送来源（带结尾斜杠），
  // 同源才发送完整页面地址。这里按同样规则生成兜底 Referer，和正式版抓包显示保持一致。
  let referer = "";
  if (origin) {
    referer = (mediaOrigin && mediaOrigin !== origin) ? (origin + "/") : pageUrl;
  }
  return {
    name: filename,
    url: candidate.url,
    size: 0,
    ext: ext,
    type: ext === "m3u8" ? "application/vnd.apple.mpegurl" : (ext === "mpd" ? "application/dash+xml" : ""),
    tabId: G.tabId,
    isRegex: false,
    requestId: "page-media-" + Date.now().toString(36) + "-" + index,
    initiator: origin || pageUrl,
    requestHeaders: { referer: referer, origin: origin },
    getTime: Date.now(),
    title: pageTitle,
    webUrl: pageUrl,
    favIconUrl: "",
    _fromPageMedia: true
  };
}

function autoGetTabInfo() {
  return new Promise(function (resolve) {
    try {
      if (!G.tabId || G.tabId === -1 || !chrome.tabs || !chrome.tabs.get) {
        resolve({ url: G.tabUrl || "", title: G.tabTitle || "" });
        return;
      }
      chrome.tabs.get(G.tabId, function (tab) {
        if (chrome.runtime.lastError || !tab || !tab.url) {
          resolve({ url: G.tabUrl || "", title: G.tabTitle || "" });
        } else {
          resolve({ url: tab.url || "", title: tab.title || "" });
        }
      });
    } catch (e) {
      resolve({ url: G.tabUrl || "", title: G.tabTitle || "" });
    }
  });
}

function autoSyncVisibleBadge() {
  try {
    if (!G.tabId || G.tabId === -1) { return; }
    var number = document.querySelectorAll("#mediaList .panel").length;
    chrome.runtime.sendMessage({ Message: "syncBadge", number: number, tabId: G.tabId });
  } catch (e) { /* ignore */ }
}

async function autoMergePageMediaCandidates() {
  if (!G.autoVideoTitle || !G.tabId || autoPageMediaMerging) { return; }
  autoPageMediaMerging = true;
  try {
    const frameIds = await autoTitleWithTimeout(autoTitleGetFrameIds(G.tabId), 800, [0]);
    const lists = await Promise.all(frameIds.map(function (fid) {
      return autoTitleWithTimeout(autoTitleRequestFrame(G.tabId, fid, { Message: "autoPageMedia" }), 1000, []);
    }));
    let candidates = [];
    lists.forEach(function (list) {
      if (Array.isArray(list) && list.length) { candidates = candidates.concat(list); }
    });
    if (!candidates.length) { return; }
    const existingKeys = new Set();
    allData.get(true).forEach(function (item) {
      if (item && item.url) { existingKeys.add(autoTitleUrlKey(item.url)); }
    });
    const pageInfo = await autoGetTabInfo();
    let added = 0;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c || !c.url || /^blob:/i.test(c.url)) { continue; }
      const key = autoTitleUrlKey(c.url);
      if (!key || existingKeys.has(key)) { continue; }
      existingKeys.add(key);
      const item = autoBuildPageMediaData(c, added, pageInfo);
      const $html = AddMedia(item, true);
      if (added === 0) {
        $mediaList.append($current);
      }
      $current[G.reverse ? "prepend" : "append"]($html);
      added++;
    }
    if (added > 0) {
      currentCount = typeof window.vdhVisibleCount === "function" ? window.vdhVisibleCount() : currentCount + added;
      UItoggle();
      autoTitleResolveCurrentTab();
      autoSyncVisibleBadge();
    }
  } catch (e) {
    /* ignore */
  } finally {
    autoPageMediaMerging = false;
  }
}

// 获取当前标签的资源列表 存在requestId返回该资源
function getData(requestId = false) {
  if (requestId) {
    return allData.get(activeTab).get(requestId);
  }
  return allData.get(activeTab);
}
// 获取所有资源列表
function getAllData() {
  const data = [];
  data.push(...allData.get(true).values());
  data.push(...allData.get(false).values());
  return data;
}

// 更新底部按钮高度
function updateDownHeight() {
  $(".container").css("margin-bottom", ($down[0].offsetHeight + 2) + "px");
}

function base64ToHex(base64) {
  let binaryString;
  try {
    binaryString = atob(base64);
  } catch (error) {
    console.error("Invalid Base64 string:", error, base64);
    return false;
  }
  let hexString = '';
  for (let i = 0; i < binaryString.length; i++) {
    let hex = binaryString.charCodeAt(i).toString(16);
    if (hex.length === 1) {
      hex = '0' + hex;
    }
    hexString += hex;
  }
  return hexString;
}