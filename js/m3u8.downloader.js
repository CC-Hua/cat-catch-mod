class Downloader {
    MAX_RETRIES = 3; // 最大重试次数
    constructor(fragments = [], thread = 6) {
        this.fragments = fragments;      // 切片列表
        this.allFragments = fragments;   // 储存所有原始切片列表
        this.thread = thread;            // 线程数
        this.parallelDownload = false;   // 单文件多连接 Range 下载（猫抓下载器开启）
        this.parallelConnections = 6;    // 单文件并行连接数
        this.events = {};                // events
        this.pipeline = [];              // 数据处理管线
        this.autoRetry = false;          // 默认不会自动重试
        this.init();
    }
    /**
     * 初始化所有变量
     */
    init() {
        this.index = 0;                  // 当前任务索引
        this.buffer = [];                // 储存的buffer
        this.state = 'waiting';          // 下载器状态 waiting running done abort
        this.success = 0;                // 成功下载数量
        this.errorIndexes = new Set();      // 下载错误的列表
        this.buffersize = 0;             // 已下载buffer大小
        this.duration = 0;               // 已下载时长
        this.pushIndex = 0;              // 推送顺序下载索引
        this.controller = [];            // 储存中断控制器
        this.running = 0;                // 正在下载数量
    }
    /**
     * 设置监听
     * @param {string} eventName 监听名
     * @param {Function} callBack 
     */
    on(eventName, callBack) {
        if (this.events[eventName]) {
            this.events[eventName].push(callBack);
        } else {
            this.events[eventName] = [callBack];
        }
    }
    /**
     * 触发监听器
     * @param {string} eventName 监听名
     * @param  {...any} args 
     */
    emit(eventName, ...args) {
        if (this.events[eventName]) {
            this.events[eventName].forEach(callBack => {
                callBack(...args);
            });
        }
    }
    /**
     * 移除监听器
     * @param {string} eventName 监听名
     * @param {Function} callBack 回调函数（可选，若不传则移除所有该事件的监听器）
     */
    off(eventName, callBack) {
        if (!this.events[eventName]) return;
        if (callBack) {
            this.events[eventName] = this.events[eventName].filter(cb => cb !== callBack);
        } else {
            delete this.events[eventName];
        }
    }
    /**
     * 注册一个处理步骤
     * @param {Function} fn      处理函数 (buffer, fragment) => buffer
     * @param {string}   name    步骤名称（可选，用于触发 pipe:name 事件）
     * @returns {Downloader}     返回自身，支持链式调用
     */
    use(fn, name = '') {
        this.pipeline.push({ fn, name });
        return this;
    }
    /**
     * 移除某个处理步骤
     * @param {string|Function} target  步骤名称或函数引用
     */
    removeProcessor(target) {
        if (typeof target === 'string') {
            this.pipeline = this.pipeline.filter(p => p.name !== target);
        } else {
            this.pipeline = this.pipeline.filter(p => p.fn !== target);
        }
    }
    /**
     * 检查是否有某个步骤存在
     * @param {string}   name 步骤名称
     */
    findPipeline(name) {
        return this.pipeline.some(p => p.name === name);
    }
    /**
     * 停止下载 没有目标 停止所有线程
     * @param {number} index 停止下载目标
     */
    stop(index = undefined) {
        if (index !== undefined) {
            this.controller[index] && this.controller[index]?.abort();
            return;
        }
        this.controller.forEach(controller => { controller?.abort() });
        this.state = 'abort';
    }
    /**
     * 检查对象是否错误列表内
     * @param {object} fragment 切片对象
     * @returns {boolean}
     */
    isErrorItem(fragment) {
        return this.errorIndexes.has(fragment.index);
    }
    /**
     * 返回所有错误列表
     */
    get errorItem() {
        return [...this.errorIndexes].map(index => this.fragments[index]);
    }
    /**
     * 按照顺序推送buffer数据
     */
    sequentialPush() {
        if (!this.events["sequentialPush"]) { return; }
        for (; this.pushIndex < this.fragments.length; this.pushIndex++) {
            if (this.buffer[this.pushIndex]) {
                this.emit('sequentialPush', this.buffer[this.pushIndex]);
                delete this.buffer[this.pushIndex];
                continue;
            }
            break;
        }
    }
    /**
     * 限定下载范围
     * @param {number} start 下载范围 开始索引
     * @param {number} end 下载范围 结束索引
     * @returns {boolean}
     */
    range(start = 0, end = this.fragments.length) {
        if (start > end) {
            this.emit('error', 'start > end');
            return false;
        }
        if (end > this.fragments.length) {
            this.emit('error', 'end > total');
            return false;
        }
        if (start >= this.fragments.length) {
            this.emit('error', 'start >= total');
            return false;
        }
        if (start != 0 || end != this.fragments.length) {
            this.fragments = this.fragments.slice(start, end);
            // 更改过下载范围 重新设定index
            this.fragments.forEach((fragment, index) => {
                fragment.index = index;
            });
        }
        // 总数为空 抛出错误
        if (this.fragments.length == 0) {
            this.emit('error', 'List is empty');
            return false;
        }
        return true;
    }
    /**
     * 获取切片总数量
     * @returns {number}
     */
    get total() {
        return this.fragments.length;
    }
    /**
     * 获取切片总时间
     * @returns {number}
     */
    get totalDuration() {
        return this.fragments.reduce((total, fragment) => total + fragment.duration, 0);
    }
    /**
     * 切片对象数组的 setter getter
     */
    set fragments(fragments) {
        // 增加index参数 为多线程异步下载 根据index属性顺序保存
        this._fragments = fragments.map((fragment, index) => ({ ...fragment, index }));
    }
    get fragments() {
        return this._fragments;
    }
    /**
     * 获取 #EXT-X-MAP 标签的文件url
     * @returns {string}
     */
    get mapTag() {
        if (this.fragments.length && this.fragments[0].initSegment?.url) {
            return this.fragments[0].initSegment.url;
        }
        return "";
    }
    /**
     * 添加一条新资源
     * @param {Object} fragment
     */
    push(fragment) {
        fragment.index = this.fragments.length;
        this.fragments.push(fragment);
    }
    /**
     * 下载器 使用fetch下载文件
     * @param {object} fragment 重新下载的对象
     */
    downloader(fragment = null) {
        if (this.state === 'abort') { return; }
        // 是否直接下载对象
        const directDownload = fragment !== null;

        // 非直接下载对象 从this.fragments获取下一条资源 若不存在跳出
        if (!directDownload && !this.fragments[this.index]) { return; }

        // fragment是数字 直接从this.fragments获取
        if (typeof fragment === 'number') {
            fragment = this.fragments[fragment];
        }

        // 不存在下载对象 从提取fragments
        fragment ??= this.fragments[this.index++];
        this.state = 'running';
        this.running++;

        // 资源已下载 跳过
        // if (this.buffer[fragment.index]) { return; }

        // 停止下载控制器
        const controller = new AbortController();
        this.controller[fragment.index] = controller;
        const options = { signal: controller.signal };

        // 下载前触发事件
        this.emit('start', fragment, options);

        // 存在byteRange 添加请求头
        if (fragment.byteRange && fragment.byteRange.length == 2) {
            options.headers = {
                ...options.headers,
                'Range': `bytes=${fragment.byteRange[0]}-${fragment.byteRange[1] - 1}`
            };
        }

        // 大文件优先多连接分段下载，失败/不支持 Range 时回退普通单连接
        // 流式下载同样走并行分块，按顺序写入 streamSaver writer
        const shouldParallel = this.parallelDownload && !fragment.byteRange && !fragment.retry && !fragment.initSegment;
        const request = shouldParallel
            ? this._downloadParallel(fragment, options, controller)
                .then(buffer => buffer === null ? this._fetchSingle(fragment, options) : buffer)
            : this._fetchSingle(fragment, options);

        // 开始下载
        request
            // 数据处理函数
            .then(async (buffer) => {
                this.emit('rawBuffer', buffer, fragment);
                for (const { fn, name } of this.pipeline) {
                    buffer = await fn(buffer, fragment);
                    this.emit(name ? `pipe:${name}` : 'processedBuffer', buffer, fragment);
                }
                return buffer;
            })
            .then(buffer => {
                // 储存解密/转码后的buffer
                this.buffer[fragment.index] = buffer;

                // 成功数+1 累计buffer大小和视频时长
                this.success++;
                this.buffersize += buffer.byteLength ?? buffer.size ?? 0;
                this.duration += fragment.duration ?? 0;

                // 下载对象来自错误列表 从错误列表内删除
                this.errorIndexes.delete(fragment.index);

                // 推送顺序下载
                this.sequentialPush();

                this.emit('completed', buffer, fragment);

                // 下载完成
                if (this.success == this.fragments.length) {
                    this.state = 'done';
                    this.emit('allCompleted', this.buffer, this.fragments);
                }
            }).catch((error) => {
                console.log(error);
                if (error.name == 'AbortError') {
                    this.emit('stop', fragment, error);
                    return;
                }
                if (this.autoRetry) {
                    fragment.retryCount = (fragment.retryCount || 0) + 1;
                    if (fragment.retryCount <= this.MAX_RETRIES) {
                        this.emit('retry', fragment, error);
                        // this.downloader(fragment);
                        // 延迟重试
                        setTimeout(() => this.downloader(fragment), 500 * fragment.retryCount);
                        return;
                    }
                }
                this.emit('downloadError', fragment, error);
                // 储存下载错误切片
                this.errorIndexes.add(fragment.index);
            }).finally(() => {
                if (this.controller[fragment.index] === controller) {
                    this.controller[fragment.index] = null;
                }
                this.running--;
                // 下载下一个切片
                if (!directDownload && this.index < this.fragments.length) {
                    this.downloader();
                }
            });
    }
    /**
     * 普通单连接下载
     * @param {object} fragment
     * @param {object} options fetch 参数
     * @returns {Promise<ArrayBuffer>}
     */
    _fetchSingle(fragment, options) {
        return fetch(fragment.url, options)
            .then(response => {
                if (!response.ok) {
                    throw new Error(response.status, { cause: 'HTTPError' });
                }
                const reader = response.body?.getReader();
                if (!reader) {
                    throw new Error('Response body is not readable', { cause: 'EmptyBody' });
                }
                const contentLength = parseInt(response.headers.get('content-length')) || 0;
                fragment.contentType = response.headers.get('content-type') ?? 'null';
                let receivedLength = 0;
                const chunks = [];
                const pump = async () => {
                    while (true) {
                        const { value, done } = await reader.read();
                        if (done) { break; }

                        // 流式下载
                        fragment.fileStream ? fragment.fileStream.write(new Uint8Array(value)) : chunks.push(value);

                        receivedLength += value.length;
                        this.emit('itemProgress', fragment, false, receivedLength, contentLength, value);
                    }
                    if (fragment.fileStream) {
                        return new ArrayBuffer();
                    }
                    const allChunks = new Uint8Array(receivedLength);
                    let position = 0;
                    for (const chunk of chunks) {
                        allChunks.set(chunk, position);
                        position += chunk.length;
                    }
                    this.emit('itemProgress', fragment, true);
                    return allChunks.buffer;
                }
                return pump();
            });
    }
    /**
     * 流式下载的多连接 Range 并行实现：
     * 多个连接并发读取固定大小分块，按文件顺序写入 streamSaver writer，
     * 既利用多连接提速，又避免边下边存模式因 writer 顺序要求退化成单连接。
     * @param {object} fragment
     * @param {WritableStreamDefaultWriter} writer
     * @param {object} options fetch 参数
     * @param {AbortController} controller
     * @param {number} total 文件总长度
     * @param {number} connections 并发连接数
     * @param {object} baseHeaders 基础请求头
     * @returns {Promise<ArrayBuffer|null>}
     */
    async _downloadParallelStream(fragment, writer, options, controller, total, connections, baseHeaders) {
        const MIN_CHUNK_SIZE = 2 * 1024 * 1024;
        const MAX_CHUNK_SIZE = 8 * 1024 * 1024;
        const chunkSize = Math.min(MAX_CHUNK_SIZE, Math.max(MIN_CHUNK_SIZE, Math.ceil(total / Math.max(1, connections * 4))));
        const chunks = [];
        for (let start = 0; start < total; start += chunkSize) {
            chunks.push({ start, end: Math.min(total - 1, start + chunkSize - 1) });
        }
        const maxBuffered = chunkSize * Math.max(2, connections);
        const pending = new Map();
        const waiters = [];
        const partControllers = new Set();
        let nextIndex = 0;
        let nextWriteIndex = 0;
        let bufferedBytes = 0;
        let receivedLength = 0;
        let contentTypeSet = false;
        let firstError = null;
        let writeError = null;
        let stopped = false;
        let writeChain = Promise.resolve();

        const wakeWaiters = () => {
            while (waiters.length) {
                const resolve = waiters.shift();
                resolve();
            }
        };
        const abortParts = () => {
            partControllers.forEach(item => {
                try { item.abort(); } catch (error) { /* ignore */ }
            });
        };
        const stop = () => {
            if (stopped) { return; }
            stopped = true;
            abortParts();
            wakeWaiters();
        };
        const onParentAbort = () => stop();
        controller.signal.addEventListener('abort', onParentAbort, { once: true });

        const flushWrites = () => {
            while (pending.has(nextWriteIndex)) {
                const chunk = pending.get(nextWriteIndex);
                pending.delete(nextWriteIndex);
                bufferedBytes -= chunk.length;
                nextWriteIndex++;
                writeChain = writeChain.then(async () => {
                    if (writeError) { return; }
                    try {
                        await writer.write(chunk);
                        receivedLength += chunk.length;
                        this.emit('itemProgress', fragment, false, receivedLength, total, chunk);
                    } catch (error) {
                        writeError = error;
                        stop();
                        throw error;
                    }
                }).catch(error => {
                    if (!writeError) { writeError = error; }
                    stop();
                });
            }
            if (bufferedBytes < maxBuffered) { wakeWaiters(); }
        };

        const waitBuffer = async () => {
            while (!stopped && bufferedBytes >= maxBuffered) {
                await new Promise(resolve => waiters.push(resolve));
            }
        };

        const worker = async () => {
            try {
                while (!stopped) {
                    if (controller.signal.aborted) {
                        throw new DOMException('The operation was aborted.', 'AbortError');
                    }
                    await waitBuffer();
                    if (stopped) { return; }
                    const index = nextIndex++;
                    if (index >= chunks.length) { return; }
                    const range = chunks[index];
                    const partController = new AbortController();
                    partControllers.add(partController);
                    try {
                        const response = await fetch(fragment.url, {
                            ...options,
                            signal: partController.signal,
                            headers: {
                                ...baseHeaders,
                                'Range': `bytes=${range.start}-${range.end}`
                            }
                        });
                        if (!response.ok) {
                            throw new Error(response.status, { cause: 'HTTPError' });
                        }
                        if (response.status !== 206) {
                            try { await response.body?.cancel(); } catch (error) { /* ignore */ }
                            const error = new Error('RangeUnsupported', { cause: 'RangeUnsupported' });
                            error.code = 'RangeUnsupported';
                            throw error;
                        }
                        if (!contentTypeSet) {
                            fragment.contentType = response.headers.get('content-type') ?? 'null';
                            contentTypeSet = true;
                        }
                        const reader = response.body?.getReader();
                        if (!reader) {
                            throw new Error('Response body is not readable', { cause: 'EmptyBody' });
                        }
                        const partLength = range.end - range.start + 1;
                        const partBuffer = new Uint8Array(partLength);
                        let offset = 0;
                        while (offset < partLength) {
                            const { value, done } = await reader.read();
                            if (done) { break; }
                            if (!value || !value.length) { continue; }
                            const remaining = partLength - offset;
                            const writeLength = Math.min(value.length, remaining);
                            partBuffer.set(writeLength === value.length ? value : value.subarray(0, writeLength), offset);
                            offset += writeLength;
                        }
                        if (offset < partLength) {
                            throw new Error('Incomplete range', { cause: 'IncompleteRange' });
                        }
                        if (stopped) { return; }
                        pending.set(index, partBuffer);
                        bufferedBytes += partBuffer.length;
                        flushWrites();
                    } finally {
                        partControllers.delete(partController);
                    }
                }
            } catch (error) {
                if (!firstError) { firstError = error; }
                stop();
            }
        };

        try {
            if (controller.signal.aborted) {
                throw new DOMException('The operation was aborted.', 'AbortError');
            }
            await Promise.all(Array.from({ length: Math.max(2, connections) }, () => worker()));
            await writeChain;
            if (writeError) { throw writeError; }
            if (controller.signal.aborted) {
                throw new DOMException('The operation was aborted.', 'AbortError');
            }
            if (firstError) { throw firstError; }
            if (nextWriteIndex !== chunks.length || receivedLength !== total) {
                throw new Error('Incomplete range', { cause: 'IncompleteRange' });
            }
            this.emit('itemProgress', fragment, true);
            return new ArrayBuffer(0);
        } catch (error) {
            stop();
            if (controller.signal.aborted) {
                throw new DOMException('The operation was aborted.', 'AbortError');
            }
            if (error && error.code === 'RangeUnsupported' && receivedLength === 0) {
                return null;
            }
            throw error;
        } finally {
            controller.signal.removeEventListener('abort', onParentAbort);
            stop();
        }
    }
    /**
     * 多连接 Range 并行下载大文件
     * 服务器不支持 Range 时返回 null，由调用方回退单连接下载。
     * @param {object} fragment
     * @param {object} options fetch 参数
     * @param {AbortController} controller
     * @returns {Promise<ArrayBuffer|null>}
     */
    _downloadParallel(fragment, options, controller) {
        const baseHeaders = { ...(options.headers || {}) };
        const streamWriter = fragment.fileStream;
        // 用 1KB 范围探测总长度和 Range 支持；部分 CDN 会对 bytes=0-0 返回 403
        const probeOptions = {
            ...options,
            headers: { ...baseHeaders, 'Range': 'bytes=0-1023' }
        };
        return fetch(fragment.url, probeOptions).then(async response => {
            if (!response.ok && response.status !== 206) {
                throw new Error(response.status, { cause: 'HTTPError' });
            }
            try { await response.body?.cancel(); } catch (error) { /* ignore */ }
            if (response.status !== 206) { return null; }
            const rangeHeader = response.headers.get('content-range') || '';
            const match = /bytes\s+0-\d+\/(\d+)/i.exec(rangeHeader);
            const total = match ? parseInt(match[1], 10) : 0;
            // 小于 4MB 的文件单连接即可
            const MIN_PARALLEL_SIZE = 4 * 1024 * 1024;
            if (!total || total < MIN_PARALLEL_SIZE) { return null; }

            const maxConnections = Math.max(2, parseInt(this.parallelConnections, 10) || 6);
            const connections = Math.min(maxConnections, Math.max(2, Math.ceil(total / MIN_PARALLEL_SIZE)));
            if (streamWriter) {
                return this._downloadParallelStream(fragment, streamWriter, options, controller, total, connections, baseHeaders);
            }
            const partSize = Math.ceil(total / connections);
            const ranges = [];
            for (let start = 0; start < total; start += partSize) {
                ranges.push({ start, end: Math.min(total - 1, start + partSize - 1) });
            }

            const partControllers = [];
            const abortParts = () => {
                partControllers.forEach(item => {
                    try { item.abort(); } catch (error) { /* ignore */ }
                });
            };
            const onParentAbort = () => abortParts();
            if (controller.signal.aborted) {
                throw new DOMException('The operation was aborted.', 'AbortError');
            }
            controller.signal.addEventListener('abort', onParentAbort, { once: true });

            let receivedLength = 0;
            let contentTypeSet = false;
            const chunks = new Array(ranges.length);
            const tasks = ranges.map((range, partIndex) => {
                const partController = new AbortController();
                partControllers.push(partController);
                const partOptions = {
                    ...options,
                    signal: partController.signal,
                    headers: {
                        ...baseHeaders,
                        'Range': `bytes=${range.start}-${range.end}`
                    }
                };
                return fetch(fragment.url, partOptions).then(async response => {
                    if (!response.ok) {
                        throw new Error(response.status, { cause: 'HTTPError' });
                    }
                    if (response.status !== 206) {
                        try { await response.body?.cancel(); } catch (error) { /* ignore */ }
                        const error = new Error('RangeUnsupported', { cause: 'RangeUnsupported' });
                        error.code = 'RangeUnsupported';
                        throw error;
                    }
                    if (!contentTypeSet) {
                        fragment.contentType = response.headers.get('content-type') ?? 'null';
                        contentTypeSet = true;
                    }
                    const reader = response.body?.getReader();
                    if (!reader) {
                        throw new Error('Response body is not readable', { cause: 'EmptyBody' });
                    }
                    const partLength = range.end - range.start + 1;
                    const partBuffer = new Uint8Array(partLength);
                    let offset = 0;
                    while (offset < partLength) {
                        const { value, done } = await reader.read();
                        if (done) { break; }
                        if (!value || !value.length) { continue; }
                        const remaining = partLength - offset;
                        const writeLength = Math.min(value.length, remaining);
                        partBuffer.set(writeLength === value.length ? value : value.subarray(0, writeLength), offset);
                        offset += writeLength;
                        receivedLength += writeLength;
                        this.emit('itemProgress', fragment, false, receivedLength, total, value);
                    }
                    if (offset < partLength) {
                        throw new Error('Incomplete range', { cause: 'IncompleteRange' });
                    }
                    chunks[partIndex] = partBuffer;
                    return partBuffer;
                });
            });

            return Promise.all(tasks).then(() => {
                controller.signal.removeEventListener('abort', onParentAbort);
                let position = 0;
                for (const chunk of chunks) {
                    position += chunk.length;
                }
                if (position !== total) {
                    throw new Error('Incomplete range', { cause: 'IncompleteRange' });
                }
                this.emit('itemProgress', fragment, true);
                // 直接用各分块构造 Blob，省去合并整文件拷贝与二次 Blob 复制，加快交给浏览器保存
                const blobType = fragment.contentType && fragment.contentType !== 'null' ? fragment.contentType : '';
                return new Blob(chunks, { type: blobType });
            }).catch(error => {
                controller.signal.removeEventListener('abort', onParentAbort);
                abortParts();
                // 服务器忽略 Range 时回退普通下载；用户主动停止的 AbortError 继续抛出
                if (error && error.code === 'RangeUnsupported' && !controller.signal.aborted) {
                    return null;
                }
                throw error;
            });
        });
    }
    /**
     * 开始下载 准备数据 调用下载器
     * @param {number} start 下载范围 开始索引
     * @param {number} end 下载范围 结束索引
     */
    start(start = 0, end = this.fragments.length) {
        // 检查下载器状态
        if (this.state == 'running') {
            this.emit('error', 'state running');
            return;
        }
        // 从下载范围内 切出需要下载的部分
        if (!this.range(start, end)) {
            return;
        }
        // 初始化变量
        this.init();
        // 开始下载 多少线程开启多少个下载器
        for (let i = 0; i < this.thread && i < this.fragments.length; i++) {
            this.downloader();
        }
    }
    /**
     * 销毁 初始化所有变量
     */
    destroy() {
        this.stop();
        this._fragments = [];
        this.allFragments = [];
        this.thread = 6;
        this.events = {};
        this.pipeline = [];
        this.init();
    }
}