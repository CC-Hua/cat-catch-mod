(function () {
    var _videoObj = [];
    var _videoSrc = [];
    var _key = new Set();
    var m3u8Text = new Map();
    // 收集页面与同源 iframe 中的 video，优先返回已经解码出画面的
    function collectVideos() {
        var list = [];
        function pushFrom(doc) {
            if (!doc) { return; }
            doc.querySelectorAll("video").forEach(function (video) {
                list.push(video);
            });
        }
        try { pushFrom(document); } catch (error) { /* ignore */ }
        document.querySelectorAll("iframe").forEach(function (frame) {
            try { pushFrom(frame.contentDocument); } catch (error) { /* cross-origin */ }
        });
        return list;
    }
    // B 站把一条视频拆成很多 .m4s 分片，直接抓网络会得到 5~10 张无法单独播放的卡片。
    // VDH 的做法是调用 playurl 接口，把视频+音频合成一个条目；这里用 fnval=1
    // 取一个带音轨的单文件 MP4，优先保证 popup 里“一个视频一张卡、能直接播放”。
    async function biliFetchJson(url) {
        const response = await fetch(url, {
            credentials: "include",
            headers: { "Referer": location.href }
        });
        if (!response.ok) { throw new Error("HTTP " + response.status); }
        return response.json();
    }

    async function biliSingle() {
        const href = location.href;
        const pageTitle = (document.title || "").replace(/\s*-\s*哔哩哔哩.*$/i, "").trim();
        const ogImage = document.querySelector('meta[property="og:image"]');
        const icon = document.querySelector('link[rel~="icon"]');
        const cover = ogImage ? ogImage.content : "";
        const favIconUrl = icon ? icon.href : "";
        let apiUrl = "";
        let title = pageTitle;
        let duration = 0;
        let size = 0;
        let apiCover = "";

        const bangumi = href.match(/\/bangumi\/play\/ep(\d+)/i);
        const video = href.match(/\/video\/(BV[0-9A-Za-z]+)/);
        if (bangumi) {
            apiUrl = "https://api.bilibili.com/pgc/player/web/playurl?ep_id=" + bangumi[1] + "&qn=64&fnval=1";
        } else if (video) {
            const view = await biliFetchJson("https://api.bilibili.com/x/web-interface/view?bvid=" + video[1]);
            const info = view && view.data;
            if (!info || !info.cid) { throw new Error("B站视频信息为空"); }
            title = info.title || title;
            duration = Number(info.duration) || 0;
            apiCover = info.pic || "";
            let cid = info.cid;
            const pages = Array.isArray(info.pages) ? info.pages : [];
            if (pages.length > 1) {
                const pageNo = Math.max(1, parseInt(new URL(href).searchParams.get("p") || "1", 10) || 1);
                const currentPage = pages.find(function (item) { return Number(item.page) === pageNo; }) || pages[pageNo - 1];
                if (currentPage && currentPage.cid) {
                    cid = currentPage.cid;
                    if (currentPage.part) {
                        title = (info.title || title) + " - P" + (currentPage.page || pageNo) + " " + currentPage.part;
                    }
                }
            }
            apiUrl = "https://api.bilibili.com/x/player/playurl?bvid=" + video[1] + "&cid=" + cid + "&qn=64&fnval=1";
        } else {
            throw new Error("不是 B 站视频页");
        }

        const json = await biliFetchJson(apiUrl);
        if (!json || json.code !== 0) { throw new Error((json && json.message) || "B站接口返回错误"); }
        const data = json.result || json.data || {};
        const durl = data.durl && data.durl[0];
        if (!durl || !durl.url) { throw new Error("B站没有返回单文件地址"); }
        duration = duration || Number(data.timelength || durl.length || 0) / 1000;
        size = Number(durl.size) || 0;
        return {
            ok: true,
            data: {
                url: durl.url,
                backup_url: durl.backup_url || [],
                title: title || pageTitle,
                name: (title || pageTitle) + ".mp4",
                ext: "mp4",
                type: "video/mp4",
                size: size,
                duration: duration,
                webUrl: href,
                favIconUrl: favIconUrl,
                cover: cover || (typeof apiCover !== "undefined" ? apiCover : ""),
                requestHeaders: { referer: href, origin: location.origin }
            }
        };
    }

    /* ---------- 视频标题自动识别（猫抓测试版） ---------- */
    // 目标：调用/保存时尽量给每条资源找到它自己对应的标题，找不到就由弹窗回退到原规则
    var AUTO_TITLE_MEDIA_HINT = /\.(?:m3u8|mpd|mp4|m4v|webm|mov|mkv|flv|mp3|m4a|aac|wav|ogg|flac)(?:[?#&"'|\\\s]|$)/i;
    var AUTO_TITLE_MEDIA_PATH = /\.(?:m3u8|mpd|mp4|m4v|webm|mov|mkv|flv|mp3|m4a|aac|wav|ogg|flac)(?:[?#]|$)/i;

    function autoTitleCleanText(txt) {
        return String(txt == null ? "" : txt).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    }

    function autoTitleUnescapeAttr(txt) {
        return String(txt == null ? "" : txt)
            .replace(/\\\//g, "/")
            .replace(/\\u0026/gi, "&")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'");
    }

    function autoTitleUnique(list) {
        var seen = new Set();
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var v = list[i];
            if (!v || seen.has(v)) { continue; }
            seen.add(v);
            out.push(v);
        }
        return out;
    }

    function autoTitleIsJunk(txt) {
        var t = autoTitleCleanText(txt);
        if (!t || t.length < 2 || t.length > 160) { return true; }
        if (/^(视频|video|audio|播放|play|pause|close|fullscreen|全屏)\s*[0-9一二三四五六七八九十]*\s*[：:、.．\-—]?$/i.test(t)) { return true; }
        if (/^(广告|ad|loading|加载中|播放器|player)$/i.test(t)) { return true; }
        // 模板的结构性小标题，不是视频标题
        if (/^(正文内容?|正文|内容|视频内容|影片内容|文章内容|资源内容|相关内容|视频播放|在线播放|播放器|正文导航|评论|评论列表|相关推荐|相关阅读|猜你喜欢|热门推荐|推荐阅读)$/i.test(t)) { return true; }
        return false;
    }

    function autoTitleIsTitleLike(el) {
        if (!el || el.nodeType !== 1) { return false; }
        var tag = el.tagName.toLowerCase();
        if (/^(h[1-6]|blockquote|figcaption|strong|b|em|dt|legend)$/.test(tag)) { return true; }
        var cls = (el.getAttribute("class") || "") + " " + (el.getAttribute("id") || "");
        return /(^|[\s_-])(title|name|caption|subject|heading)([\s_-]|$)/i.test(cls);
    }

    // 排除站点公告/地址栏/广告/面包屑等“标题类”元素，避免把它们的文字当成视频标题
    var AUTO_TITLE_JUNK_TITLE_RE = /(^|[\s_-])(address|banner|notice|advert|advertisement|ads?|recommend|related|breadcrumb|comment|comments|copyright|sidebar|menu|navbar|share|tags?|qrcode|logo)([\s_-]|$)/i;
    function autoTitleIsJunkTitleNode(el) {
        if (!el || el.nodeType !== 1) { return true; }
        var own = (el.getAttribute("class") || "") + " " + (el.getAttribute("id") || "");
        if (AUTO_TITLE_JUNK_TITLE_RE.test(own)) { return true; }
        // 只向上检查最近几层，且遇到 body/html 立即停止：
        // 站点 body 常带 no-banner 之类的类名，不能因此把整页所有元素都判成公告节点。
        var p = el;
        for (var i = 0; i < 5 && p && p.nodeType === 1; i++) {
            var tag = p.tagName.toLowerCase();
            if (tag === "body" || tag === "html") { break; }
            if (tag === "nav" || tag === "footer" || tag === "aside") { return true; }
            var cls = (p.getAttribute("class") || "") + " " + (p.getAttribute("id") || "");
            if (AUTO_TITLE_JUNK_TITLE_RE.test(cls)) { return true; }
            p = p.parentElement;
        }
        return false;
    }

    function autoTitleIsVisible(el) {
        if (!el || el.nodeType !== 1) { return false; }
        try {
            if (el.hidden) { return false; }
            if (el.getClientRects && el.getClientRects().length === 0) { return false; }
            var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
            if (cs && (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)) { return false; }
            return true;
        } catch (e) {
            return true;
        }
    }

    function autoTitlePickText(el, allowHidden) {
        if (!el) { return ""; }
        if (!allowHidden && !autoTitleIsVisible(el)) { return ""; }
        var t = autoTitleCleanText(el.innerText || el.textContent || "");
        return autoTitleIsJunk(t) ? "" : t;
    }

    function autoTitleCountMedia(container) {
        if (!container || !container.querySelectorAll) { return 0; }
        var players = container.querySelectorAll(".dplayer, [data-config]");
        if (players.length) { return players.length; }
        return container.querySelectorAll("video, audio").length;
    }

    function autoTitlePageMediaCount(doc) {
        if (!doc || !doc.querySelectorAll) { return 0; }
        var players = doc.querySelectorAll(".dplayer, [data-config]");
        if (players.length) { return players.length; }
        return doc.querySelectorAll("video, audio").length;
    }

    // 判断网页标题是否可作为单视频页面的标题，过滤纯域名/全角重复域名等异常标题
    function autoTitleIsUsablePageTitle(txt) {
        var t = autoTitleCleanText(txt);
        if (!t || t.length < 2 || t.length > 220 || t === "NULL") { return false; }
        if (/^[\uFF10-\uFF5A\uFF41-\uFF5A\s.．。·_\-]+$/.test(t)) { return false; }
        if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(t)) { return false; }
        return true;
    }

    function autoTitleExtractUrls(text) {
        var s = autoTitleUnescapeAttr(text);
        var out = [];
        var re = /(?:https?:)?\/\/[^\s"'<>]+?\.(?:m3u8|mpd|mp4|m4v|webm|mov|mkv|flv|mp3|m4a|aac|wav|ogg|flac)(?:\?[^\s"'<>]*)?/gi;
        var m;
        while ((m = re.exec(s)) && out.length < 20) {
            var u = m[0].replace(/[),;\]}]+$/, "");
            if (u.indexOf("//") === 0) { u = location.protocol + u; }
            out.push(u);
        }
        var re2 = /(?:^|["'\s(=,])(\/[^\s"'<>]+?\.(?:m3u8|mpd|mp4|m4v|webm|mov|mkv|flv|mp3|m4a)(?:\?[^\s"'<>]*)?)/gi;
        while ((m = re2.exec(s)) && out.length < 40) {
            var u2 = m[1].replace(/[),;\]}]+$/, "");
            try { out.push(new URL(u2, location.href).href); } catch (e) { /* ignore */ }
        }
        return autoTitleUnique(out);
    }

    // 查找播放器就近的标题：优先前面的标题类元素，再看外层卡片容器
    function autoNearbyTitle(el) {
        if (!el) { return ""; }
        var doc = el.ownerDocument || document;
        var pageTitle = autoTitleCleanText(doc.title);

        // 0) 元素自身属性（明确标题属性）
        var own = autoTitleCleanText(el.getAttribute("data-title") || "");
        if (!autoTitleIsJunk(own)) { return own; }

        // 1) 往前找兄弟节点：跳过空节点、隐藏节点和“视频一：”这类标签
        var node = el;
        var checked = 0;
        var guard = 0;
        while ((node = node.previousElementSibling) && checked < 5 && guard < 8) {
            guard++;
            if (!autoTitleIsVisible(node)) { continue; }
            var text = autoTitleCleanText(node.innerText || node.textContent || "");
            if (!text) { continue; }
            if (autoTitleIsJunkTitleNode(node)) { checked++; continue; }
            if (autoTitleIsTitleLike(node)) {
                var t = autoTitlePickText(node);
                if (t) { return t; }
            }
            if (node.querySelector) {
                var inner = node.querySelector("h1,h2,h3,h4,h5,h6,blockquote,strong,b,em,figcaption,[class*='title'],[class*='name']");
                if (inner && !autoTitleIsJunkTitleNode(inner)) {
                    var it = autoTitlePickText(inner);
                    if (it && it !== pageTitle) { return it; }
                }
            }
            if (!autoTitleIsJunk(text) && text.length <= 80 && !/[：:。！？.!?]$/.test(text)) {
                return text;
            }
            checked++;
        }

        // 2.5) 单视频页面：优先采用文章主标题（如 h1.post-title / article h1），
        // 避免正文里的“正文内容”“热门大赛”等章节小标题被误当成视频标题。
        var pageMediaN = autoTitlePageMediaCount(doc);
        if (pageMediaN <= 1) {
            var mainH1s = doc.querySelectorAll("article h1, main h1, h1.post-title, h1.entry-title, h1.article-title, h1[class*='post-title'], h1[class*='entry-title']");
            for (var hi = 0; hi < mainH1s.length; hi++) {
                var h1 = mainH1s[hi];
                if (h1.contains(el)) { continue; }
                if (h1.closest && h1.closest("header, nav, footer, aside")) { continue; }
                if (!autoTitleIsVisible(h1) || autoTitleIsJunkTitleNode(h1)) { continue; }
                var h1t = autoTitlePickText(h1);
                if (h1t && h1t !== pageTitle && h1t.length <= 160) { return h1t; }
            }
        }

        // 3) 上探祖先容器：容器内只允许有一个播放器/视频，避免抓错别人的标题
        var cur = el;
        for (var level = 0; level < 16 && cur; level++) {
            var parent = cur.parentElement;
            if (!parent || /^(body|html)$/i.test(parent.tagName)) { break; }
            var mediaCount = autoTitleCountMedia(parent);
            if (mediaCount <= 1) {
                var heads = parent.querySelectorAll("h1,h2,h3,h4,h5,h6,blockquote,strong,b,em,figcaption,[class*='title'],[class*='name']");
                for (var i = 0; i < heads.length; i++) {
                    if (heads[i].contains(el)) { continue; }
                    if (heads[i].closest && heads[i].closest(".dplayer, [data-config]")) { continue; }
                    if (autoTitleIsJunkTitleNode(heads[i])) { continue; }
                    var ht = autoTitlePickText(heads[i]);
                    if (!ht || ht === pageTitle || ht.length > 160) { continue; }
                    return ht;
                }
                function pickTitleSibling(sib) {
                    if (!sib || !autoTitleIsVisible(sib)) { return ""; }
                    if (autoTitleIsJunkTitleNode(sib)) { return ""; }
                    if (autoTitleIsTitleLike(sib)) {
                        var st = autoTitlePickText(sib);
                        if (st) { return st; }
                    }
                    if (sib.querySelector) {
                        var sh = sib.querySelector("h1,h2,h3,h4,h5,h6,blockquote,strong,b,em,figcaption,[class*='title'],[class*='name']");
                        if (sh && !(sh.closest && sh.closest(".dplayer, [data-config]")) && !autoTitleIsJunkTitleNode(sh)) {
                            var sht = autoTitlePickText(sh);
                            if (sht) { return sht; }
                        }
                    }
                    // 纯文本兄弟块：不含链接（排除面包屑/导航），长度较短才当作标题
                    if (!sib.querySelector || sib.querySelectorAll("a").length === 0) {
                        var plain = autoTitlePickText(sib);
                        if (plain && plain.length <= 80 && !/[：:。！？.!?]$/.test(plain)) { return plain; }
                    }
                    return "";
                }
                var prev = parent.previousElementSibling;
                var lim = 0;
                while (prev && lim < 3) {
                    lim++;
                    var pt = pickTitleSibling(prev);
                    if (pt && pt !== pageTitle) { return pt; }
                    prev = prev.previousElementSibling;
                }
                var next = parent.nextElementSibling;
                var nlim = 0;
                while (next && nlim < 2) {
                    nlim++;
                    var nt = pickTitleSibling(next);
                    if (nt && nt !== pageTitle && nt.length <= 160) { return nt; }
                    next = next.nextElementSibling;
                }
            }
            cur = parent;
        }

        // 3) 兜底属性
        var fallbackAttrs = ["data-video_title", "data-videoTitle", "data-name", "aria-label", "title"];
        for (var a = 0; a < fallbackAttrs.length; a++) {
            var v = autoTitleCleanText(el.getAttribute(fallbackAttrs[a]) || "");
            if (a === 0 || a === 1) {
                // 部分站点会在 data-video_title 末尾自动追加 001/002 这类视频序号
                v = v.replace(/([^\d])0\d{2}$/, "$1");
            }
            if (!autoTitleIsJunk(v)) { return v; }
        }
        return "";
    }

    function autoDecodeBase64Utf8(b64) {
        try {
            var bin = atob(b64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
            return new TextDecoder("utf-8").decode(bytes);
        } catch (e) {
            try { return decodeURIComponent(escape(atob(b64))); } catch (e2) { return ""; }
        }
    }

    // 部分站点把媒体地址拆成 base64 变量（如 var video = decodeString('...') + m3u8_host），
    // 页面 DOM 属性里没有完整地址，这里从内联脚本还原出当前线路的真实地址。
    function autoCollectScriptMediaUrls() {
        var out = [];
        var scripts = document.querySelectorAll("script:not([src])");
        for (var s = 0; s < scripts.length; s++) {
            var text = scripts[s].textContent || "";
            if (!text || text.length > 400000 || text.indexOf("decodeString") < 0) { continue; }
            var re = /(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*decodeString\(\s*["']([A-Za-z0-9+/=]+)["']\s*\)/g;
            var hosts = [];
            var paths = [];
            var m;
            while ((m = re.exec(text))) {
                var name = m[1];
                var value = autoTitleCleanText(autoDecodeBase64Utf8(m[2]));
                if (!value || value.length > 2000) { continue; }
                if (/^https?:\/\//i.test(value)) {
                    if (/host|domain|cdn/i.test(name)) {
                        hosts.push({ name: name, value: value.replace(/\/+$/, "") });
                    } else if (AUTO_TITLE_MEDIA_PATH.test(value)) {
                        paths.push(value);
                    } else {
                        hosts.push({ name: name, value: value.replace(/\/+$/, "") });
                    }
                } else if (AUTO_TITLE_MEDIA_PATH.test(value)) {
                    paths.push(value);
                }
            }
            if (!hosts.length || !paths.length) { continue; }
            var road = 1;
            try { road = parseInt(new URL(location.href).searchParams.get("road") || "1", 10) || 1; } catch (e) { /* ignore */ }
            var baseHost = hosts.find(function (h) { return !/\d$/.test(h.name); }) || hosts[0];
            var chosenHost = baseHost;
            if (road > 1) {
                chosenHost = hosts.find(function (h) { return h.name === baseHost.name + (road - 1); }) ||
                    hosts.find(function (h) { return new RegExp((road - 1) + "$").test(h.name); }) || baseHost;
            }
            paths.forEach(function (p) {
                var full = /^https?:\/\//i.test(p) ? p : chosenHost.value + "/" + p.replace(/^\/+/, "");
                try { full = new URL(full).href; } catch (e) { /* ignore */ }
                if (AUTO_TITLE_MEDIA_PATH.test(full)) { out.push(full); }
            });
        }
        return autoTitleUnique(out);
    }

    function autoGlobalPlayerTitle() {
        var player = document.querySelector(".dplayer, video, audio");
        if (player) {
            var host = player.closest ? (player.closest(".dplayer, [data-config]") || player) : player;
            var t = autoNearbyTitle(host);
            if (t) { return t; }
        }
        var selectors = [".play-title", "[class*='player-title']", "[class*='video-title']", "[class*='play-title']", "h1"];
        for (var i = 0; i < selectors.length; i++) {
            var els = document.querySelectorAll(selectors[i]);
            for (var j = 0; j < els.length; j++) {
                var txt = autoTitlePickText(els[j]);
                if (txt) { return txt; }
            }
        }
        var og = document.querySelector('meta[property="og:title"],meta[name="twitter:title"]');
        if (og) {
            var v = autoTitleCleanText(og.getAttribute("content") || "");
            if (!autoTitleIsJunk(v)) { return v; }
        }
        return "";
    }

    // 收集当前页面里可直接获取的媒体地址（用于还没触发网络请求时的兜底展示）
    function autoCollectPageMediaCandidates() {
        var out = [];
        var seen = new Set();
        function add(url, title) {
            if (!url || /^blob:/i.test(url)) { return; }
            if (!/^https?:\/\//i.test(url)) { return; }
            if (!AUTO_TITLE_MEDIA_PATH.test(url)) { return; }
            var key = url;
            var ext = "";
            try {
                var u = new URL(url);
                key = u.origin + u.pathname.replace(/\/{2,}/g, "/");
                var mm = u.pathname.toLowerCase().match(/\.([a-z0-9]+)$/);
                if (mm) { ext = mm[1]; }
            } catch (e) { /* ignore */ }
            if (seen.has(key)) { return; }
            seen.add(key);
            out.push({ url: url, title: autoTitleCleanText(title || ""), ext: ext });
        }

        // 1) video/audio/source 元素
        try {
            document.querySelectorAll("video, audio").forEach(function (el) {
                var host = el.closest ? el.closest(".dplayer, [data-config]") : null;
                var title = autoNearbyTitle(host || el);
                try { if (el.currentSrc) { add(el.currentSrc, title); } } catch (e) { /* ignore */ }
                if (el.src) { add(el.src, title); }
                el.querySelectorAll("source[src]").forEach(function (s) { if (s.src) { add(s.src, title); } });
            });
        } catch (e) { /* ignore */ }

        // 2) 播放器配置属性里的地址
        try {
            var selector = "[data-config],[data-src],[data-url],[data-video-url],[data-video],[data-file],[data-source],[data-playlist],[data-hls],[data-m3u8]";
            document.querySelectorAll(selector).forEach(function (el) {
                if (!el.tagName || /^(img|script|style|link|meta)$/i.test(el.tagName)) { return; }
                var urls = [];
                for (var i = 0; i < el.attributes.length; i++) {
                    var attr = el.attributes[i];
                    if (attr.name === "src" || attr.name === "href") { continue; }
                    var val = attr.value || "";
                    if (val.length > 200000) { val = val.slice(0, 200000); }
                    if (!AUTO_TITLE_MEDIA_HINT.test(val)) { continue; }
                    urls = urls.concat(autoTitleExtractUrls(val));
                }
                if (!urls.length) { return; }
                var title = autoNearbyTitle(el) || el.getAttribute("data-video_title") || el.getAttribute("data-title") || "";
                urls.forEach(function (u) { add(u, title); });
            });
        } catch (e) { /* ignore */ }

        // 3) 内联脚本 base64 变量组合出的地址
        try {
            var scriptUrls = autoCollectScriptMediaUrls();
            if (scriptUrls.length) {
                var title = autoGlobalPlayerTitle();
                scriptUrls.forEach(function (u) { add(u, title); });
            }
        } catch (e) { /* ignore */ }

        return out;
    }

    function autoWalkJsonLd(value, cb, depth) {
        if (!value || typeof value !== "object" || depth > 8) { return; }
        if (Array.isArray(value)) {
            for (var i = 0; i < value.length; i++) { autoWalkJsonLd(value[i], cb, depth + 1); }
            return;
        }
        cb(value);
        var keys = Object.keys(value);
        for (var k = 0; k < keys.length; k++) { autoWalkJsonLd(value[keys[k]], cb, depth + 1); }
    }

    function autoCollectVideoTitleRecords() {
        var records = [];
        var pageTitle = autoTitleCleanText(document.title);
        function push(urls, title, source, priority) {
            title = autoTitleCleanText(title);
            if (!urls || !urls.length || !title || title.length > 200) { return; }
            if (autoTitleIsJunk(title)) { return; }
            records.push({ urls: urls, title: title, source: source, priority: priority || 0 });
        }

        // 1) 播放器配置元素（DPlayer 等 data-config 内嵌地址）
        try {
            var selector = "[data-config],[data-src],[data-url],[data-video-url],[data-video],[data-file],[data-source],[data-playlist],[data-hls],[data-m3u8]";
            document.querySelectorAll(selector).forEach(function (el) {
                if (!el.tagName || /^(img|script|style|link|meta)$/i.test(el.tagName)) { return; }
                var urls = [];
                for (var i = 0; i < el.attributes.length; i++) {
                    var attr = el.attributes[i];
                    if (attr.name === "src" || attr.name === "href") { continue; }
                    var val = attr.value || "";
                    if (val.length > 200000) { val = val.slice(0, 200000); }
                    if (!AUTO_TITLE_MEDIA_HINT.test(val)) { continue; }
                    urls = urls.concat(autoTitleExtractUrls(val));
                }
                urls = autoTitleUnique(urls);
                if (!urls.length) { return; }
                var title = autoNearbyTitle(el);
                if (!title) {
                    title = autoTitleCleanText(el.getAttribute("data-video_title") || el.getAttribute("data-title") || "").replace(/([^\d])0\d{2}$/, "$1");
                }
                push(urls, title, "config", 3);
            });
        } catch (e) { /* ignore */ }

        // 2) video/audio 元素（currentSrc 为实时播放地址）
        try {
            document.querySelectorAll("video, audio").forEach(function (el) {
                var urls = [];
                try { if (el.currentSrc) { urls.push(el.currentSrc); } } catch (e) {}
                if (el.src) { urls.push(el.src); }
                el.querySelectorAll("source[src]").forEach(function (s) { if (s.src) { urls.push(s.src); } });
                urls = autoTitleUnique(urls.filter(Boolean));
                if (!urls.length) { return; }
                var host = el.closest ? el.closest(".dplayer, [data-config]") : null;
                var title = autoNearbyTitle(host || el);
                if (!title) {
                    title = autoTitleCleanText(el.getAttribute("data-video_title") || el.getAttribute("title") || el.getAttribute("aria-label") || "");
                }
                push(urls, title, "video", 2);
            });
        } catch (e) { /* ignore */ }

        // 3) JSON-LD VideoObject
        try {
            document.querySelectorAll('script[type="application/ld+json"]').forEach(function (sc) {
                try {
                    var data = JSON.parse(sc.textContent || "");
                    autoWalkJsonLd(data, function (obj) {
                        var urls = [];
                        ["contentUrl", "embedUrl"].forEach(function (k) {
                            var v = obj[k];
                            if (typeof v === "string") {
                                if (AUTO_TITLE_MEDIA_PATH.test(v)) { urls.push(v); }
                            } else if (v && typeof v === "object" && typeof v.url === "string") {
                                if (AUTO_TITLE_MEDIA_PATH.test(v.url)) { urls.push(v.url); }
                            }
                        });
                        var title = autoTitleCleanText(obj.name || obj.headline || "");
                        if (urls.length && title) { push(autoTitleUnique(urls), title, "jsonld", 2); }
                    }, 0);
                } catch (e) { /* 单个 JSON-LD 解析失败忽略 */ }
            });
        } catch (e) { /* ignore */ }

        // 4) og:video 元信息（单视频页面兜底）
        try {
            var ogVideo = document.querySelector('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"],meta[name="og:video"]');
            var ogTitle = document.querySelector('meta[property="og:title"],meta[name="twitter:title"]');
            if (ogVideo && ogTitle) {
                var ou = autoTitleExtractUrls(ogVideo.getAttribute("content") || "");
                if (ou.length) { push(ou, ogTitle.getAttribute("content") || "", "og", 1); }
            }
        } catch (e) { /* ignore */ }

        // 5) 直接的媒体链接（a[href] / link[rel=alternate]）
        try {
            document.querySelectorAll('a[href], link[rel="alternate"][href]').forEach(function (el) {
                var href = el.href || "";
                if (!AUTO_TITLE_MEDIA_PATH.test(href)) { return; }
                var title = autoTitleCleanText(el.getAttribute("title") || el.textContent || "");
                if (!autoTitleIsJunk(title)) { push([href], title, "link", 1); }
            });
        } catch (e) { /* ignore */ }

        // 6) 内联脚本 base64 变量组合出的媒体地址
        try {
            var scriptUrls = autoCollectScriptMediaUrls();
            if (scriptUrls.length) {
                var stitle = autoGlobalPlayerTitle();
                if (stitle) {
                    scriptUrls.forEach(function (u) { push([u], stitle, "script", 2); });
                }
            }
        } catch (e) { /* ignore */ }

        // 7) 单视频页面：直接使用页面标题（网页标题异常时保留上面识别出的视频标题）
        try {
            if (records.length && autoTitlePageMediaCount(document) <= 1) {
                var singlePageTitle = autoTitleCleanText(document.title);
                if (autoTitleIsUsablePageTitle(singlePageTitle)) {
                    records.forEach(function (rec) {
                        rec.title = singlePageTitle;
                        rec.pageTitleRule = true;
                    });
                }
            }
        } catch (e) { /* ignore */ }

        return records;
    }

    chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
        if (chrome.runtime.lastError) { return; }
        // 测试版：实时读取页面中各视频自己的标题
        if (Message.Message == "autoVideoTitles") {
            try { sendResponse(autoCollectVideoTitleRecords()); } catch (e) { sendResponse([]); }
            return true;
        }
        // 测试版：读取页面里能直接拿到的媒体地址（兜底未触发网络请求的情况）
        if (Message.Message == "autoPageMedia") {
            try { sendResponse(autoCollectPageMediaCandidates()); } catch (e) { sendResponse([]); }
            return true;
        }
        // 获取页面视频对象
        if (Message.Message == "getVideoState") {
            let videoObj = [];
            let videoSrc = [];
            document.querySelectorAll("video, audio").forEach(function (video) {
                if (video.currentSrc != "" && video.currentSrc != undefined) {
                    videoObj.push(video);
                    videoSrc.push(video.currentSrc);
                }
            });
            const iframe = document.querySelectorAll("iframe");
            if (iframe.length > 0) {
                iframe.forEach(function (iframe) {
                    if (iframe.contentDocument == null) { return true; }
                    iframe.contentDocument.querySelectorAll("video, audio").forEach(function (video) {
                        if (video.currentSrc != "" && video.currentSrc != undefined) {
                            videoObj.push(video);
                            videoSrc.push(video.currentSrc);
                        }
                    });
                });
            }
            if (videoObj.length > 0) {
                if (videoObj.length !== _videoObj.length || videoSrc.toString() !== _videoSrc.toString()) {
                    _videoSrc = videoSrc;
                    _videoObj = videoObj;
                }
                Message.index = Message.index == -1 ? 0 : Message.index;
                const video = videoObj[Message.index];
                const timePCT = video.currentTime / video.duration * 100;
                sendResponse({
                    time: timePCT,
                    currentTime: video.currentTime,
                    duration: video.duration,
                    volume: video.volume,
                    count: _videoObj.length,
                    src: _videoSrc,
                    paused: video.paused,
                    loop: video.loop,
                    speed: video.playbackRate,
                    muted: video.muted,
                    type: video.tagName.toLowerCase(),
                    videoStatus: videoObj.map(v => v.paused ? 1 : 0)
                });
                return true;
            }
            sendResponse({ count: 0 });
            return true;
        }
        // 抓取页面视频真实画面，作为 popup 缩略图
        if (Message.Message == "captureThumb") {
            // 优先截取视频当前画面；页面封面只在没有可用视频帧时兜底
            const findPageCover = function () {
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
                            return new URL(match[1], location.href).href;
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
            const videos = collectVideos();
            const video = videos.filter(function (v) {
                return v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2;
            }).sort(function (a, b) {
                return b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight;
            })[0];
            if (!video) {
                const pageCover = findPageCover();
                const anyVideo = videos[0];
                if (anyVideo) {
                    sendResponse({ ok: false, poster: anyVideo.poster || pageCover || "" });
                } else if (pageCover) {
                    sendResponse({ ok: true, dataUrl: pageCover });
                } else {
                    sendResponse({ ok: false });
                }
                return true;
            }
            try {
                const width = 320;
                const height = Math.max(1, Math.round(video.videoHeight * width / video.videoWidth));
                const canvas = document.createElement("canvas");
                canvas.width = width;
                canvas.height = height;
                // 直接截取视频当前画面，不再优先返回初始封面
                canvas.getContext("2d").drawImage(video, 0, 0, width, height);
                sendResponse({ ok: true, dataUrl: canvas.toDataURL("image/jpeg", 0.72) });
            } catch (error) {
                // 画布被跨域视频污染，退回页面封面 / poster
                const pageCover = findPageCover();
                if (pageCover) {
                    sendResponse({ ok: true, dataUrl: pageCover });
                } else {
                    sendResponse({ ok: false, poster: video.poster || "" });
                }
            }
            return true;
        }
        // B 站：把拆散的 .m4s 分片换成一张可直接播放的单文件 MP4 卡片
        if (Message.Message == "biliSingle") {
            biliSingle().then(function (result) {
                sendResponse(result);
            }).catch(function (error) {
                sendResponse({ ok: false, error: String(error && error.message || error) });
            });
            return true;
        }
        // 在当前网页里播放视频（共享页面 Cookie，预览失败时兜底）
        if (Message.Message == "playPageVideo") {
            const videos = collectVideos().filter(function (v) { return v.videoWidth > 0; })
                .sort(function (a, b) { return b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight; });
            const video = videos.find(function (v) { return !v.paused; }) || videos[0];
            if (!video) {
                sendResponse({ ok: false });
                return true;
            }
            try {
                video.scrollIntoView({ block: "center", behavior: "smooth" });
                video.muted = false;
                const played = video.play();
                if (played && typeof played.then === "function") {
                    played.then(function () { sendResponse({ ok: true }); })
                        .catch(function (error) { sendResponse({ ok: false, error: String(error) }); });
                } else {
                    sendResponse({ ok: true });
                }
            } catch (error) {
                sendResponse({ ok: false, error: String(error) });
            }
            return true;
        }
        // 速度控制
        if (Message.Message == "speed") {
            if (_videoObj[Message.index]?.playbackRate !== undefined) {
                _videoObj[Message.index].playbackRate = Message.speed;
            }
            return true;
        }
        // 画中画
        if (Message.Message == "pip") {
            if (document.pictureInPictureElement) {
                try { document.exitPictureInPicture(); } catch (e) { return true; }
                sendResponse({ state: false });
                return true;
            }
            try { _videoObj[Message.index].requestPictureInPicture(); } catch (e) { return true; }
            sendResponse({ state: true });
            return true;
        }
        // 全屏
        if (Message.Message == "fullScreen") {
            if (document.fullscreenElement) {
                try { document.exitFullscreen(); } catch (e) { return true; }
                sendResponse({ state: false });
                return true;
            }
            setTimeout(function () {
                try { _videoObj[Message.index].requestFullscreen(); } catch (e) { return true; }
            }, 500);
            sendResponse({ state: true });
            return true;
        }
        // 播放
        if (Message.Message == "play") {
            _videoObj[Message.index]?.play();
            return true;
        }
        // 暂停
        if (Message.Message == "pause") {
            _videoObj[Message.index]?.pause();
            return true;
        }
        // 循环播放
        if (Message.Message == "loop") {
            if (_videoObj[Message.index]?.loop !== undefined) {
                _videoObj[Message.index].loop = Message.action;
            }
            return true;
        }
        // 设置音量
        if (Message.Message == "setVolume") {
            if (_videoObj[Message.index]?.volume !== undefined) {
                _videoObj[Message.index].volume = Message.volume;
            }
            sendResponse("ok");
            return true;
        }
        // 静音
        if (Message.Message == "muted") {
            if (_videoObj[Message.index]?.muted !== undefined) {
                _videoObj[Message.index].muted = Message.action;
            }
            return true;
        }
        // 设置视频进度
        if (Message.Message == "setTime") {
            if (_videoObj[Message.index]?.currentTime !== undefined && _videoObj[Message.index]?.duration !== undefined) {
                _videoObj[Message.index].currentTime = Message.time * _videoObj[Message.index].duration / 100;
            }
            sendResponse("ok");
            return true;
        }
        // 截图视频图片
        if (Message.Message == "screenshot") {
            try {
                let video = _videoObj[Message.index];
                let canvas = document.createElement("canvas");
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
                let link = document.createElement("a");
                link.href = canvas.toDataURL("image/jpeg");
                link.download = `${location.hostname}-${secToTime(video.currentTime)}.jpg`;
                link.click();
                canvas = null;
                link = null;
                sendResponse("ok");
                return true;
            } catch (e) { console.log(e); return true; }
        }
        if (Message.Message == "getKey") {
            sendResponse(Array.from(_key));
            return true;
        }
        if (Message.Message == "ffmpeg") {
            if (!Message.files) {
                window.postMessage(Message);
                sendResponse("ok");
                return true;
            }
            Message.quantity ??= Message.files.length;
            for (let item of Message.files) {
                const data = { ...Message, ...item };
                data.type = item.type ?? "video";
                if (data.data instanceof Blob) {
                    window.postMessage(data);
                } else {
                    fetch(data.data)
                        .then(response => response.blob())
                        .then(blob => {
                            data.data = blob;
                            window.postMessage(data);
                        });
                }
            }
            sendResponse("ok");
            return true;
        }
        if (Message.Message == "getPage") {
            if (Message.find) {
                const DOM = document.querySelector(Message.find);
                DOM ? sendResponse(DOM.innerHTML) : sendResponse("");
                return true;
            }
            sendResponse(document.documentElement.outerHTML);
            return true;
        }
        if (Message.Message == "getM3u8Text") {
            if (Message.url && m3u8Text.has(Message.url)) {
                sendResponse(m3u8Text.get(Message.url));
                return true;
            }
            sendResponse("");
            return true;
        }
        if (Message.Message == "getM3u8Cache") {
            fetch(Message.url, { method: "GET", cache: "force-cache" })
                .then(response => response.text())
                .then(text => sendResponse({ success: true, data: text }))
                .catch(() => sendResponse({ success: false, error: "Failed to fetch" }));
            return true;
        }
    });

    // Heart Beat
    var Port;
    function connect() {
        Port = chrome.runtime.connect(chrome.runtime.id, { name: "HeartBeat" });
        Port.postMessage("HeartBeat");
        Port.onMessage.addListener(function (message, Port) { return true; });
        Port.onDisconnect.addListener(connect);
    }
    connect();

    function secToTime(sec) {
        let time = "";
        let hour = Math.floor(sec / 3600);
        let min = Math.floor((sec % 3600) / 60);
        sec = Math.floor(sec % 60);
        if (hour > 0) { time = hour + "'"; }
        if (min < 10) { time += "0"; }
        time += min + "'";
        if (sec < 10) { time += "0"; }
        time += sec;
        return time;
    }
    const isFirefox = navigator.userAgent.includes('Firefox');
    const sendAddMedia = (data) => {
        chrome.runtime.sendMessage({
            Message: "addMedia",
            url: data.url,
            href: data.href ?? location.href,
            extraExt: data.ext,
            mime: data.mime,
            requestHeaders: { referer: data.referer },
            requestId: data.requestId
        });
    };
    window.addEventListener("message", (event) => {
        const action = ["catCatchAddMedia", "catCatchAddKey", "catCatchFFmpeg", "catCatchFFmpegResult", "catCatchCloseScript"];
        if (!event.data || !event.data.action || event.origin !== window.location.origin || !action.includes(event.data.action)) { return; }
        event.stopPropagation();
        event.stopImmediatePropagation();

        if (event.data.action == "catCatchAddMedia") {
            if (!event.data.url) { return; }

            /*
             * firefox 不允许直接下载跨域blob内容
             * fetch获取文本内容并缓存到m3u8Text中，供 m3u8.html调用获取。
             */
            if (event.data.url.startsWith("blob:") && isFirefox) {
                fetch(event.data.url)
                    .then(response => response.text())
                    .then(text => {
                        m3u8Text.set(event.data.url, text);
                        sendAddMedia(event.data);
                    });
                return;
            }
            sendAddMedia(event.data);
        }
        if (event.data.action == "catCatchAddKey") {
            let key = event.data.key;
            if (key instanceof ArrayBuffer || key instanceof Array) {
                key = ArrayToBase64(key);
            }
            if (_key.has(key)) { return; }
            _key.add(key);
            chrome.runtime.sendMessage({
                Message: "send2local",
                action: "addKey",
                data: key,
            });
            chrome.runtime.sendMessage({
                Message: "popupAddKey",
                data: key,
                url: event.data.url,
            });
        }
        if (event.data.action == "catCatchFFmpeg") {
            if (!event.data.use ||
                !event.data.files ||
                !event.data.files instanceof Array ||
                event.data.files.length == 0
            ) { return; }
            event.data.title = event.data.title ?? document.title ?? new Date().getTime().toString();
            event.data.title = event.data.title.replaceAll('"', "").replaceAll("'", "").replaceAll(" ", "");
            let data = {
                Message: event.data.action,
                action: event.data.use,
                files: event.data.files,
                url: event.data.href ?? event.source.location.href,
            };
            data = { ...event.data, ...data };
            chrome.runtime.sendMessage(data);
        }
        if (event.data.action == "catCatchFFmpegResult") {
            if (!event.data.state || !event.data.tabId) { return; }
            chrome.runtime.sendMessage({ Message: "catCatchFFmpegResult", ...event.data });
        }
        if (event.data.action == "catCatchCloseScript") {
            if (!event.data.script || !event.isTrusted) { return; }
            chrome.runtime.sendMessage({ Message: "closeScript", ...event.data });
        }

    }, { capture: true });

    function ArrayToBase64(data) {
        try {
            let bytes = new Uint8Array(data);
            let binary = "";
            for (let i = 0; i < bytes.byteLength; i++) {
                binary += String.fromCharCode(bytes[i]);
            }
            if (typeof _btoa == "function") {
                return _btoa(binary);
            }
            return btoa(binary);
        } catch (e) {
            return false;
        }
    }

    // 测试版：页面还没发出任何媒体请求时，主动把 DOM/脚本里能解析到的候选数报给后台，
    // 让工具栏角标在未点播放前也能显示数量。
    var autoReportTimer = null;
    var autoLastReportedCount = -1;
    function autoReportPageMediaCount() {
        try {
            if (window !== window.top) { return; }
            if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) { return; }
            var count = 0;
            try { count = autoCollectPageMediaCandidates().length; } catch (e) { count = 0; }
            if (count === autoLastReportedCount) { return; }
            autoLastReportedCount = count;
            chrome.runtime.sendMessage({ Message: "autoPageMediaCount", count: count });
        } catch (e) { /* ignore */ }
    }
    function autoScheduleReportPageMedia(delay) {
        try { clearTimeout(autoReportTimer); } catch (e) { /* ignore */ }
        autoReportTimer = setTimeout(autoReportPageMediaCount, delay);
    }
    try {
        if (window === window.top) {
            [600, 1500, 3000, 6000].forEach(function (ms) { setTimeout(autoReportPageMediaCount, ms); });
            document.addEventListener("DOMContentLoaded", function () { autoScheduleReportPageMedia(300); });
            window.addEventListener("load", function () { autoScheduleReportPageMedia(500); });
        }
    } catch (e) { /* ignore */ }
})();