/* ==========================================================================
   猫抓 popup 增强层（Video DownloadHelper 风格）
   - 封面缩略图：当前页面 og:image / twitter:image / poster，失败回退渐变占位
   - 卡片副标题：域名（清晰度、估算大小、加密标由 popup-utils 填充）
   - 单条删除、选中浮动条、底部高度联动
   删除本文件引用即可回退，不影响原有功能
   ========================================================================== */
(function () {
  "use strict";

  const coverCache = new Map();
  const thumbCache = new Map();
  const thumbPending = new Set();

  function msg(key, subs) {
    try {
      return i18n(key, subs) || "";
    } catch (error) {
      return "";
    }
  }

  function pageHost(data) {
    const raw = data.webUrl || data.initiator || data.url || "";
    try {
      const host = new URL(raw).hostname;
      return host ? host.replace(/^www\./i, "") : "";
    } catch (error) {
      return "";
    }
  }

  function isBiliPage(data) {
    try {
      const raw = (typeof G !== "undefined" && G.tabUrl) || (data && (data.webUrl || data.initiator)) || "";
      return /(^|\.)bilibili\.com$/i.test(new URL(raw).hostname);
    } catch (error) {
      return false;
    }
  }

  function isBiliSegment(data) {
    if (!data || String(data.ext || "").toLowerCase() !== "m4s") { return false; }
    try {
      const urlObj = new URL(data.url || "");
      const host = urlObj.hostname;
      if (/(^|\.)(bilivideo\.com|bilivideo\.cn|akamaized\.net|mountaintoys\.cn)$/i.test(host) ||
          /\/upgcxcode\//i.test(urlObj.pathname)) {
        return true;
      }
    } catch (error) { /* ignore */ }
    // B 站 CDN 域名会随线路变化（如 *.edge.mountaintoys.cn）；只要在 B 站页面上，m4s 分片都按 B 站分片处理
    return isBiliPage(data);
  }

  function isWeakCover(url) {
    return !url || /logo|favicon|xiaoyangshipinlogo|default\.(?:jpe?g|png|webp)/i.test(url);
  }

  function findCoverInPageDOM() {
    if (typeof pageDOM === "undefined" || !pageDOM) { return ""; }
    // CCTV 等站点把视频封面写在页面脚本的 commentimg2/3/1 变量里；
    // 其中 commentimg2 通常就是播放页刚打开时显示的大标题封面。
    const html = pageDOM.documentElement ? pageDOM.documentElement.innerHTML : "";
    const patterns = [
      /commentimg2\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i,
      /commentimg3\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i,
      /commentimg1\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i
    ];
    for (let i = 0; i < patterns.length; i++) {
      const match = patterns[i].exec(html);
      if (match && !isWeakCover(match[1])) { return match[1].replace(/^https?:/i, ""); }
    }
    const selectors = [
      'meta[property="og:image"]',
      'meta[property="og:image:url"]',
      'meta[name="og:image"]',
      'meta[name="twitter:image"]',
      'meta[property="twitter:image"]',
      'link[rel="image_src"]'
    ];
    for (let i = 0; i < selectors.length; i++) {
      const el = pageDOM.querySelector(selectors[i]);
      if (!el) { continue; }
      const value = el.getAttribute("content") || el.getAttribute("href");
      if (value && !isWeakCover(value)) { return value; }
    }
    const video = pageDOM.querySelector("video[poster]");
    if (video && video.getAttribute("poster") && !isWeakCover(video.getAttribute("poster"))) {
      return video.getAttribute("poster");
    }
    return "";
  }

  function resolveCover(data) {
    const base = data.webUrl || data.initiator || "";
    if (!base) { return ""; }
    if (coverCache.has(base)) { return coverCache.get(base); }
    if (typeof pageDOM === "undefined" || !pageDOM) { return ""; }
    let url = findCoverInPageDOM();
    if (url) {
      try { url = new URL(url, base).href; } catch (error) { url = ""; }
    }
    if (url) { coverCache.set(base, url); }
    return url || "";
  }

  function thumbKey(data) {
    return String(G.tabId) + "|" + (data.webUrl || data.initiator || "");
  }

  function applyThumbToItems(key, url) {
    try {
      getData().forEach(function (item) {
        if (item.tabId != G.tabId) { return; }
        if (thumbKey(item) !== key) { return; }
        if (!isM3U8(item) && !isMedia(item)) { return; }
        setCover(item, url);
      });
    } catch (error) { /* ignore */ }
  }

  function scriptingCapture(callback) {
    const api = chrome.scripting;
    if (!api || typeof api.executeScript !== "function") {
      callback(null);
      return;
    }
    try {
      api.executeScript({
        target: { tabId: G.tabId, allFrames: true },
        func: async function () {
          // 优先截取视频当前画面；页面封面只在没有可用视频帧时兜底。
          const pageCover = function () {
            try {
              const html = document.documentElement ? document.documentElement.innerHTML : "";
              const patterns = [
                /commentimg2\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i,
                /commentimg3\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i,
                /commentimg1\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i
              ];
              for (let i = 0; i < patterns.length; i++) {
                const match = patterns[i].exec(html);
                if (match && match[1] && !/logo|favicon|xiaoyangshipinlogo/i.test(match[1])) {
                  return match[1];
                }
              }
              const images = Array.prototype.slice.call(document.images).filter(function (img) {
                if (!img.naturalWidth || !img.naturalHeight) { return false; }
                if (img.naturalWidth < 300 || img.naturalHeight < 160) { return false; }
                if (/logo|favicon|xiaoyangshipinlogo/i.test(img.currentSrc || img.src || "")) { return false; }
                const rect = img.getBoundingClientRect();
                if (rect.width < 200 || rect.height < 110) { return false; }
                if (rect.bottom < 0 || rect.top > (window.innerHeight || 800)) { return false; }
                return true;
              }).sort(function (a, b) {
                return b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight;
              });
              return images.length ? (images[0].currentSrc || images[0].src || "") : "";
            } catch (error) {
              return "";
            }
          };
          const fallbackCover = function () {
            const cover = pageCover();
            return cover ? { dataUrl: cover, area: 1e9, isPageCover: true } : null;
          };
          const videos = Array.prototype.slice.call(document.querySelectorAll("video"));
          const ready = videos.filter(function (item) {
            return item.videoWidth > 0 && item.videoHeight > 0 && item.readyState >= 2;
          }).sort(function (a, b) {
            return b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight;
          });
          // 页面可能有广告/背景小视频，取面积最大的那个作为主播放器
          const video = ready[0];
          if (!video) {
            const anyVideo = videos[0];
            if (anyVideo) {
              const cover = pageCover();
              return { poster: anyVideo.poster || cover || "" };
            }
            return fallbackCover();
          }
          const draw = function () {
            const width = 320;
            const height = Math.max(1, Math.round(video.videoHeight * width / video.videoWidth));
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            canvas.getContext("2d").drawImage(video, 0, 0, width, height);
            return canvas.toDataURL("image/jpeg", 0.72);
          };
          try {
            // 直接截取视频当前画面，不再 seek 到 0 取初始帧
            return { dataUrl: draw(), area: video.videoWidth * video.videoHeight };
          } catch (error) {
            if (video.poster) { return { poster: video.poster }; }
            return fallbackCover();
          }
        }
      }, function (results) {
        if (chrome.runtime.lastError || !results) { callback(null); return; }
        let best = null;
        results.forEach(function (entry) {
          const value = entry && entry.result;
          if (!value) { return; }
          if (value.dataUrl && (!best || !best.dataUrl || value.area > (best.area || 0))) {
            best = value;
          } else if (!best && value.poster) {
            best = value;
          }
        });
        callback(best);
      });
    } catch (error) {
      callback(null);
    }
  }

  function requestThumb(key, data) {
    if (!key || thumbCache.has(key) || thumbPending.has(key)) { return; }
    if (typeof chrome.tabs.sendMessage !== "function") { return; }
    thumbPending.add(key);
    const done = function (resp) {
      thumbPending.delete(key);
      if (resp && resp.dataUrl) {
        thumbCache.set(key, resp.dataUrl);
        applyThumbToItems(key, resp.dataUrl);
        return;
      }
      if (resp && resp.poster) {
        thumbCache.set(key, resp.poster);
        applyThumbToItems(key, resp.poster);
        // 先显示 poster，等视频真正解码出画面后再覆盖一次
        if (!data._thumbRetry) {
          data._thumbRetry = true;
          setTimeout(function () {
            thumbCache.delete(key);
            requestThumb(key, data);
          }, 1500);
        }
        return;
      }
      // 视频还没解码出画面时，晚一点再试一次
      if (!data._thumbRetry) {
        data._thumbRetry = true;
        setTimeout(function () { requestThumb(key, data); }, 1200);
      }
    };
    // 优先用 scripting 注入所有 frame，兼容跨域 iframe 里的播放器
    scriptingCapture(function (resp) {
      if (resp) { done(resp); return; }
      try {
        chrome.tabs.sendMessage(G.tabId, { Message: "captureThumb", index: 0 }, { frameId: 0 }, function (message) {
          if (chrome.runtime.lastError) { done(null); return; }
          done(message);
        });
      } catch (error) {
        done(null);
      }
    });
  }

  function setCover(data, url) {
    const $cover = data.html.find(".cover");
    if (!$cover.length || !url) { return; }
    // 扩展页面里 //p2... 会被当成 chrome-extension://p2...，必须先补协议/转绝对地址
    try {
      if (/^\/\//.test(url)) { url = "https:" + url; }
      if (!/^(?:https?:|data:|blob:)/i.test(url)) {
        url = new URL(url, data.webUrl || location.href).href;
      }
    } catch (error) {
      return;
    }
    $cover.off("load error")
      .on("load", function () {
        if (this.naturalWidth && this.naturalWidth < 120) {
          $cover.addClass("hide");
          return;
        }
        $cover.removeClass("hide");
      })
      .on("error", function () {
        $cover.addClass("hide");
      })
      .attr("src", url);
  }

  function applyCover(data, currentTab) {
    if (!currentTab) { return; }
    if (isPicture(data)) {
      setCover(data, data.url);
      return;
    }
    // 链接解析结果自带封面（如抖音分享页封面）时直接使用
    const customCover = data.cover || data._cover;
    if (customCover) {
      setCover(data, customCover);
      return;
    }
    // 缩略图优先截取视频当前画面；页面封面只作占位/兜底。
    const coverUrl = resolveCover(data);
    const hasCover = coverUrl && !isWeakCover(coverUrl);
    if (isM3U8(data) || isMedia(data)) {
      const key = thumbKey(data);
      if (thumbCache.has(key)) {
        setCover(data, thumbCache.get(key));
        return;
      }
      if (hasCover) { setCover(data, coverUrl); }
      requestThumb(key, data);
      if (hasCover) { return; }
    }
    if (hasCover) {
      setCover(data, coverUrl);
      return;
    }
    // 页面 DOM 可能晚于列表加载，最多重试 3 次
    data._coverTry = (data._coverTry || 0) + 1;
    if (data._coverTry <= 3) {
      setTimeout(function () {
        const late = resolveCover(data);
        late && !isWeakCover(late) && setCover(data, late);
      }, 600 * data._coverTry);
    }
  }

  function removeItem(data, currentTab) {
    const map = allData.get(currentTab);
    map && map.delete(data.requestId);
    if (currentTab) {
      currentCount = visibleCount();
    } else {
      allCount = Math.max(0, allCount - 1);
    }
    data.html.remove();
    UItoggle();
  }

  /* ---------------- 同一视频的重复线路合并 ---------------- */
  // 当前页面实际展示的卡片数（不含被合并隐藏的线路）
  function visibleCount() {
    try {
      let count = 0;
      getData().forEach(function (item) {
        if (!item._mergedAway) { count++; }
      });
      return count;
    } catch (error) {
      return typeof currentCount === "number" ? currentCount : 0;
    }
  }
  window.vdhVisibleCount = visibleCount;

  // 让工具栏角标跟随页面里的数量，避免合并成 1 张卡后角标还显示 5
  let lastBadgeCount = null;
  let lastBadgeRaw = null;
  let badgeTimer = null;
  function syncBadge() {
    try {
      if (typeof activeTab !== "undefined" && !activeTab) { return; }
      if (typeof G === "undefined" || !G.tabId || G.tabId < 0) { return; }
      const count = Math.max(0, visibleCount());
      const raw = getData().size;
      if (count === lastBadgeCount && raw === lastBadgeRaw) { return; }
      lastBadgeCount = count;
      lastBadgeRaw = raw;
      const tabId = G.tabId;
      // 初始加载会连续合并多条线路，这里合并成一次发送，避免角标闪 5→4→3…
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(function () {
        chrome.runtime.sendMessage({
          Message: "syncBadge",
          tabId: tabId,
          number: count,
          raw: raw
        }, function () { void chrome.runtime.lastError; });
      }, 50);
    } catch (error) { /* ignore */ }
  }
  window.vdhSyncBadge = syncBadge;

  let mergeDirty = false;
  let mergeTimer = null;
  let merging = false;

  function mergeScore(data) {
    const info = data._m3u8Info || {};
    let urlScore = 0;
    try {
      const match = new URL(data.url).pathname.match(/\/(\d{3,4})\.m3u8$/i);
      if (match) { urlScore = parseInt(match[1], 10) || 0; }
    } catch (error) { /* ignore */ }
    return (info.master ? 100000000 : 0) +
      (info.height || 0) * 10000 +
      (info.bandwidth || 0) +
      urlScore;
  }

  // CCTV 等站点的 5 条线路共用同一个 32 位 content id，路径形如
  // /.../2cbd.../450.m3u8。拿到 id 就可以在时长解析完成前先合并，
  // 避免 popup 刚打开时先闪 5 张重复卡、2~3 秒后才变 1 张。
  function mergeContentId(data) {
    try {
      const match = new URL(data.url).pathname.match(/\/([a-f0-9]{24,64})(?:\/|$)/i);
      return match ? match[1].toLowerCase() : "";
    } catch (error) {
      return "";
    }
  }

  function decorateKeeper(keeper, all) {
    const $subRow = keeper.html.find(".subRow");
    let $chip = $subRow.find(".chip-lines");
    if (!$chip.length) {
      $chip = $('<span class="chip chip-lines hide"></span>').appendTo($subRow);
    }
    $chip.text("共 " + all.length + " 条线路")
      .attr("title", all.map(function (item, index) {
        return (index === 0 ? "当前 · " : "线路 " + (index + 1) + " · ") + item.url;
      }).join("\n"))
      .removeClass("hide");

    const $url = keeper.html.find(".url");
    $url.find(".variantList").remove();
    const $variants = $('<div class="variantList"></div>');
    $('<b>同源线路：</b>').appendTo($variants);
    all.forEach(function (item, index) {
      let label = "";
      try {
        const u = new URL(item.url);
        label = u.hostname + " · " + (u.pathname.split("/").pop() || "m3u8");
      } catch (error) {
        label = item.url.slice(0, 80);
      }
      $('<a target="_blank" rel="noreferrer"></a>')
        .attr("href", item.url)
        .attr("title", item.url)
        .text((index === 0 ? "当前 · " : "") + label)
        .appendTo($variants);
    });
    $url.append($variants);

    $chip.off("click").on("click", function (event) {
      event.stopPropagation();
      if (!keeper.urlPanelShow) {
        keeper.panelHeading.click();
      }
      return false;
    });
  }

  function mergeDuplicateVideos() {
    if (merging || (typeof activeTab !== "undefined" && !activeTab)) { return; }
    if (typeof G === "undefined" || G.mergeSameVideo === false) { return; }
    merging = true;
    try {
      const items = Array.from(getData().values());
      const hadMerged = items.some(function (item) { return item._mergedAway; });
      // 先恢复上一次的合并结果，按最新数据重新分组
      items.forEach(function (item) {
        if (isM3U8(item)) {
          item.html.find(".chip-lines").addClass("hide");
          item.html.find(".variantList").remove();
          item._mergedVariants = null;
        }
        if (!item._mergedAway) { return; }
        item._mergedAway = false;
        item.html.removeClass("hide");
        if (item._mergedWasChecked !== undefined) {
          item.checked = item._mergedWasChecked;
          item._mergedWasChecked = undefined;
        }
      });

      const groups = new Map();
      items.forEach(function (item) {
        if (!isM3U8(item) || item._mergedAway) { return; }
        const info = item._m3u8Info || {};
        const title = (item.title || "").trim();
        if (info.live) { return; }
        // 优先用 content id：同一视频的 5 条线路共用 32 位 content id。
        // 不再把 title 拼进 key，避免各线路标题略有差异时又分成多张卡。
        const contentId = mergeContentId(item);
        let key = "";
        if (contentId) {
          key = ["cid", contentId].join("|");
        } else if (title && title !== "NULL" && info.duration) {
          key = [title, "dur", Math.round(info.duration)].join("|");
        } else {
          return;
        }
        if (!groups.has(key)) { groups.set(key, []); }
        groups.get(key).push(item);
      });

      let hidden = 0;
      groups.forEach(function (list) {
        if (list.length < 2) { return; }
        list.sort(function (a, b) { return mergeScore(b) - mergeScore(a); });
        const keeper = list[0];
        const others = list.slice(1);
        keeper._mergedVariants = others;
        others.forEach(function (item) {
          item._mergedAway = true;
          item._mergedWasChecked = item.checked;
          item.checked = false;
          item.html.addClass("hide");
        });
        hidden += others.length;
        decorateKeeper(keeper, list);
      });

      if (hidden || hadMerged) {
        currentCount = visibleCount();
        $currentCount.text(currentCount ? `[${currentCount}]` : "");
        if (typeof updateSelBar === "function") { updateSelBar(); }
        syncBadge();
      }
    } catch (error) {
      console.warn("mergeDuplicateVideos:", error);
    } finally {
      merging = false;
    }
  }

  window.vdhScheduleMerge = function (delay) {
    mergeDirty = true;
    if (mergeTimer) { clearTimeout(mergeTimer); }
    mergeTimer = setTimeout(function () {
      mergeTimer = null;
      mergeDirty = false;
      mergeDuplicateVideos();
    }, typeof delay === "number" ? delay : 900);
  };

  const ACTION_LABELS = {
    play: "预览",
    parsing: "解析",
    aria2: "Aria2",
    invoke: "调用",
    send2local: "发送到本地",
    mqtt: "发送到 MQTT",
    copy: "复制",
    remove: "删除",
    download: "下载"
  };

  let actionMenuOpenedAt = 0;

  function refreshAllActionMenus() {
    $(".panel .actions").each(function () {
      const api = $(this).data("ccActionMenu");
      api && api.refresh();
    });
  }

  function positionActionMenu($menu, $actions) {
    const menuEl = $menu[0];
    const actionsEl = $actions[0];
    if (!menuEl || !actionsEl) { return; }
    const margin = 6;
    const gap = 4;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!vw || !vh) { return; }
    actionMenuViewportW = vw;
    actionMenuViewportH = vh;
    const rect = actionsEl.getBoundingClientRect();
    const width = Math.min(232, Math.max(150, vw - margin * 2));
    // 先按固定定位测量内容真实高度（不受 CSS max-height 240 限制）
    $menu.css({
      position: "fixed",
      left: "0px",
      top: "0px",
      right: "auto",
      bottom: "auto",
      width: width + "px",
      maxHeight: "none",
      overflowY: "visible"
    });
    const naturalHeight = menuEl.scrollHeight || menuEl.offsetHeight || 0;
    const maxHeight = Math.max(80, vh - margin * 2);
    const height = Math.min(naturalHeight, maxHeight);
    let top = rect.bottom + gap;
    if (top + height > vh - margin) {
      const above = rect.top - gap - height;
      if (above >= margin) {
        top = above;
      } else {
        // 上下都放不下时贴到视口内并允许菜单内部滚动
        top = Math.max(margin, Math.min(top, vh - margin - height));
      }
    }
    top = Math.max(margin, Math.min(top, Math.max(margin, vh - margin - height)));
    let left = rect.right - width;
    left = Math.max(margin, Math.min(left, Math.max(margin, vw - margin - width)));
    $menu.css({
      top: Math.round(top) + "px",
      left: Math.round(left) + "px",
      maxHeight: Math.round(height) + "px",
      overflowY: naturalHeight > height ? "auto" : "visible"
    });
  }

  function buildActionMenu(data) {
    const $actions = data.html.find(".actions").first();
    const $menu = $actions.children(".actionMenu");
    const $primary = $actions.children(".actionPrimary");
    const $toggle = $actions.children(".actionToggle");
    if (!$actions.length || !$menu.length || $actions.data("ccActionMenu")) { return; }

    const items = [];

    // 卡片上的“下载”大按钮已隐藏，动作收进菜单；排在菜单第一项。
    const $downloadBtn = $actions.children("#download");
    if ($downloadBtn.length) {
      const $icon = $('<img src="img/download.svg" class="icon download" alt="">');
      const label = ($downloadBtn.attr("title") || "").trim() || ACTION_LABELS.download;
      const $item = $('<div class="actionItem"></div>').attr("data-action", "download");
      $item.append($icon);
      $('<span class="actionLabel"></span>').text(label).appendTo($item);
      const $pin = $('<button type="button" class="actionPin" title="设为首选功能">★</button>');
      $item.append($pin);
      // 不直接给图标绑 click，避免和菜单委托各触发一次下载。
      const run = function () {
        $downloadBtn.trigger("click");
      };
      $menu.append($item);
      items.push({ key: "download", $item: $item, $icon: $icon, label: label, run: run });
    }

    $actions.children("img.icon").each(function () {
      const $icon = $(this);
      const key = $icon.attr("id") || $icon.attr("class").split(/\s+/)[1] || "action";
      // 预览改为点击缩略图触发，不再占菜单项
      if (key === "play") {
        $icon.addClass("hide");
        return;
      }
      const label = ($icon.attr("title") || "").trim() || ACTION_LABELS[key] || key;
      const $item = $('<div class="actionItem"></div>').attr("data-action", key);
      $item.append($icon);
      // 菜单项已有文字标签，去掉图标自带的 title，避免点击后弹出位置偏移的原生提示气泡
      $icon.removeAttr("title");
      $('<span class="actionLabel"></span>').text(label).appendTo($item);
      const $pin = $('<button type="button" class="actionPin" title="设为首选功能">★</button>');
      $item.append($pin);
      $item.toggleClass("hide", $icon.hasClass("hide"));
      const run = function () {
        if ($icon.hasClass("hide")) { return; }
        $icon.triggerHandler("click");
      };
      $menu.append($item);
      items.push({ key: key, $item: $item, $icon: $icon, label: label, run: run });
    });

    function closeMenu() {
      $menu.addClass("hide");
      $actions.removeClass("open");
    }

    function visibleActionItems() {
      return items.filter(function (item) { return !item.$icon.hasClass("hide"); });
    }

    // 默认首选“调用”；若设置中未启用“调用”则回退到“下载”。
    // 用户通过星标手动指定过首选功能时，优先尊重用户选择。
    function resolvePrimaryKey(visible) {
      let key = localStorage.getItem("ccPrimaryAction") || "";
      if (!key || key === "play") {
        key = visible.some(function (item) { return item.key === "invoke"; }) ? "invoke" : "download";
      }
      let current = visible.find(function (item) { return item.key === key; });
      if (!current) {
        current = visible.find(function (item) { return item.key === "download"; })
          || visible.find(function (item) { return item.key === "invoke"; })
          || visible[0];
      }
      return current ? current.key : "";
    }

    function refresh() {
      const visible = visibleActionItems();
      const key = resolvePrimaryKey(visible);
      const current = visible.find(function (item) { return item.key === key; });
      if (!current) {
        $primary.addClass("hide");
      } else {
        $primary.removeClass("hide")
          .removeAttr("title")
          .attr("aria-label", current.label)
          .html($('<img alt="">').attr("src", current.$icon.attr("src")));
      }
      items.forEach(function (item) {
        item.$item.toggleClass("hide", item.$icon.hasClass("hide"));
        item.$item.toggleClass("is-primary", item.key === key);
      });
      $toggle.toggleClass("hide", visible.length === 0);
    }

    // 不再用 mousedown preventDefault：Firefox 下会干扰按钮的正常焦点/点击时序。
    // 滚动/缩放不再直接关闭菜单（改为重新定位），首次点击也不会被误关。
    $toggle.on("click", function (event) {
      event.stopPropagation();
      const willOpen = $menu.hasClass("hide");
      $(".panel .actionMenu").addClass("hide");
      $(".panel .actions").removeClass("open");
      if (willOpen) {
        actionMenuOpenedAt = Date.now();
        $menu.removeClass("hide");
        $actions.addClass("open");
        positionActionMenu($menu, $actions);
      }
      return false;
    });

    // 记录当前首选 key，供主按钮点击时使用
    const originalRefresh = refresh;
    function refreshWithKey() {
      originalRefresh();
      const key = resolvePrimaryKey(visibleActionItems());
      $primary.attr("data-action", key);
    }

    $actions.data("ccActionMenu", { refresh: refreshWithKey });

    // 菜单在 .panel-heading 内部，而标题的 click 会在折叠时 return false，
    // 把 document 上的委托事件一起截断。这里在菜单/首选按钮自身处理并
    // stopPropagation，保证点菜单项、星标不会被卡片折叠逻辑吃掉。
    $menu.on("click", function (event) {
      event.stopPropagation();
    });
    $menu.on("click", ".actionPin", function (event) {
      event.preventDefault();
      event.stopPropagation();
      const key = $(this).closest(".actionItem").attr("data-action");
      if (!key) { return; }
      try { localStorage.setItem("ccPrimaryAction", key); } catch (error) { /* ignore */ }
      refreshAllActionMenus();
    });
    $menu.on("click", ".actionItem", function (event) {
      if ($(event.target).closest(".actionPin").length) { return; }
      event.preventDefault();
      event.stopPropagation();
      const key = $(this).attr("data-action");
      const item = items.find(function (entry) { return entry.key === key; });
      if (item) { item.run(); }
      closeAllActionMenus();
    });
    $primary.on("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      const key = $(this).attr("data-action") || resolvePrimaryKey(visibleActionItems());
      const item = items.find(function (entry) { return entry.key === key; });
      if (item) { item.run(); }
      closeAllActionMenus();
    });

    refreshWithKey();
  }

  window.vdhEnhance = function (data, currentTab) {
    try {
      // B 站 DASH 分片先隐藏，等 playurl 合成出单文件 MP4 后替换；
      // 否则会先闪 5 张永远不能单独播放的 .m4s 卡片。
      if (currentTab && isBiliPage(data) && isBiliSegment(data)) {
        data.html.addClass("biliSeg");
      }
      data.html.find(".host").text(pageHost(data));
      data.html.find(".thumb").attr("title", (typeof i18n !== "undefined" && i18n.preview) || "预览");
      buildActionMenu(data);
      applyCover(data, currentTab);
      data.html.find(".remove").on("click", function (event) {
        event.stopPropagation();
        removeItem(data, currentTab);
        return false;
      });
      // 同步合并：AddMedia 里 data 已经写入 allData，此时新卡片还没被调用方
      // append 到列表。重复线路会先带上 hide 再插入 DOM，因此不会先闪 5 张卡。
      if (isM3U8(data)) { mergeDuplicateVideos(); }
      setTimeout(updateSelBar, 0);
    } catch (error) {
      console.warn("vdhEnhance:", error);
    }
  };

  // 直链媒体展开预览后，把“大小”角标换成真实时长
  window.vdhSetDuration = function (data) {
    if (!data || isM3U8(data) || !data.duration) { return; }
    if (!data.sizeEl || !data.sizeEl.length) { return; }
    const time = secToTime(data.duration);
    data.sizeEl.removeClass("hide")
      .text(time)
      .attr("title", (i18n.duration || "时长") + " " + time + (data.size ? " · " + data.size : ""));
  };

  /* ---------------- 选中浮动条 ---------------- */
  const $selBar = $("#selBar");
  let lastLayoutKey = "";
  let lastInfoCount = -1;
  let selectionTouched = false;

  function checkedCount() {
    let count = 0;
    try {
      getData().forEach(function (item) {
        if (item.checked && item.html && item.html.is(":visible")) { count++; }
      });
    } catch (error) {
      /* G 尚未初始化 */
    }
    return count;
  }

  const RAIL_LABELS = {
    mergeDown: "合并",
    DownFile: "下载",
    AllCopy: "复制",
    AllSelect: "全选",
    invertSelection: "反选",
    openFilter: "筛选",
    Clear: "清空",
    search: "搜索",
    catch: "捕捉",
    more: "更多",
    enable: "暂停",
    Options: "设置",
    popup: "弹出",
    currentPage: "当前"
  };

  const RAIL_TITLES = {
    mergeDown: "在线合并",
    DownFile: "下载",
    AllCopy: "复制",
    AllSelect: "全选",
    invertSelection: "反选",
    openFilter: "筛选",
    Clear: "清空",
    search: "深度搜索",
    catch: "缓存捕捉",
    more: "更多功能",
    enable: "暂停",
    Options: "设置",
    popup: "弹出",
    currentPage: "当前页面"
  };

  // 底栏改成右侧边栏后，按钮宽度只有 38px 左右；显示两字短标签，完整名称放 title。
  function initRailSidebar() {
    const $down = $("#down");
    if (!$down.length || $down.data("railReady")) { return; }
    $down.data("railReady", true);

    $down.find("button").each(function () {
      const id = this.id;
      const full = RAIL_TITLES[id] || $(this).text().trim() || RAIL_LABELS[id] || id;
      const short = id === "enable" && $(this).text().trim()
        ? $(this).text().trim().slice(0, 2)
        : (RAIL_LABELS[id] || full.slice(0, 2));
      this.setAttribute("data-short", short);
      this.setAttribute("data-rail-title", full);
      this.setAttribute("title", full);
    });

    // “暂停/启用”会随抓取状态改文字，短标签也跟着变。
    const enable = document.getElementById("enable");
    if (enable && !enable.__railObserver) {
      const syncEnable = function () {
        const text = $(enable).text().trim();
        if (!text) { return; }
        enable.setAttribute("data-short", text.slice(0, 2));
        enable.setAttribute("data-rail-title", text);
        enable.setAttribute("title", text);
      };
      new MutationObserver(syncEnable).observe(enable, {
        childList: true,
        characterData: true,
        subtree: true
      });
      enable.__railObserver = true;
      syncEnable();
    }
  }

  function layoutBottom() {
    const $down = $("#down");
    if (!$down.length) { return; }
    const downHeight = $down.outerHeight() || 0;
    const selHeight = $selBar.is(":visible") ? ($selBar.outerHeight() || 0) : 0;
    const key = downHeight + "/" + selHeight;
    if (key === lastLayoutKey) { return; }
    lastLayoutKey = key;
    $selBar.css({
      bottom: (downHeight + 6) + "px",
      left: "50%",
      right: "auto",
      transform: "translateX(-50%)",
      maxWidth: "calc(100% - 20px)"
    });
    $("#downSpacer").css("height", (downHeight + 4) + "px").show();
    $(".container").css("margin-bottom", "0px");
    $("body").css("padding-bottom", "0px");
    $(".more:visible").css({
      bottom: (downHeight + (selHeight ? (selHeight + 6) : 0)) + "px",
      left: "0",
      right: "0",
      width: "auto"
    });
  }

  function updateSelBar() {
    const count = checkedCount();
    const listId = $(".TabShow").attr("id");
    const onList = listId === "mediaList" || listId === "allMediaList";
    const barVisible = $("#down").is(":visible");
    if (!count || !onList || !barVisible || !selectionTouched) {
      if (!$selBar.hasClass("hide")) {
        $selBar.addClass("hide");
      }
      layoutBottom();
      return;
    }
    if ($selBar.hasClass("hide")) {
      $selBar.removeClass("hide");
    }
    $("#selCount").text(msg("selectedCount", [String(count)]) || ("已选 " + count + " 项"));
    $("#selMerge").prop("disabled", $("#mergeDown").prop("disabled"));
    layoutBottom();
  }

  function bindSelectionBar() {
    $("#selMerge").on("click", function () {
      $("#mergeDown").trigger("click");
    });
    $("#selDown").on("click", function () {
      $("#DownFile").trigger("click");
    });
    $("#selCopy").on("click", function () {
      $("#AllCopy").trigger("click");
    });
    $("#selInvert").on("click", function () {
      $("#invertSelection").trigger("click");
      setTimeout(updateSelBar, 0);
    });
    $("#selClear").on("click", function () {
      try {
        getData().forEach(function (item) { item.checked = false; });
      } catch (error) { /* ignore */ }
      updateSelBar();
    });

    $(document).on("click change", ".DownCheck", function () {
      selectionTouched = true;
      setTimeout(updateSelBar, 0);
    });
    $(document).on("click", "#AllSelect, #invertSelection, #selClear", function () {
      selectionTouched = true;
      setTimeout(updateSelBar, 0);
    });
    $(document).on("click", "#openFilter, #more", function () {
      setTimeout(layoutBottom, 0);
    });
    // 关闭菜单统一由全局 capture mousedown 处理，避免依赖 click 冒泡路径。
    $(window).on("resize", function () {
      lastLayoutKey = "";
      layoutBottom();
    });
  }

  // 包一层：原有 UItoggle / updateDownHeight 调用后同步浮动条
  function wrapGlobals() {
    if (typeof UItoggle === "function" && !UItoggle.__vdhWrapped) {
      const original = UItoggle;
      UItoggle = function () {
        const result = original.apply(null, arguments);
        updateSelBar();
        return result;
      };
      UItoggle.__vdhWrapped = true;
    }
    if (typeof updateDownHeight === "function" && !updateDownHeight.__vdhWrapped) {
      const original = updateDownHeight;
      updateDownHeight = function () {
        const result = original.apply(null, arguments);
        lastLayoutKey = "";
        layoutBottom();
        return result;
      };
      updateDownHeight.__vdhWrapped = true;
    }
  }

  // B 站：把同一页面的 .m4s 分片合并成 VDH 那样的一张“单文件视频”卡片。
  // VDH 的 bilibili.js 是调用 playurl 接口后自己组 playlist；这里用 fnval=1
  // 取一条带音轨的 MP4，避免普通 <video> 无法播放裸 m4s 分片。
  window.vdhIsBiliSegment = isBiliSegment;
  window.vdhBiliAggregate = function () {
    if (window._biliSingleAdded || window._biliAggregating) { return; }
    if (!isBiliPage()) { return; }
    const map = allData.get(true);
    const segments = Array.from(map.values()).filter(isBiliSegment);
    if (!segments.length) { return; }
    // 先把分片数量清零，避免 API 返回前标签上短暂显示 [5]
    currentCount = 0;
    $currentCount.text("");
    window._biliAggregating = true;
    chrome.tabs.sendMessage(G.tabId, { Message: "biliSingle" }, { frameId: 0 }, function (resp) {
      window._biliAggregating = false;
      if (chrome.runtime.lastError || !resp || !resp.ok || !resp.data) {
        segments.forEach(function (item) { item.html.removeClass("biliSeg"); });
        currentCount = map.size;
        UItoggle();
        console.warn("B站单文件解析失败:", chrome.runtime.lastError || (resp && resp.error));
        return;
      }
      // 移除所有裸分片（包括解析期间新到的），换成一条 MP4
      Array.from(map.values()).filter(isBiliSegment).forEach(function (item) {
        item.html.remove();
        map.delete(item.requestId);
      });
      currentCount = map.size;
      const media = resp.data;
      media.tabId = G.tabId;
      media.requestId = "bili-single-" + Date.now();
      media.webUrl = media.webUrl || G.tabUrl || "";
      media.favIconUrl = media.favIconUrl || "";
      media.isBiliSingle = true;
      window._biliSingleAdded = true;
      const html = AddMedia(media, true);
      currentCount++;
      $current.append(html);
      UItoggle();
    });
  };

  function closeAllActionMenus() {
    $(".panel .actionMenu").addClass("hide");
    $(".panel .actions").removeClass("open");
  }

  // 根据当前打开菜单的锚点重新定位；锚点滚出视口时才关闭。
  function positionOpenActionMenus() {
    $(".panel .actions.open").each(function () {
      const $actions = $(this);
      const $menu = $actions.children(".actionMenu").not(".hide");
      if (!$menu.length) {
        $actions.removeClass("open");
        return;
      }
      const rect = this.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if (vh && (rect.bottom < 0 || rect.top > vh)) {
        $menu.addClass("hide");
        $actions.removeClass("open");
        return;
      }
      positionActionMenu($menu, $actions);
    });
  }

  let actionMenuPositionRaf = 0;
  function schedulePositionActionMenus() {
    if (actionMenuPositionRaf) { return; }
    actionMenuPositionRaf = requestAnimationFrame(function () {
      actionMenuPositionRaf = 0;
      positionOpenActionMenus();
    });
  }

  // 只监听用户实际按下外部区域来关闭，不再依赖冒泡路径（Firefox 下卡片标题会拦截冒泡）。
  document.addEventListener("mousedown", function (event) {
    const target = event.target;
    if (target && target.closest && target.closest(".actions")) { return; }
    closeAllActionMenus();
  }, true);

  // Firefox 的扩展弹窗在菜单打开时会反复派发尺寸相同的 resize 事件；
  // 若每次都重排菜单会反过来触发下一轮 resize，形成刷新循环。
  // 这里只在视口宽高真正变化时重新定位，相同尺寸的 resize 直接忽略。
  let actionMenuViewportW = 0;
  let actionMenuViewportH = 0;
  window.addEventListener("resize", function () {
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (vw === actionMenuViewportW && vh === actionMenuViewportH) { return; }
    actionMenuViewportW = vw;
    actionMenuViewportH = vh;
    schedulePositionActionMenus();
  });
  document.addEventListener("scroll", function (event) {
    const target = event.target;
    if (target && target.closest && target.closest(".actionMenu")) { return; }
    schedulePositionActionMenus();
  }, true);

  // 事件委托：菜单项/星标/首选按钮都走同一条路径。
  // 之前把 handler 绑在会被移动的 <img> 上，点击图标只会关闭菜单、不执行动作。
  $(document).on("click.ccActionMenu", ".actionMenu .actionPin", function (event) {
    event.preventDefault();
    event.stopPropagation();
    const key = $(this).closest(".actionItem").attr("data-action");
    if (!key) { return; }
    try { localStorage.setItem("ccPrimaryAction", key); } catch (error) { /* ignore */ }
    refreshAllActionMenus();
  });

  $(document).on("click.ccActionMenu", ".actionMenu .actionItem", function (event) {
    if ($(event.target).closest(".actionPin").length) { return; }
    event.preventDefault();
    event.stopPropagation();
    const $icon = $(this).find("img.icon").first();
    if (!$icon.length || $icon.hasClass("hide")) { return; }
    $icon.triggerHandler("click");
    closeAllActionMenus();
  });

  $(document).on("click.ccActionMenu", ".actions .actionPrimary", function (event) {
    event.preventDefault();
    event.stopPropagation();
    const $actions = $(this).closest(".actions");
    let key = $(this).attr("data-action") || "";
    if (!key) {
      key = $actions.find(".actionItem[data-action='invoke']:not(.hide)").length ? "invoke"
        : ($actions.find(".actionItem[data-action='download']:not(.hide)").length ? "download" : "");
    }
    const $item = $actions.find(".actionItem").filter(function () {
      return $(this).attr("data-action") === key && !$(this).hasClass("hide");
    }).first();
    const $icon = $item.find("img.icon").first();
    if ($icon.length && !$icon.hasClass("hide")) { $icon.triggerHandler("click"); }
    closeAllActionMenus();
  });

  $(function () {
    bindSelectionBar();
    wrapGlobals();
    setTimeout(function () {
      lastLayoutKey = "";
      layoutBottom();
    }, 100);
    setTimeout(updateSelBar, 300);
    setInterval(function () {
      wrapGlobals();
      updateSelBar();
      try {
        const infoCount = Array.from(getData().values()).filter(function (item) {
          return isM3U8(item) && item._m3u8Info;
        }).length;
        if (infoCount !== lastInfoCount) {
          lastInfoCount = infoCount;
          if (infoCount > 1) { mergeDuplicateVideos(); }
        }
      } catch (error) { /* ignore */ }
    }, 700);
  });
})();
