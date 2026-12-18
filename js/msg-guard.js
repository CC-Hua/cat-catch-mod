/**
 * 消息通道降噪
 * ------------------------------------------------------------------
 * 扩展更新/重载后，已经打开的页面里的旧内容脚本会立即失效，
 * 此时 popup、后台、预览页再向它 sendMessage 必然失败并抛出：
 *   Could not establish connection. Receiving end does not exist.
 * 这类失败属于"页面还没刷新"的预期情况，不应该被记录成扩展错误。
 *
 * 这里统一包一层：走 callback 的调用先读一次 chrome.runtime.lastError，
 * 走 Promise 的调用补一个 catch，调用方的返回值与回调行为完全不变。
 */
(function () {
  if (typeof chrome === "undefined" || !chrome.runtime) { return; }
  const swallow = function () { void chrome.runtime.lastError; };
  const patch = function (api, name) {
    if (!api) { return; }
    let original;
    try { original = api[name]; } catch (e) { return; }
    if (typeof original !== "function" || original.__ccGuarded) { return; }
    const wrapped = function () {
      const args = Array.prototype.slice.call(arguments);
      const last = args[args.length - 1];
      if (typeof last === "function") {
        args[args.length - 1] = function () { swallow(); return last.apply(this, arguments); };
      }
      let ret;
      try { ret = original.apply(api, args); } catch (e) { return undefined; }
      if (typeof last !== "function" && ret && typeof ret.then === "function") {
        ret.catch(swallow);
      }
      return ret;
    };
    wrapped.__ccGuarded = true;
    try {
      api[name] = wrapped;
    } catch (e) {
      try {
        Object.defineProperty(api, name, { value: wrapped, configurable: true, writable: true });
      } catch (err) { /* 只读实现，忽略 */ }
    }
  };
  patch(chrome.runtime, "sendMessage");
  patch(chrome.tabs, "sendMessage");
})();