// url 参数解析
const params = new URL(location.href).searchParams;
const _requestId = params.get("requestId") ? params.get("requestId").split(",") : [];   // 要下载得资源ID
const _JSON = params.get("JSON") ? JSON.parse(params.get("JSON")) : null;   // 直接传递数据的参数
const _ffmpeg = params.get("ffmpeg");   // 启用在线FFmpeg
let _downStream = params.get("downStream"); // 启用边下边存 流式下载
const _autoClose = params.get("autoClose"); // 下载完成后自动关闭页面
const _data = [];   // 通过_requestId获取得到得数据
const _taskId = Date.parse(new Date()); // 配合ffmpeg使用的任务ID 以便在线ffmpeg通过ID知道文件属于哪些任务
let _tabId = null;  // 当前页面tab id
let _index = null;  // 当前页面 tab index

// 是否表单提交下载 表单提交 不使用自定义文件名
const downloadData = localStorage.getItem('downloadData') ? JSON.parse(localStorage.getItem('downloadData')) : [];

let iframeFFmpeg = null; // iframe FFmpeg窗口对象
let iframeFFmpegReady = false; // iframe FFmpeg是否准备就绪

if (_JSON) {
    _data.push(_JSON);
}

awaitG(() => {
    loadCSS();
    // 获取当前标签信息
    chrome.tabs.getCurrent(function (tabs) {
        _tabId = tabs.id;
        _index = tabs.index;

        // 如果没有requestId 显示 提交表单
        if (!_requestId.length && !_JSON) {
            $("#downStream").prop("checked", G.downStream);
            $("#getURL, .newDownload").toggle();
            $("#getURL_btn").click(function () {
                const data = [{
                    url: $("#getURL #url").val().trim(),
                    requestId: 1,
                }];

                // 处理请求头 如果是url直接放入referer 支持json格式
                const referer = $("#getURL #referer").val().trim();
                if (referer) {
                    if (referer.startsWith("http")) {
                        data[0].requestHeaders = { referer: referer };
                    } else {
                        data[0].requestHeaders = JSONparse(referer);
                    }
                }

                _downStream = $("#downStream").prop("checked");
                _data.push(...data);
                setHeaders(data, start, _tabId);
                $("#getURL, .newDownload").toggle();
            });
            return;
        }

        // 优先从downloadData 提取任务数据
        for (let item of downloadData) {
            if (_requestId.includes(item.requestId)) {
                _data.push(item);
                _requestId.splice(_requestId.indexOf(item.requestId), 1);
            }
        }
        if (!_requestId.length) {
            setHeaders(_data, start, _tabId);
            return;
        }

        // downloadData 不存在 从后台获取数据
        chrome.runtime.sendMessage({ Message: "getData", requestId: _requestId }, function (data) {
            if (data == "error" || !Array.isArray(data) || chrome.runtime.lastError || data.length == 0) {
                alert(i18n.dataFetchFailed);
                return;
            }
            _data.push(...data);
            setHeaders(data, start, _tabId);
        });
    });
});

const createIframeFFmpeg = (callback) => {
    if (!iframeFFmpeg) {
        iframeFFmpeg = document.createElement('iframe');
        document.querySelector("#iframeBox").appendChild(iframeFFmpeg);
        iframeFFmpeg.onload = function () {
            iframeFFmpegReady = true;
            callback && callback();
        };
        iframeFFmpeg.src = G.ffmpegConfig.url + '?_=iframe';
    }
    return iframeFFmpeg;
}

async function start() {
    // 提前打开ffmpeg页面
    if (_ffmpeg && G.iframeFFmpeg) {
        createIframeFFmpeg();
    }

    $("#autoClose").prop("checked", _autoClose || G.downAutoClose);
    streamSaver.mitm = G.streamSaverConfig.url;

    const $downBox = $("#downBox"); // 下载列表容器
    const down = new Downloader(_data);  // 创建下载器 
    down.parallelDownload = true;        // 大文件自动多连接 Range 加速 
    const itemDOM = new Map();  // 提前储存需要平凡操作的dom对象 提高效率

    // 流式下载 writer 统一管理：先置空再 close，并吞掉“已关闭”的 Promise 拒绝
    const closeFileStream = (fragment) => {
        const writer = fragment.fileStream;
        fragment.fileStream = null;
        if (!writer) { return Promise.resolve(); }
        try {
            const result = writer.close();
            if (result && typeof result.catch === "function") {
                return result.catch(() => {});
            }
            return Promise.resolve(result);
        } catch (error) { /* 流已关闭或已出错 */ }
        return Promise.resolve();
    };
    const openFileStream = (fragment) => {
        if (!fragment.streamMode) { return false; }
        try {
            fragment.fileStream = streamSaver.createWriteStream(fragment.downFileName).getWriter();
            return true;
        } catch (error) {
            console.warn("创建流式保存失败:", error);
            fragment.fileStream = null;
            return false;
        }
    };
    // 单文件大文件默认边下边存：下载同时写入硬盘，避免下载完成后整文件转存/另存为长时间等待
    const AUTO_STREAM_SIZE = 8 * 1024 * 1024;
    // 片段真实字节数：popup 会把 size 格式化成 "25.7 MB" 字符串并保留原始 _size，需优先读取 _size
    const getFragmentSize = (item) => {
        const raw = item._size ?? item.size ?? 0;
        const numeric = Number(raw);
        if (Number.isFinite(numeric)) { return numeric; }
        const match = String(raw).trim().match(/^([\d.]+)\s*(B|KB|MB|GB)?/i);
        if (!match) { return 0; }
        const unit = { B: 1, KB: 1024, MB: 1024 * 1024, GB: 1024 * 1024 * 1024 }[(match[2] || "B").toUpperCase()] || 1;
        return parseFloat(match[1]) * unit;
    };
    const allFragmentsLarge = down.fragments.length > 0 && down.fragments.every(item => getFragmentSize(item) >= AUTO_STREAM_SIZE);
    // 支持 File System Access 的 Chromium：单文件大文件改为直接写入用户选定的文件。
    // 浏览器“下载前询问保存位置”开启时，StreamSaver/chrome.downloads 的下载会停在 .tmp/.crdownload 等用户确认；
    // 直接写文件可绕过浏览器下载管理器，选好位置后边下边存、完成即落盘。
    // 下载完成后统一交给浏览器下载器保存到默认下载目录
    // Chromium 下大文件单文件自动边下边存：边下载边写入浏览器下载，避免下载完成后再整文件复制/落盘等待
    // Edge 关闭“每次下载前询问保存位置”后会自动保存到 E:\CCHua\Downloads，不再弹确认框
    const autoStreamLarge = !G.isFirefox && !_ffmpeg && down.fragments.length === 1 && allFragmentsLarge;
    const isStreamDownload = !_ffmpeg && (_downStream || G.downStream || autoStreamLarge);
    let pendingStreamClose = 0;
    let streamAutoCloseScheduled = false;
    let autoStreamWatchdog = null;
    // 自动流式保存失败/长时间无响应时回退普通下载，完成后交给浏览器下载器保存
    const fallbackAutoStream = (fragment, message) => {
        if (!fragment.autoStreamFallback || fragment.fallbackTried || !fragment.streamMode) { return false; }
        fragment.fallbackTried = true;
        fragment.streamMode = false;
        closeFileStream(fragment);
        if (autoStreamWatchdog) { clearInterval(autoStreamWatchdog); autoStreamWatchdog = null; }
        const $dom = itemDOM.get(fragment.index);
        if ($dom) {
            $dom.button.html(i18n.stopDownload).data("action", "stop");
            $dom.downFileProgress(message || "流式保存不可用，回退浏览器保存…");
        }
        down.stop(fragment.index);
        down.downloader(fragment);
        return true;
    };
    const scheduleStreamAutoClose = () => {
        if (streamAutoCloseScheduled || pendingStreamClose > 0) { return; }
        if (down.total === 0 || down.success != down.total) { return; }
        if (!$("#autoClose").prop("checked")) { return; }
        streamAutoCloseScheduled = true;
        setTimeout(() => {
            document.title = i18n.downloadComplete;
            closeTab();
        }, 800);
    };

    $("#test").click(() => console.log(down));

    // 添加html
    const addHtml = (fragment) => {
        if (!fragment.downFileName) {
            fragment.downFileName = getUrlFileName(fragment.url);
        }
        const html = $(`<div class="downItem">
                            <div class="explain">${fragment.downFileName}</div>
                            <div class="down-file-progress"></div>
                            <div class="progress-container">
                            <div class="progress-wrapper">
                                <div class="progress-bar">
                                <div class="progress"></div>
                                <span class="progress-text" data-text="0%">0%</span>
                                </div>
                            </div>
                            <button class="cancel-btn">${i18n.stopDownload}</button>
                            </div>
                        </div>`);

        const $button = html.find("button");
        $button.data("action", "stop");

        // 操作对象放入itemDOM 提高效率
        itemDOM.set(fragment.index, {
            _explain: html.find(".explain"),
            _downFileProgress: html.find(".down-file-progress"),
            _progressBar: html.find(".progress-bar"),
            _progressText: html.find(".progress-text"),
            setFileName(name) {
                this._explain.text(name);
                return this;
            },
            downFileProgress(text) {
                this._downFileProgress.text(text);
                return this;
            },
            progress(progress) {
                const percentage = `${progress}%`;
                this._progressBar.css("--progress", percentage);
                this._progressText
                    .text(percentage)
                    .attr("data-text", percentage);
                return this;
            },
            button: $button
        });

        $button.click(function () {
            const action = $(this).data("action");
            if (action == "stop") {
                down.stop(fragment.index);
                $(this).html(i18n.retryDownload).data("action", "start");
                closeFileStream(fragment);
            } else if (action == "start") {
                if (fragment.streamMode && !openFileStream(fragment)) {
                    fragment.streamMode = false;
                }
                down.state = "waiting";
                down.downloader(fragment);
                $(this).html(i18n.stopDownload).data("action", "stop");
            }
        });
        $downBox.append(html);

        // 流式下载处理
        if (isStreamDownload) {
            fragment.streamMode = true;
            if (autoStreamLarge) { fragment.autoStreamFallback = true; }
            if (!openFileStream(fragment)) {
                // StreamSaver 初始化失败时回退到普通下载，完成后交给浏览器下载器保存
                fragment.streamMode = false;
            }
        }
    }

    // 下载列表添加对应html
    down.fragments.forEach(addHtml);

    // 文件进程事件
    let lastEmitted = Date.now();
    down.on('itemProgress', function (fragment, state, receivedLength, contentLength, value) {
        fragment._lastStreamActivity = Date.now();
        // 通过 lastEmitted 限制更新频率 避免疯狂dom操作
        if (Date.now() - lastEmitted >= 100 && !state) {
            const $dom = itemDOM.get(fragment.index);
            const text = contentLength ?
                `${byteToSize(receivedLength)} / ${byteToSize(contentLength)}` :
                `${byteToSize(receivedLength)}`;
            $dom.progress((receivedLength / contentLength * 100).toFixed(2)).downFileProgress(text);
            if (down.total == 1) { document.title = text; }
            lastEmitted = Date.now();
        }
    });

    // 单文件下载完成事件
    down.on('completed', function (buffer, fragment) {
        const $dom = itemDOM.get(fragment.index);
        $dom.progress(100);
        $dom.button.html(i18n.sendFfmpeg).data("action", "sendFfmpeg");
        document.title = `${down.success}/${down.total}`;
        $dom.button.hide();

        // 是流式下载 等待 writer 刷完并关闭后再标记完成
        if (fragment.fileStream) {
            $dom.downFileProgress(i18n.saving);
            pendingStreamClose++;
            closeFileStream(fragment).then(() => {
                pendingStreamClose = Math.max(0, pendingStreamClose - 1);
                $dom.downFileProgress(i18n.downloadComplete);
                if (down.success == down.total) {
                    document.title = i18n.downloadComplete;
                    scheduleStreamAutoClose();
                }
            });
            return;
        }

        // 转为blob
        const blob = ArrayBufferToBlob(buffer, { type: fragment.contentType });

        // 发送到ffmpeg
        if (_ffmpeg) {
            sendFile(_ffmpeg, blob, fragment);
            $dom.downFileProgress(i18n.sendFfmpeg);
            return;
        }

        $dom.downFileProgress(i18n.saving);
        // 直接交给浏览器下载器保存到默认下载目录，不弹出另存为
        const downloadUrl = URL.createObjectURL(blob);
        fragment.downloadUrl = downloadUrl;
        chrome.downloads.download({
            url: downloadUrl,
            filename: fragment.downFileName,
            saveAs: false
        }, function (downloadId) {
            fragment.downId = downloadId;
        });
    });

    // 全部下载完成事件
    down.on('allCompleted', function (buffer) {
        $("#stopDownload").hide();

        // 流式下载：等 writer 真正 close 完再决定是否自动关闭，避免提前关页面导致文件未刷盘
        if (down.fragments.every(item => item.streamMode)) {
            scheduleStreamAutoClose();
        }
    });

    // 错误处理
    down.on('downloadError', function (fragment, error) {
        // 添加range请求头 重新尝试下载
        if (!fragment.retry?.Range && error?.cause == "HTTPError") {
            fragment.retry = { "Range": "bytes=0-" };
            down.stop(fragment.index);
            down.downloader(fragment);
            return;
        }
        // 添加sec-fetch 再次尝试下载
        if (!fragment.retry?.sec && error?.cause == "HTTPError") {
            fragment.retry.sec = true;
            if (!fragment.requestHeaders) { fragment.requestHeaders = {}; }
            fragment.requestHeaders = { ...fragment.requestHeaders, "sec-fetch-mode": "no-cors", "sec-fetch-site": "same-site" };
            setHeaders(fragment, () => { down.stop(fragment.index); down.downloader(fragment); }, _tabId);
            return;
        }
        // 自动流式保存失败时回退普通下载，完成后交给浏览器下载器保存
        if (fallbackAutoStream(fragment, "流式保存不可用，回退浏览器保存…")) { return; }
        itemDOM.get(fragment.index).downFileProgress(error);
        chrome.tabs.highlight({ tabs: _index });
    });

    // 开始下载事件 如果存在range重下标记 则添加 range 请求头
    down.on('start', function (fragment, options) {
        if (fragment.retry) {
            options.headers = fragment.retry;
            options.cache = "no-cache";
        }
    });

    // 全部停止下载按钮
    $("#stopDownload").click(function () {
        down.stop();
        // 更新对应的按钮状态
        itemDOM.forEach((item, index) => {
            if (item.button.data("action") == "stop") {
                item.button.html(i18n.retryDownload).data("action", "start");
                if (down.fragments[index].fileStream) {
                    closeFileStream(down.fragments[index]);
                }
            }
        });
    });

    // 打开下载目录
    $(".openDir").click(function () {
        if (down.fragments[0].downId) {
            chrome.downloads.show(down.fragments[0].downId);
            return;
        }
        chrome.downloads.showDefaultFolder();
    });

    // 监听事件
    chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
        if (!Message.Message) { return; }

        // 外部添加下载任务
        if (Message.Message == "catDownload" && Message.data && Array.isArray(Message.data)) {
            // ffmpeg任务的下载器 不允许添加新任务
            if (_ffmpeg) {
                sendResponse({ message: "FFmpeg", tabId: _tabId });
                return;
            }
            setHeaders(Message.data, () => {
                for (let fragment of Message.data) {
                    // 检查fragment是否已经存在
                    if (down.fragments.find(item => item.requestId == fragment.requestId)) {
                        continue;
                    }

                    _data.push(fragment);
                    down.push(fragment);
                    addHtml(fragment);

                    // 修改url requestId 参数
                    const url = new URL(location.href);
                    url.searchParams.set("requestId", down.fragments.map(item => item.requestId).join(","));
                    history.replaceState(null, null, url);

                    // 数据储存到localStorage
                    downloadData.push(fragment);
                    localStorage.setItem('downloadData', JSON.stringify(downloadData));

                    // 正在运行的下载任务小于线程数 则开始下载
                    if (down.running < down.thread) {
                        // down.downloader(fragment.index);
                        down.downloader();
                    }
                };
            }, _tabId);
            sendResponse({ message: "OK", tabId: _tabId });
            return;
        }

        // 以下为在线ffmpeg返回结果
        if (Message.Message != "catCatchFFmpegResult" || _tabId == 0 || Message.tabId != _tabId) { return; }

        // 发送状态提示
        if (Message.state == "ok") {
            const $dom = itemDOM.get(Message.index);
            $dom && $dom.downFileProgress(i18n.hasSent);
            down.buffer[Message.index] = null; //清空buffer
        }

        // 全部发送完成 检查自动关闭
        if (down.success == down.total && Message.state == "done") {
            if ($("#autoClose").prop("checked")) {
                setTimeout(() => {
                    closeTab();
                }, 1000);
            }
        }
    });

    // 监听下载事件 下载完成 关闭窗口
    chrome.downloads.onChanged.addListener(function (downloadDelta) {
        if (!downloadDelta.state || downloadDelta.state.current != "complete") { return; }

        // 检查id是否本页面提交的下载
        const fragment = down.fragments.find(item => item.downId == downloadDelta.id);
        if (!fragment) { return; }

        down.buffer[fragment.index] = null; //清空buffer
        if (fragment.downloadUrl) {
            try { URL.revokeObjectURL(fragment.downloadUrl); } catch (error) { /* ignore */ }
            fragment.downloadUrl = null;
        }

        // 更新下载状态
        itemDOM.get(fragment.index).downFileProgress(i18n.downloadComplete);

        // 完成下载 检查自动关闭
        if (down.success == down.total) {
            document.title = i18n.downloadComplete;
            if ($("#autoClose").prop("checked")) {
                setTimeout(() => {
                    closeTab();
                }, 1000);
            }
        }
    });

    // 关闭页面 检查关闭所有未完成的下载流
    window.addEventListener('beforeunload', function (e) {
        const fileStream = down.fragments.filter(item => item.fileStream);
        if (fileStream.length) {
            e.preventDefault();
            fileStream.forEach(closeFileStream);
        }
    });

    document.title = `${down.success}/${down.total}`;
    // 自动流式保存看门狗：长时间无进度（如 StreamSaver 通道不可用）自动回退浏览器 Blob 保存
    if (autoStreamLarge && down.fragments.length === 1) {
        const fragment = down.fragments[0];
        fragment._lastStreamActivity = Date.now();
        autoStreamWatchdog = setInterval(() => {
            if (!fragment.streamMode || fragment.fallbackTried || down.state === "done") {
                clearInterval(autoStreamWatchdog);
                autoStreamWatchdog = null;
                return;
            }
            if (Date.now() - (fragment._lastStreamActivity || Date.now()) > 15000) {
                fallbackAutoStream(fragment, "流式保存长时间无响应，回退浏览器保存…");
            }
        }, 2000);
    }
    down.start();
}

/**
 * 发送数据到在线FFmpeg
 * @param {String} action 发送类型
 * @param {ArrayBuffer|Blob} data 数据内容
 * @param {Object} fragment 数据对象
 */
let isCreatingTab = false;
function sendFile(action, data, fragment) {
    // 转 blob
    if (data instanceof ArrayBuffer) {
        data = ArrayBufferToBlob(data, { type: fragment.contentType });
    }

    // 嵌套在线ffmpeg模式
    if (G.iframeFFmpeg) {
        document.querySelector("#iframeBox").style.display = "block";
        const baseData = {
            action: action,
            title: stringModify(fragment.title),
            tabId: _tabId,
            data: data,
            version: G.ffmpegConfig.version,
            index: fragment.index,
        };
        if (action === "merge") {
            baseData.taskId = _taskId;
            baseData.quantity = _data.length;
        }
        if (!iframeFFmpeg) {
            createIframeFFmpeg(() => {
                iframeFFmpeg.contentWindow.postMessage(baseData, '*');
            });
        } else if (iframeFFmpegReady) {
            iframeFFmpeg.contentWindow.postMessage(baseData, '*');
        } else {
            setTimeout(sendFile, 500, action, data, fragment);
        }
        return;
    }

    chrome.tabs.query({ url: G.ffmpegConfig.url + "*" }, function (tabs) {
        // 等待ffmpeg 打开并且可用
        if (tabs.length === 0) {
            if (!isCreatingTab) {
                isCreatingTab = true; // 设置创建标志位
                chrome.tabs.create({ url: G.ffmpegConfig.url });
            }
            setTimeout(sendFile, 500, action, data, fragment);
            return;
        } else if (tabs[0].status !== "complete") {
            setTimeout(sendFile, 233, action, data, fragment);
            return;
        }
        isCreatingTab = false; // 重置创建标志位
        /**
         * https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Chrome_incompatibilities#data_cloning_algorithm
         * chrome.runtime.sendMessage API
         * chrome 的对象参数需要序列化 无法传递Blob
         * firefox 可以直接传递Blob
         */
        const baseData = {
            Message: "catCatchFFmpeg",
            action: action,
            files: [{ data: G.isFirefox ? data : URL.createObjectURL(data), name: getUrlFileName(fragment.url), index: fragment.index }],
            title: stringModify(fragment.title),
            tabId: _tabId,
        };
        if (action === "merge") {
            baseData.taskId = _taskId;
            baseData.quantity = _data.length;
        }
        chrome.runtime.sendMessage(baseData);
    });
}