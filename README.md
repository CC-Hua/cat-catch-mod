# 猫抓自用版（cat-catch-mod）

基于 [xifangczy/cat-catch](https://github.com/xifangczy/cat-catch) **2.7.4** 修改的非官方自用版，按 GPL-3.0 发布。原项目版权归原作者所有；本仓库只包含改版源码和更新配置。

- 当前版本：`2.7.4.7`（展示名 `2.7.4-07`）
- 扩展名称：猫抓自用版
- 许可证：GPL-3.0，见 [LICENSE](LICENSE)

## 主要改动

- popup 改为 Video DownloadHelper 风格卡片：118×66 缩略图、清晰度 / 大小 / AES chip、首选功能按钮和二级菜单。
- 同一视频的多条 HLS 线路按 content id / 标题 + 时长合并，CCTV 的 `main/450/850/1200/2000` 只显示一张卡。
- 卡片缩略图默认截取页面视频的当前画面，不再固定使用首帧或优先使用页面封面。
- 保留原版 11 项底栏：在线合并、下载、复制、反选、筛选、清空、深度搜索、缓存捕捉、更多功能、暂停、弹出。
- CCTV 等私有加密 HLS 站点不启动 hls.js，改为页面封面 + “在网页中播放”，避免绿色花屏。
- 工具栏角标与 popup 合并后的可见卡片数保持一致。
- 提供 Chromium（Chrome / Edge）和 Firefox 两套清单。
- Firefox 下仅在启用剪贴板功能并授权后才读取剪贴板，避免每次点击功能键弹出“粘贴”按钮。
- 预览改为点击卡片左侧缩略图触发；操作菜单改为紧凑下拉菜单，不再遮挡整个卡片列表。
- 新增“链接解析”：支持粘贴抖音分享文本、视频 / 音频直链或普通网页链接，解析后生成可直接预览和下载的媒体卡片（`js/link-parser.js`）。
- 调用 / 下载确认框支持按引号（`"..."` / `“...”`）分栏显示：每个引号内参数单独一栏，隐藏每栏引号标识；引号内容为空时自动隐藏该栏，“编辑完整文本”位于参数栏上方，仅完整文本编辑中保留原引号；栏距紧凑，长内容超过 240px 后内部滚动。
- 新增 `js/msg-guard.js`：统一包裹 `sendMessage`，读掉 `lastError`、给 Promise 补 `catch`，消除扩展重载后 "Receiving end does not exist" 的报错噪声。
- 「更多功能」→「功能入口」6 个按钮一行排布；`homepage_url` 指向本仓库。

## v2.7.4.7 更新说明

1. 引号内容为空时（如 `""` / `“”`）自动隐藏该栏，不再显示空白参数栏；编辑清空后失焦也会自动隐藏。
2. “编辑完整文本”按钮移至确认框上方，与“收起完整文本”位置一致。
3. 完整文本仍保留空引号原文；继续保留引号分栏、隐藏栏内引号、紧凑行距和 240px 内部滚动。

## v2.7.4.6 更新说明

1. 优化调用 / 下载确认窗口的文本展示：以引号（`"..."` / `“...”`）为分割点，每个引号内的参数单独显示为一栏。
2. 每一栏隐藏引号标识，仅保留参数内容；引号仅在“编辑完整文本”中显示。
3. 收紧每一栏的行距、内边距和栏间距，减少长参数列表占用的高度。
4. 保留单栏直接编辑、完整文本编辑切换，以及长内容超过 240px 后的内部滚动。

## v2.7.4.5 更新说明

1. 新增“链接解析”：支持粘贴抖音分享文本、视频 / 音频直链或普通网页链接，解析后生成可直接预览和下载的媒体卡片。
2. 优化卡片缩略图：直接截取页面上视频的当前画面，不再固定使用首帧或优先使用页面封面。
3. 优化调用 / 下载确认框：文本框支持编辑时随内容自动增高，超过上限后显示内部滚动条，修复长内容被截断的问题。
4. 移除扩展清单中的 `update_url` 字段，提升商店校验兼容性。

## 目录

- `manifest.json`：Chrome / Edge 使用的 Chromium MV3 清单。
- `manifest.firefox.json`：Firefox 自托管更新版清单（`background.scripts`、无 `side_panel`、带 `browser_specific_settings.gecko.update_url`）。
- `manifest.firefox-amo.json`：Firefox AMO 上架版清单，去掉 `gecko.update_url`（AMO 会拒绝带 `update_url` 的包），其余与自托管版一致。
- `updates.xml`：Chrome / Edge 自托管更新清单。
- `updates.json`：Firefox 自托管更新清单。
- 其余 HTML / CSS / JS / `_locales` / `img` 为扩展源码。

## 本地加载

### Chrome / Edge

1. 打开 `chrome://extensions` 或 `edge://extensions`。
2. 打开开发者模式。
3. 点“加载已解压的扩展”，选择本仓库目录。
4. 如果之前装过同目录的旧版本，点“重新加载”。

### Firefox

1. 打开 `about:debugging#/runtime/this-firefox`。
2. 点“临时载入附加组件”，选择本仓库的 `manifest.firefox.json`。
3. 临时载入只在当前 Firefox 会话有效；要长期安装，需要把 Firefox 包提交到 AMO 签名，或使用 Firefox Developer Edition / Nightly 的未签名附加组件设置。

## 更新地址

Chromium 清单中的字段：

``json
"update_url": "https://raw.githubusercontent.com/CC-Hua/cat-catch-mod/main/updates.xml"
``

Firefox 清单中的字段：

``json
"browser_specific_settings": {
  "gecko": {
    "update_url": "https://raw.githubusercontent.com/CC-Hua/cat-catch-mod/main/updates.json"
  }
}
``

更新清单默认指向本仓库 Releases 中的：

- `cat-catch-mod.crx`（Chrome / Edge 自托管更新）
- `cat-catch-mod.xpi`（Firefox 更新）

本仓库只托管源码，不提交 CRX / XPI / PEM / ZIP 等二进制文件。要让自动更新真正生效，需要：

1. 用固定的扩展私钥打包 CRX；`updates.xml` 里的 `appid` 必须与该 CRX 的扩展 ID 一致。当前占位 ID 为 `nhogcckdlimknakakhmfhfjgfdkanofg`。
2. 把 CRX / XPI 作为 GitHub Release 资产上传，文件名与更新清单一致。
3. Firefox 的 XPI 需要先通过 AMO 签名；未签名 XPI 在正式版 Firefox 中不能长期安装。上传 AMO 时使用 `manifest.firefox-amo.json`，因为 AMO 会拒绝清单里的 `update_url`。
4. Edge 会拦截非商店来源的 CRX；Edge 用户仍建议用“加载解压缩的扩展”，此时浏览器不会使用 `update_url` 自动更新。

Chrome / Edge 商店版本会忽略 `update_url`，商店更新由商店自己管理；这个字段主要面向自托管 CRX。

## 构建说明

源码根目录就是扩展根目录。Chromium 包直接使用 `manifest.json`；Firefox 包使用 `manifest.firefox.json`，并需要：

- 把 `background` 改为 `scripts` 数组；
- 移除 `side_panel` 和 `sidePanel` 权限；
- 移除 `minimum_chrome_version`、`version_name`；
- 设置 `incognito: spanning`；
- 保留 `browser_specific_settings.gecko.id`、`update_url` 和 `data_collection_permissions`。

## 说明

- 这是个人修改版，不是 cat-catch 官方发布，也不代表原作者对改动的认可。
- 原项目地址：<https://github.com/xifangczy/cat-catch>
- 改版源码：<https://github.com/CC-Hua/cat-catch-mod>