// 复制选项
function copyLink(data) {
    let text = data.url;
    if (data.parsing == "m3u8") {
        text = G.copyM3U8;
    } else if (data.parsing == "mpd") {
        text = G.copyMPD;
    } else {
        text = G.copyOther;
    }
    return templates(text, data);
}
function isM3U8(data) {
    return (
        data.ext == "m3u8" ||
        data.ext == "m3u" ||
        data.type?.endsWith("/vnd.apple.mpegurl") ||
        data.type?.endsWith("/x-mpegurl") ||
        data.type?.endsWith("/mpegurl") ||
        data.type?.endsWith("/octet-stream-m3u8")
    )
}
function isMPD(data) {
    return (data.ext == "mpd" ||
        data.type == "application/dash+xml"
    )
}
function isJSON(data) {
    return (data.ext == "json" ||
        data.type == "application/json" ||
        data.type == "text/json"
    )
}
function isPicture(data) {
    return (data.type?.startsWith("image/") ||
        data.ext == "jpg" ||
        data.ext == "png" ||
        data.ext == "jpeg" ||
        data.ext == "bmp" ||
        data.ext == "gif" ||
        data.ext == "webp" ||
        data.ext == "svg"
    )
}
function isMediaExt(ext) {
    return ['ogg', 'ogv', 'mp4', 'webm', 'mp3', 'wav', 'm4a', '3gp', 'mpeg', 'mov', 'm4s', 'aac'].includes(ext);
}
function isMedia(data) {
    return isMediaExt(data.ext) || data.type?.startsWith("video/") || data.type?.startsWith("audio/");
}
/**
 * ari2a RPC发送一套资源
 * @param {object} data 资源对象
 * @param {Function} success 成功运行函数
 * @param {Function} error 失败运行函数
 */
function aria2AddUri(data, success, error) {
    const json = {
        "jsonrpc": "2.0",
        "id": "cat-catch-" + (data.requestId || Date.now()),
        "method": "aria2.addUri",
        "params": []
    };
    if (G.aria2RpcToken) {
        json.params.push(`token:${G.aria2RpcToken}`);
    }
    const params = {};
    if (data.downFileName) {
        params.out = data.downFileName;
    }
    if (G.aria2RpcDir) {
        params.dir = G.aria2RpcDir;
    }
    if (G.enableAria2RpcReferer) {
        params.header = [];
        params.header.push("User-Agent: " + (G.userAgent ? G.userAgent : navigator.userAgent));
        if (data.requestHeaders?.referer) {
            params.header.push("Referer: " + data.requestHeaders.referer);
        }
        if (data.cookie) {
            params.header.push("Cookie: " + data.cookie);
        }
        if (data.requestHeaders?.authorization) {
            params.header.push("Authorization: " + data.requestHeaders.authorization);
        }
    }
    json.params.push([data.url], params);
    fetch(G.aria2Rpc, {
        method: "POST",
        headers: {
            "Content-Type": "application/json; charset=utf-8"
        },
        body: JSON.stringify(json)
    }).then(response => {
        return response.json();
    }).then(data => {
        success && success(data);
    }).catch(errMsg => {
        error && error(errMsg);
    });
}

// MQTT 相关功能
/**
 * 发送数据到 MQTT 服务器
 * @param {Object} data - 要发送的媒体数据
 * @returns {Promise} - 返回发送结果的 Promise
 */
function sendToMQTT(data, config) {
    return new Promise((resolve, reject) => {
        if (!G.mqttEnable) {
            reject("MQTT is not enabled");
            return;
        }

        // 使用配置的标题长度，如果未设置则默认为100
        const titleLength = G.mqttTitleLength || 100;
        data.title = data.title.slice(0, titleLength) || "";
        data.action = "media_found";
        data = trimData(data);

        // 创建 MQTT 连接并发送数据
        connectAndSendMQTT(data, config)
            .then(() => {
                resolve(true);
            })
            .catch((error) => {
                console.error("MQTT send error:", error);
                reject("MQTT send failed: " + error.message);
            });
    });
}

/**
 * 连接到 MQTT 服务器并发送消息
 * @param {Object} data - 要发送的数据
 * @returns {Promise} - 连接和发送的 Promise
 */
function connectAndSendMQTT(data, config) {
    return new Promise((resolve, reject) => {
        try {
            // 构建 MQTT 连接 URL
            const protocol = G.mqttProtocol;
            const broker = G.mqttBroker;
            const port = G.mqttPort;
            const path = G.mqttPath;

            if (!protocol || !broker || !port || !path) {
                throw new Error("MQTT connection parameters are missing");
            }

            const mqttUrl = `${protocol}://${broker}:${port}${path}`;

            // 创建 MQTT 客户端选项
            const options = {
                clientId: `${G.mqttClientId || "cat-catch-client"}-${Math.random().toString(16).slice(2)}`,
                clean: true,
                connectTimeout: 10000,
                reconnectPeriod: 0 // 不自动重连，用完即断
            };

            // 添加用户名和密码（如果有）
            if (G.mqttUser) {
                options.username = G.mqttUser;
            }
            if (G.mqttPassword) {
                options.password = G.mqttPassword;
            }

            const mqttLib = window.mqtt || (typeof mqtt !== 'undefined' ? mqtt : null);
            if (!mqttLib) {
                throw new Error("MQTT library not found. Please check if lib/mqtt.min.js is loaded correctly.");
            }
            if (!mqttLib.connect) {
                throw new Error("MQTT.connect method not found. Available methods: " + Object.keys(mqttLib));
            }

            // 如果提供了提示回调函数，则使用它
            if (typeof config?.alert === 'function') {
                Tips = config.alert;
            }
            // 2. 创建连接阶段提示：正在连接 MQTT 服务器
            Tips(i18n.connectingToMQTT || "Connecting to MQTT server...", 2000);

            const client = mqttLib.connect(mqttUrl, options);
            // 连接成功
            client.on('connect', () => {

                const topic = G.mqttTopic || "cat-catch/media";
                const qos = parseInt(G.mqttQos) || 2;

                // 处理自定义数据格式
                let message;
                if (G.mqttDataFormat?.trim()) {
                    message = templates(G.mqttDataFormat, data);
                } else {
                    // 使用默认JSON格式
                    message = JSON.stringify(data);
                }

                // 3. 正在发送消息到 MQTT 服务器
                Tips(i18n.sendingMessageToMQTT || "Sending message to MQTT server...", 2000);

                // 发送消息
                client.publish(topic, message, { qos: qos }, (error) => {
                    if (error) {
                        console.error("MQTT publish error:", error);
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });

            // 连接错误
            client.on('error', (error) => {
                console.error("MQTT connection error:", error);
                reject(error);
            });

            // 连接超时
            setTimeout(() => {
                if (!client.connected) {
                    client.end();
                    reject(new Error("MQTT connection timeout"));
                }
            }, 6000);

            // client.on('close', () => {
            //     console.log('MQTT connection closed');
            // });            

        } catch (error) {
            console.error("MQTT setup error:", error);
            reject(error);
        }
    });
}

function hasClipboardReadPermission() {
    return new Promise(function (resolve) {
        try {
            if (typeof chrome === "undefined" || !chrome.permissions || !chrome.permissions.contains) {
                resolve(false);
                return;
            }
            chrome.permissions.contains({ permissions: ["clipboardRead"] }, function (granted) {
                if (chrome.runtime && chrome.runtime.lastError) {
                    resolve(false);
                    return;
                }
                resolve(!!granted);
            });
        } catch (error) {
            resolve(false);
        }
    });
}

async function getClipboardText(data) {
    // 仅在用户启用“剪贴板”功能且已授权时才读取剪贴板；
    // 未授权时 Firefox 每次 readText() 都会弹出“粘贴”按钮，拖慢所有操作。
    data.clipboard = "";
    try {
        if (typeof G === "undefined" || !G.clipboard) { return data; }
        if (!(await hasClipboardReadPermission())) { return data; }
        const text = await navigator.clipboard.readText();
        data.clipboard = String(text || "").slice(0, 100);
    } catch (error) {
        data.clipboard = "";
    }
    return data;
}

/* -------------------- M3U8 列表时长解析 -------------------- */
const m3u8DurationCache = new Map();
const m3u8DurationQueue = [];
const M3U8_DURATION_CONCURRENCY = 2;
let m3u8DurationRunning = 0;
let m3u8HeaderReady = null;

// 判断文件名是否是“哈希/Base64 噪声”，例如 344b8455b82867ad998f3712a4feab14.m3u8
function isOpaqueFileName(name) {
    if (!name) { return false; }
    const base = name.replace(/\.(m3u8|m3u)$/i, "");
    if (!base || base.length < 12) { return false; }
    return /^[0-9a-f]{16,64}$/i.test(base) || /^[A-Za-z0-9+/=_-]{24,}$/.test(base);
}

// 请求头只设置一次，供列表里所有清单请求使用
function ensureM3U8Headers(headers) {
    if (m3u8HeaderReady) { return m3u8HeaderReady; }
    if (!headers || typeof headers !== "object" || !Object.keys(headers).length) {
        return Promise.resolve();
    }
    m3u8HeaderReady = new Promise(function (resolve) {
        setRequestHeaders(headers, resolve);
    });
    return m3u8HeaderReady;
}

async function fetchM3U8Text(url, headers) {
    await ensureM3U8Headers(headers);
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 8000);
    try {
        const response = await fetch(url, {
            credentials: "include",
            cache: "no-store",
            signal: controller.signal
        });
        if (!response.ok) { return null; }
        const text = await response.text();
        if (!text || !text.includes("#EXTM3U")) { return null; }
        return { text: text, finalUrl: response.url || url };
    } catch (error) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// 解析清单：主清单取码率最高的子清单，媒体清单累加 #EXTINF
function parseM3U8Duration(text) {
    const lines = text.split(/\r?\n/);
    const encrypted = lines.some(function (line) {
        const row = line.trim();
        return /^#EXT-X-(SESSION-)?KEY:/.test(row) && !/METHOD\s*=\s*NONE/i.test(row);
    });
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith("#EXT-X-STREAM-INF")) { continue; }
        const bandwidth = /BANDWIDTH=(\d+)/.exec(lines[i]);
        const resolution = /RESOLUTION=(\d+)x(\d+)/i.exec(lines[i]);
        let j = i + 1;
        while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith("#"))) { j++; }
        if (j < lines.length) {
            variants.push({
                bandwidth: bandwidth ? parseInt(bandwidth[1], 10) : 0,
                width: resolution ? parseInt(resolution[1], 10) : 0,
                height: resolution ? parseInt(resolution[2], 10) : 0,
                uri: lines[j].trim()
            });
        }
    }
    if (variants.length) {
        let best = variants[0];
        for (const variant of variants) {
            if (variant.bandwidth > best.bandwidth ||
                (variant.bandwidth === best.bandwidth && variant.height > best.height)) {
                best = variant;
            }
        }
        return {
            master: true,
            uri: best.uri,
            bandwidth: best.bandwidth,
            width: best.width,
            height: best.height,
            encrypted: encrypted
        };
    }
    let duration = 0;
    let segments = 0;
    for (const line of lines) {
        const match = /^#EXTINF:([0-9.]+)/.exec(line.trim());
        if (!match) { continue; }
        duration += parseFloat(match[1]);
        segments++;
    }
    if (!segments) { return null; }
    const live = !text.includes("#EXT-X-ENDLIST") && !/#EXT-X-PLAYLIST-TYPE\s*:\s*VOD/i.test(text);
    return { duration: duration, segments: segments, live: live, encrypted: encrypted };
}

async function queryM3U8Duration(url, headers) {
    let currentUrl = url;
    let masterInfo = null;
    for (let depth = 0; depth < 3; depth++) {
        const result = await fetchM3U8Text(currentUrl, headers);
        if (!result) { return null; }
        const parsed = parseM3U8Duration(result.text);
        if (!parsed) { return null; }
        if (parsed.master) {
            masterInfo = {
                bandwidth: parsed.bandwidth,
                width: parsed.width,
                height: parsed.height,
                encrypted: parsed.encrypted
            };
            try {
                currentUrl = new URL(parsed.uri, result.finalUrl).href;
            } catch (error) {
                return null;
            }
            continue;
        }
        if (masterInfo) {
            parsed.master = true;
            parsed.bandwidth = parsed.bandwidth || masterInfo.bandwidth;
            parsed.width = parsed.width || masterInfo.width;
            parsed.height = parsed.height || masterInfo.height;
            parsed.encrypted = parsed.encrypted || masterInfo.encrypted;
        }
        return parsed;
    }
    return null;
}

// 并发限制 + URL 缓存，避免一次打开 popup 发出大量请求
function getM3U8Duration(url, headers) {
    if (!url || !/^https?:/i.test(url)) { return Promise.resolve(null); }
    if (m3u8DurationCache.has(url)) { return m3u8DurationCache.get(url); }
    const promise = new Promise(function (resolve) {
        const run = function () {
            if (m3u8DurationRunning >= M3U8_DURATION_CONCURRENCY) {
                m3u8DurationQueue.push(run);
                return;
            }
            m3u8DurationRunning++;
            queryM3U8Duration(url, headers)
                .then(resolve, function () { resolve(null); })
                .finally(function () {
                    m3u8DurationRunning--;
                    const next = m3u8DurationQueue.shift();
                    next && next();
                });
        };
        run();
    });
    m3u8DurationCache.set(url, promise);
    return promise;
}

// 清晰度标签：1080P / 2K / 4K
function m3u8ResolutionText(width, height) {
    if (!height) { return ""; }
    if (height >= 2000 && width >= 3500) { return "4K"; }
    if (height >= 1400) { return "2K"; }
    return height + "P";
}

// 把列表里的大小替换成“时长”，同时补清晰度/加密/估算大小（原大小保留在 tooltip）
function fillM3U8Duration(data, sizeEl) {
    if (!sizeEl || !sizeEl.length) { return; }
    const sizeText = data.size || "";
    getM3U8Duration(data.url, data.requestHeaders).then(function (info) {
        if (!info) { return; }
        data._m3u8Info = info;
        typeof vdhScheduleMerge === "function" && vdhScheduleMerge();
        if (data.resEl && data.resEl.length && info.height) {
            const resText = m3u8ResolutionText(info.width, info.height);
            resText && data.resEl.text(resText)
                .attr("title", info.width + "x" + info.height)
                .removeClass("hide");
        }
        if (data.encEl && data.encEl.length && info.encrypted) {
            data.encEl.removeClass("hide");
        }
        if (info.live) {
            sizeEl.removeClass("hide").addClass("m3u8Duration")
                .text("直播")
                .attr("title", "直播 · " + info.segments + " 个切片 · 原清单大小 " + (sizeText || "-"));
            return;
        }
        const time = secToTime(info.duration);
        sizeEl.removeClass("hide").addClass("m3u8Duration")
            .text(time)
            .attr("title", i18n.duration + " " + time + " · " + info.segments + " 个切片 · 原清单大小 " + (sizeText || "-"));
        if (data.estEl && data.estEl.length && info.bandwidth && info.duration) {
            const bytes = info.bandwidth * info.duration / 8;
            if (bytes >= 1024 * 1024) {
                data.estEl.text("约 " + byteToSize(bytes))
                    .attr("title", "按码率估算，以实际合并结果为准")
                    .removeClass("hide");
            }
        }
    });
}