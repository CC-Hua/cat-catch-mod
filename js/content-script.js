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

    chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
        if (chrome.runtime.lastError) { return; }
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
})();