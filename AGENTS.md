# Duck Score Motion（独立网页版）— 交接说明

纯前端应用：React + alphaTab 的曲谱播放器与动态曲谱视频工作台。产物 `dist/` 是静态目录，
浏览器直接跑。自包含，不依赖上级仓库。

> 本文件已按**这台机器**的实测情况改写（2026-11-14）。环境和验证结论都带日期，
> 换机器 / 升级 Node、浏览器后要重新核对，不要当成普适事实。

## 本机环境（实测）

| 项 | 实测值 | 备注 |
|---|---|---|
| 系统 | Windows 10 IoT 企业版 LTSC 10.0.19044 | 不是 Win11；`pwsh` 与 `cmd` 都可 |
| Shell | PowerShell 7.7.0 (Core) | DSH 的 shell 工具落在这里 |
| Node / npm | v22.23.2 / 10.9.8 | `engines` 要求 `>=18`，CI 用 Node 22 |
| git | 2.55.0.windows.3 | 默认 schannel，见下面「拉取仓库」 |
| 浏览器 | Edge 157.0.4341.46 | **唯一 Chromium**，本机没装 Chrome |
| 其它浏览器 | Firefox 已安装 | 未实测其 WebCodecs；导出按 Edge 验 |
| 代理 | `http://127.0.0.1:7890` | 只有访问 GitHub 时需要；npm 走默认源，不必代理 |
| 服务端口 | 4173 空闲 | 本机无 4173 / 4443 占用 |
| 证书目录 | `certs/` 不存在 | 该目录被 gitignore，LAN HTTPS 得自己生成 |
| CPU / 内存 | Ryzen 7 5800H / 16 GB | `navigator.hardwareConcurrency = 16` |

## 运行

PowerShell 下这样跑（`README.md` 里的 `PORT=5173 npm start` 是 bash 语法，在 PowerShell 里**不生效**）：

```powershell
npm install
npm start                        # 构建 + 起服务 → http://127.0.0.1:4173/
$env:PORT=5173; npm start        # 换端口（PowerShell 用 $env:，不是前缀赋值）
$env:HOST='0.0.0.0'; npm start    # 给局域网看
npm run typecheck                # tsc --noEmit
npm run build                    # 只构建到 dist/
npm run serve                    # 只起服务（需先 build）
```

实测：`typecheck` 0 错；`build` 约 0.3 s，`dist/` 22 个文件 / 15.1 MB（其中 `app.js.map`
6.5 MB、`alphaTab.core.mjs` 2.5 MB 部署时会被裁掉，裁完 19 个文件 / 6.1 MB）。

必须走 http(s)，不能 `file://`（worker / fetch 会被拦）。导出依赖 WebCodecs → **Edge**。

### LAN / HTTPS（需要时）

`serve.mjs` 只在 `TLS_PORT>0` 且 `certs/dev-cert.pem` + `certs/dev-key.pem` 都存在时才起
HTTPS 监听；本机没有这两个文件，所以 `$env:TLS_PORT=4443` 只会打印
「TLS port requested but no certificate found」。要 LAN 测试先自己生成（仓库没有生成脚本）：

```powershell
New-Item -ItemType Directory -Force certs | Out-Null
openssl req -x509 -newkey rsa:2048 -nodes -days 365 `
  -keyout certs/dev-key.pem -out certs/dev-cert.pem -subj "/CN=duckscore-dev" `
  -addext "subjectAltName=IP:127.0.0.1,IP:<你的局域网IP>"
```

## 本机踩过的坑

1. **拉取仓库**：直连 `git clone` 会报 `schannel: AcquireCredentialsHandle failed:
   SEC_E_NO_CREDENTIALS`。本机可行的写法：

   ```powershell
   $env:HTTPS_PROXY='http://127.0.0.1:7890'; $env:HTTP_PROXY='http://127.0.0.1:7890'
   git -c http.sslBackend=openssl clone https://github.com/sanweiya/duckscore-motion.git .
   ```

2. **DSH 沙箱**：`workspace-write` 模式下 npm / esbuild 的子进程走命名管道，会被拒（`EPERM`）；
   而 npm 默认缓存 `%LOCALAPPDATA%\npm-cache` 在沙箱外，写入也会被拒。受限模式下的写法：

   ```powershell
   node "$(Split-Path (Get-Command node).Source)\node_modules\npm\bin\npm-cli.js" install --ignore-scripts --cache .\.npm-cache
   ```

   `--ignore-scripts` 不影响本仓库（esbuild 的平台二进制是可选依赖，直接可用）。
   当前 DSH 会话是 `danger-full-access`，普通 `npm ...` 可直接用；`.npm-cache/` 已进
   `.gitignore`，别提交。
3. **长驻进程不要接管道**：`node scripts/serve.mjs | Select-Object -First 5` 会把整条管道
   挂住（服务不退出）。起服务用后台任务，读日志用 `Start-Process -RedirectStandardOutput`。
4. **精确版本**：`package.json` 用 `^` 范围，`npm ci` 只吃 `package-lock.json`。改依赖后
   必须 `npm install` 并提交 lock，否则 CI 与本机版本会分叉。

## 已验证（2026-11-14，Edge headless + CDP 实测）

| 项目 | 结果 |
|---|---|
| `typecheck` / `build` / `serve` | 全绿 |
| `dist/` 资源 | `index.html` `app.js` `app.css` `app.js.map` `brand/*` `assets/alphaTab.{worker.js,mjs,core.mjs}` `assets/font/Bravura.woff2` `assets/soundfont/sonivox.sf2` 全部 200；`/nope.js`、`/../package.json` 正确 404/403 |
| 载入曲谱 | MusicXML 经真实 `<input type=file>` 导入 → alphaTab SVG 渲染（3 小节短谱 3 个 svg；300 小节 63 个），时长正确 |
| 播放 | 播放键与空格键都能推进时钟；`→` 快进 5 s；`Esc` 关侧栏 |
| 设置面板 | 6 组 / 18 个字段，侧栏无横向溢出（`scrollWidth == clientWidth`） |
| 工作台 | canvas 960×720（4:3）；明/暗主题切换生效；横向 / 页面 / 页面（单行）三种取景都重绘；快速开关 4 轮无报错、无 blob 泄漏 |
| 导出 | WebM / VP9 / 1440×1080@60 实际导出成功：489 KB，EBML 头 `1a45dfa3`，文件名 `曲名-分辨率-fps-日期.webm` |
| i18n | `?lang=zh` / `?lang=en` 都完整，无裸 key 漏出 |
| 本地存储 | `gp-score-player.layout.v1` / `.studio.v1` / `.export.v1` 三键都写入；玩家与工作台排版互不覆盖；存储写成非法 JSON 时回落默认值、不白屏 |
| 300 小节长谱 | 载入 0.71 s，工作台预览 1.09 s，JS 堆 29 → 36 MB，无异常 |
| 失败路径 | 喂垃圾 `.gp5` → 顶部错误条「无法加载该曲谱。」，之后可再次载入正常曲谱（不会卡死） |
| console | 无 error；只有 alphaTab `ScriptProcessorNode` 弃用警告和 canvas `willReadFrequently` 提示 |

**回归基线**：改完代码至少跑 `npm run typecheck` + `npm run build` + 上面「载入 / 播放 /
工作台 / 导出」四项。这四项目前手工就能验完（载入任意 `.gp5` 或 MusicXML）。

## 导出编解码（本机实测矩阵）

| 编码 | headless Edge | 带窗口 Edge |
|---|---|---|
| VP9 / VP8 | 支持 | 支持 |
| H.264 (`avc1.64002a` 等) | **不支持** | 支持 |
| Opus / AAC | 支持 | 支持 |

headless 没有 H.264 编码器（Media Foundation 不在 headless 进程里），所以**自动化测试里
不要断言 MP4/AVC 可用**；真实使用（带窗口 Edge）MP4 + H.264 没问题。导出对话框本来就会
逐个探测并禁用不支持的编码，探测失败时 MP4 会回退成 VP9-in-MP4。

## 没有自动化测试

仓库里没有测试框架。可用的自动化入口是代码里已有的 **`?debug=1` 钩子**：它在
`window.__gsp` 上暴露 `setStudio / setLayout / setNotation / setView / getStudio / getLayout`，
外加 `getApi()`（当前 `AlphaTabApi`）与 `getPlayback()`（音量/速度/节拍器/预备拍/循环的
UI 侧真值），用来断言播放器与工作台共享的那套传输状态。`?lang=zh|en` 切语言（`src/main.ts`）。

本次用的无损驱动方式（脚本留在系统临时目录，**没有入库**，可复现）：

1. 起服务后跑
   `msedge.exe --headless=new --disable-gpu --mute-audio --autoplay-policy=no-user-gesture-required --remote-debugging-port=9333 --user-data-dir=<临时目录> "http://127.0.0.1:4173/?debug=1&lang=zh"`
2. Node 22 自带全局 `WebSocket`，连 `http://127.0.0.1:9333/json/list` 里的 page target 就能发 CDP
   命令（不需要 puppeteer）。
3. 喂曲谱：`DOM.getDocument` → `DOM.querySelector('input[type=file]')` →
   `DOM.setFileInputFiles`（这会真的触发 change 事件）。
4. 取证据：`Page.captureScreenshot`，或 `canvas.getContext('2d').getImageData()` 数暗像素判断
   谱面画没画出来（本案 3 小节谱落在 960×720 画布上约 0.4% 暗像素；含量尺/长谱会到 1–2%）。

如果希望以后一条命令跑完冒烟测试，可以把它固化成 `scripts/smoke.mjs`（本次**没有**加，
需要你点头）。

## 协作约定

- **远端写操作逐项确认，不许推断**：`git push`（哪怕 1 个提交）、remote 配置、建仓、PR、
  tag/release、仓库设置（visibility/homepage/topics/Pages/secrets）、任何触发部署的操作，
  都要先问并得到「推送 / 发布 / 上线」这类明确答复。
  反例：用户说「修一下图标」「别在 README 写网址」≠「可以再推一次」。
- **用户可能攒批推送**：默认只本地提交，收尾报告「待推送 N 个提交 + 会触发几次部署」。
- 本地动作（改代码、typecheck、build、本地提交、起服务、跑测试）不需要逐次确认。

## 结构

| 路径 | 作用 |
|---|---|
| `core/` | 全部业务代码；**改之前先读 `core/AGENTS.md`** |
| `src/main.ts` | 外壳：React 绑定 / 语言 / 资源路径（唯一与宿主相关） |
| `brand/` | 图标与 logo（构建时拷到 `dist/brand/`），规格见 `brand/README.md` |
| `scripts/` | `build.mjs`（esbuild + 拷资源）、`serve.mjs`（静态服务 + 可选 HTTPS）、`static-server.cjs`（CLI 与 LAN 服务共用的处理逻辑） |
| `docs/` | 打包、部署等长文档 |
| `vendor/` | alphaTab worker/core、SMuFL 字体、Sonivox 音色库（**不要手工改**） |
| `.github/workflows/pages.yml` | GitHub Pages 构建与部署 |

## 全局不变式

- 预览与离线导出共用 `layoutVideoCanvas` / `paintVideoFrame`：视觉改动必须两边一致，
  只允许分辨率/帧率不同。
- alphaTab 的谱面署名必须保留可见（不删、不遮、不裁、不改渲染结果）；表头「Powered by alphaTab」
  是补充署名。两处实现细节，别当成 bug 去「修」：
  - 播放器里由 alphaTab 自己画，而它自带一条规则（`vendor/alphaTab.core.mjs` 的
    `ScoreLayout._resolveShowAttribution`）：**≤10 小节且 ≤2 音轨时不画署名**。短谱没署名是
    alphaTab 的行为。
  - 工作台/导出里，`core/video.ts:380-390` 只对工作台自己那个 `AlphaTabApi` 实例把内置署名
    渲染色 index 置 `-1`，改由 `paintVideoFrame`（`core/video.ts:1139`）画官方
    「Notation by ♪ alphaTab」图（上游已批准，CoderLine/alphaTab#3012）。**不要把这个 patch
    挪到共享原型上**，会波及主播放器。
- localStorage 三件套：`gp-score-player.layout.v1` / `.studio.v1` / `.export.v1`。
  **改 key 会丢用户设置**，要改就得写迁移。
- 站点名只有一处：`index.html` 的 `<title>` + `<meta name="description">`。
- 默认只做本地提交；推送 / 发布 / 改仓库设置都要逐项确认（见上）。
- `vendor/` 与 `brand/` 里的二进制资源按原样拷进 `dist/`，不要在 `build.mjs` 里做转换。

## 2026-11-14 修复记录

上一轮审查确认的问题，除下面「仍待确认」外都已修好，并且每条都有实测回归：

| 位置 | 修了什么 |
|---|---|
| `scripts/static-server.cjs` | 畸形 `Host` 头（如 `Host: [`）曾让 `new URL` 抛出 `ERR_INVALID_URL` 并**打死整个 dev server**；现在返回 400。`clientError` 的 400 分支原本是死代码（`headersSent()` 恒真，实测畸形请求全被 RST），改按 `err.code === 'ECONNRESET'` 判定；`server.on('error')` 会置 `process.exitCode = 1` 并 `close()`，端口被占用不再出现「进程活着但不服务」或静默退出 0。 |
| `scripts/serve.mjs` | 起服务前检查 `dist/` 是否存在、`PORT` 是否为合法整数；TLS 监听补了 `error` 处理（原先是未捕获事件，带栈崩）。 |
| `core/index.tsx` | ① `closeStudio` 归还工作台改过的 `masterVolume` / `playbackSpeed` / `metronomeVolume` / `countInVolume` / `isLooping`（bindApi 只在载入时应用一次）；② 渲染期 `api.error` 现在会 settle 状态，不再永久转圈 + 播放键禁用；③ 载入失败统一走 `failLoad()`，没谱时回到 `empty`（拖拽区/选择文件回来），有旧谱时保持 `ready`；④ `applyNotation` 改用 `track.index` 查找；⑤ `?debug=1` 增加 `getApi()` / `getPlayback()`。 |
| `core/offline-export.ts` | `synthesizeScoreAudio` 接受 `isCancelled`，取消对 MIDI 合成阶段生效；`VideoEncoder` / `AudioEncoder` 的 `configure()` 包进 try，抛错时 `close()` 再抛，避免泄漏编码器会话。 |
| `core/video-studio.tsx` | 导出结果 pill 自动消失时 `revokeObjectURL`；`!api \|\| !bytes` 早退分支复位 `scoreLoading`；`keydown` 的 target 用 `instanceof HTMLElement` 收窄（`document` 上没有 `closest`）。 |
| `src/main.ts` | `<html lang>` 跟着 `?lang=`/`navigator.language` 走（原来固定 `zh-CN`）。 |
| `core/styles.ts` | toast 底色从 42% 蒙层换成实色 `--dsw-alias-bg-layer-1`（错误/成功文字原本 2.5:1 / 2.1:1）；`--gsp-accent-hover` 由提亮改为加深 `#3a5f8a`（白字 3.66:1 → 6.3:1）；输入类 focus 环换成实色 accent；`.gsp-help:focus-visible` 补可见 outline。 |
| `core/i18n.ts` | `export.note` 不再写死 WebM（现在支持 MP4）。 |
| `tsconfig.json` / `README.md` / `docs/deploy.md` / `brand/README.md` | 开 `isolatedModules`；README 补 PowerShell 端口写法与 Node 20+；部署文档文件数 13 → 19；品牌文档去掉指向不存在小节的引用。 |

**署名位置（2026-11-14 按用户截图调整）**：横向布局下，单谱表（只有六线谱）的「Notation by
♪ alphaTab」移到**第一屏右缘、谱线之上**；双谱表移到**六线谱下方、第一个音符处**。两者仍是
谱面坐标锚点（随相机滚动），并且缩放较大时按可见范围收敛，避免开屏就在画外。规则细节见
`core/AGENTS.md`。

回归实测（改完后重跑）：`typecheck` 0 错、`build` 正常、载入/播放/设置面板/工作台三取景/
快速开关/存储损坏回落/300 小节长谱全部同前；导出仍产出 489,116 字节的 VP9 WebM（与改前
逐字节同尺寸）；`Host: [` → 400 且服务存活；`EADDRINUSE` → 退出码 1；`?lang=en` →
`document.documentElement.lang === 'en'`；音量 40% → 进工作台（api 被改成 1）→ 返回 → api 恢复 0.4。

## 仍待确认（没有把握，别顺手改）

| 位置 | 情况 |
|---|---|
| `core/video.ts:1385` | 页面模式的相机目标多加了 `layout.scoreTop`：代数上当前行会落在 `0.38 * scoreH`（从画布顶算），而不是 `scoreTop + 0.38 * scoreH`。但 0.38 这个系数可能就是对着现状调出来的，**要先看出片再决定**，改了会整体位移取景。 |
| `core/video.ts:624` `:632` | `firstNoteX` 的输入 `bounds.x` 已经含 `offsetX`，第 632 行又加了一次；同一对象里其它字段都在未偏移坐标上加。影响范围只是单行 + 双谱表时署名标横向位置，同样建议先截图确认。 |
| `core/AGENTS.md` 里「同一 zoom 下两种单行取景谱表线距必须一致」 | 这条不变式本次没有实测验证（需要逐像素量线距），仍然照原文执行。 |

## 未做（记录备查）

- `core/styles.ts` 里约 120 行 CSS 类在本仓库零引用（宿主插件版遗留），删之前要与插件仓库确认。
- `vendor/brand/*.svg` 两个「Powered by alphaTab」图全仓零引用（署名改为 `core/brand.ts`
  内联的「Notation by」图），可归档或删除。
- i18n 有 6 个 key（`type.*`、`footer.attribution`、`toast.exportDone`）本仓库无人使用，
  疑为宿主插件侧消费。
- 静态服务不支持 `Range` / `ETag`（当前 alphaTab 整取，不影响功能）。
- `scripts/smoke.mjs`（把 CDP 冒烟流程固化）尚未添加。

## 深入阅读

| 主题 | 文档 |
|---|---|
| 谱面渲染、排版、相机、游标 | `core/AGENTS.md` |
| 工作台侧栏、设置解耦、i18n、主题 | `core/AGENTS.md` |
| 音频合成、WebCodecs 导出 | `core/AGENTS.md` |
| GitHub Pages 部署与缓存 | `docs/deploy.md` |
| 图标 / logo 规格 | `brand/README.md` |
