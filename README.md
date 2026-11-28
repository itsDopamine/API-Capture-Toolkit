# API Capture Toolkit

在浏览器中抓取接口请求，并在面板中筛选、去重、查看明细，最后导出为 Postman v2.1、HAR 1.2、原始 JSON 或 cURL 命令。

项目提供两种运行形态，共用同一套核心代码：

- **Chrome/Edge DevTools 扩展（Manifest V3）**：通过 DevTools 网络事件抓取请求。
- **用户脚本**：供 Tampermonkey / ScriptCat 使用，直接 Hook 页面中的 `fetch`、`XMLHttpRequest` 和 `sendBeacon`，以悬浮面板展示。

## 功能

- 抓取请求方法、URL、请求/响应头、请求体、响应体、状态码与耗时。
- 默认只显示 `fetch` / `XHR`，可切换为包含静态资源；油猴形态下静态资源只记录元信息。
- 按主域名或完整域名多选过滤，支持 URL 关键字过滤和请求勾选。
- 指纹去重：方法 + 规范化 URL + 请求体 + 语义请求头；忽略时间戳/随机数类参数与易变头，可关闭。
- Postman 导出按接口合并：数字、UUID 等路径段归一化为 `{id}`，并分析参数出现频次、取值与可选性，附带响应示例。
- 默认剔除 `Cookie`、`Set-Cookie`、`Authorization` 等敏感头及逐跳头；需要时勾选“携带 Cookie/Auth”即可保留。
- 请求详情侧栏：概览、请求头、Payload、响应头、响应体，并可单条复制 cURL 或原始 JSON。
- 支持暂停/继续监听、清空记录；单实例最多保留 1000 条记录，超出后淘汰最旧记录。

## 安装与使用

### DevTools 扩展

1. 下载或克隆本仓库。
2. 在 Chrome/Edge 打开 `chrome://extensions`，开启“开发者模式”，选择“加载已解压的扩展程序”，指向仓库根目录。
3. 打开目标网页，按 F12 打开 DevTools，切换到 **API Capture** 面板。
4. 抓取记录按标签页存储在 `chrome.storage.local`；只有面板打开后发出的请求会被监听。

### 用户脚本

需要 Node.js 18+ 与 npm。仓库已忽略 `dist/`，需先构建：

```bash
npm install   # 项目无 npm 依赖，此步可省略
npm run build
```

将生成的 `dist/api-capture.user.js` 导入 Tampermonkey 或 ScriptCat。脚本匹配 `*://*/*`、`@run-at document-start`、`@noframes`，只在顶层页面运行。

页面右侧会出现“API”悬浮球：

- 点击悬浮球展开面板；点击标题栏的 `−` 收起。
- 拖动标题栏移动面板，拖动右下角调整大小；位置和尺寸会持久化。
- 若 GM\_\* API 不可用，设置会自动回退到 `localStorage`。

## 面板操作

- **顶部工具栏**：暂停/继续监听、域名筛选（主域名/完整域名）、URL 关键字、包含静态资源、携带 Cookie/Auth、去重、导出格式、cURL 终端格式。
- **请求列表**：勾选参与导出/复制的请求；点击行查看详情。统计信息显示唯一数、合并数、总请求数和当前显示数。
- **导出**：按当前筛选与勾选生成文件；“复制 cURL”按 bash / cmd / PowerShell 语法复制命令。
- **清空**：需要二次确认，清除当前来源的全部抓取记录。

## 导出格式

| 格式          | 文件扩展名 | 说明                                                 |
| ------------- | ---------- | ---------------------------------------------------- |
| Postman v2.1  | `.json`    | 可按接口合并，附带操作标识、参数分析、描述与响应示例 |
| HAR 1.2       | `.har`     | 包含请求、响应与抓取元信息                           |
| 原始记录 JSON | `.json`    | 完整记录列表                                         |
| cURL 命令     | `.txt`     | 支持 bash、cmd、PowerShell 转义与续行                |

导出的文件名形如 `apicap-YYYYMMDD-HHmmss.<ext>`。相对 URL 会以当前页面地址为基准解析。

## 项目结构

```text
.
├── manifest.json              # MV3 扩展配置
├── devtools.html / devtools.js# DevTools 面板入口
├── panel.html                 # 扩展面板页面，按顺序加载核心模块
├── core/
│   ├── model.js               # HAR / 用户脚本记录归一化、域名与过滤
│   ├── dedupe.js              # 请求指纹与归一化
│   ├── store.js               # 内存存储、去重合并、环形淘汰、订阅
│   ├── converters.js          # Postman / cURL 转换、接口分组与参数分析
│   ├── formats.js             # 导出格式注册、文件快照
│   ├── ui.js                  # 通用面板 UI
│   └── ui.css                 # 面板样式（同时被用户脚本打包）
├── hosts/
│   ├── extension/adapter.js   # DevTools 抓包、按标签页持久化
│   └── userscript/adapter.js  # fetch/XHR/beacon Hook、悬浮面板
├── scripts/build-userscript.js# 将核心代码、样式与适配器打包成用户脚本
├── dist/                      # 构建产物（已忽略）
└── test/                      # node:test 单元测试
```

核心模块同时支持浏览器全局 `APICap` 命名空间和 CommonJS `require`，因此面板页面直接以 `<script>` 加载，测试与构建脚本则可在 Node.js 中使用。宿主适配器负责抓包来源、持久化、下载与剪贴板等平台能力。

## 开发

```bash
npm test          # 运行 test/ 下的 node:test 单元测试
npm run build     # 重新生成 dist/api-capture.user.js
```

项目没有第三方运行时依赖；核心逻辑为原生 JavaScript。

## 发版

版本号基线取 `package.json`、`manifest.json`、本地 Git tag 和**远端 Git tag**（`vX.Y.Z`）中的最大值。远端 tag 默认通过 `git ls-remote --tags origin` 实时读取，不需要先 `git fetch --tags`；读取失败时脚本直接报错，避免用过期本地状态发版。网络不可用时可显式加 `--offline` 跳过远端读取，此时不再保证与远端同步。

默认只同步版本号并重建产物，**不会**提交、打 tag、推送或发布：

```bash
npm run release:prepare              # 默认 patch：0.1.0 -> 0.1.1
npm run release:prepare -- minor     # 0.1.0 -> 0.2.0
npm run release:prepare -- major     # 0.1.0 -> 1.0.0
npm run release:prepare -- 0.2.0     # 直接指定版本，必须高于基线
npm run release:prepare -- --dry-run # 只预览，不写文件
npm run release:prepare -- --force 0.1.0 # 强制写回旧版本
npm run release:prepare -- --offline # 不读远端 tag，仅用本地状态
```

脚本会更新以下位置，并重新生成 `dist/api-capture.user.js`：

- `manifest.json` 的 `version`
- `package.json` 的 `version`
- `core/formats.js` 中 HAR 导出器的 `creator.version`
- `scripts/build-userscript.js` 中的 `@version`

要一键完成后续发布，显式加 `--publish`；默认不做这些操作：

```bash
npm run release:publish              # 等价于 release:prepare --publish
npm run release:publish -- minor
npm run release:publish -- --dry-run # 预览全流程，不实际执行
```

`--publish` 的前置条件：

- 工作区不能有与发版无关的未提交改动
- `origin` 指向 GitHub 仓库
- 配置 GitHub Token（需要仓库写入权限）。仓库根目录有模板 `.release.example.json`，复制为 `.release.json` 并填入真实 Token：

```powershell
Copy-Item .release.example.json .release.json
```

```json
{
  "githubToken": "github_pat_xxx"
}
```

该文件已加入 `.gitignore`，不会被提交；键名也支持 `token`。脚本会拒绝已被 Git 跟踪的 `.release.json`，防止 Token 泄露。若需临时覆盖（例如 CI），仍可设置 `GITHUB_TOKEN` 或 `GH_TOKEN` 环境变量，它们优先于配置文件：

```powershell
$env:GITHUB_TOKEN = "你的 Token"
```

`--publish` 会依次执行：运行 `npm test` → 提交版本文件 → 打 `vX.Y.Z` tag → 推送提交与 tag → 用 `git archive` 生成 `apicap-extension-X.Y.Z.zip` → 创建 GitHub Release 并上传 ZIP。

## 注意事项

- 敏感信息默认从导出中剔除。勾选“携带 Cookie/Auth”会保留凭据，导出文件请妥善保管。
- 扩展抓取响应体依赖 DevTools 的 `getContent`；回调超时（2 秒）时会写入不含响应体的记录。
- 用户脚本只 Hook 顶层页面的网络 API，不覆盖 Service Worker 等独立上下文；跨域响应的可读内容仍受浏览器同源策略限制。
- 去重会合并“除时间戳、随机数等参数外完全相同”的请求；需要逐条查看时可关闭去重。

## 参考项目

- [jahnsoncade/apicatch](https://github.com/jahnsoncade/apicatch)
- [krishnaborude/api_capture_pro](https://github.com/krishnaborude/api_capture_pro)
