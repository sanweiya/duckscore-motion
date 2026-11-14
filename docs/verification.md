# 验证与回归

## 回归基线（改完代码至少跑这些）

1. `npm run typecheck` —— 0 错。
2. `npm run build` —— 产物完整。
3. 手工/脚本过一遍：载入曲谱 → 播放推进 → 打开工作台（横向 / 页面 / 页面（单行）各切一次）→
   导出 6 秒视频。
4. 确认 console 无 error。

仓库没有测试框架，上面 4 条就是验收门槛。

## 实测矩阵（2026-11-14，Edge headless + CDP）

| 项目 | 结果 |
|---|---|
| `typecheck` / `build` / `serve` | 全绿 |
| `dist/` 资源 | `index.html` `app.js` `app.css` `app.js.map` `brand/*` `assets/alphaTab.{worker.js,mjs,core.mjs}` `assets/font/Bravura.woff2` `assets/soundfont/sonivox.sf2` 全部 200；`/nope.js`、`/../package.json` 正确 404/403 |
| 载入曲谱 | MusicXML 经真实 `<input type=file>` 导入 → alphaTab SVG 渲染（3 小节短谱 3 个 svg；300 小节 63 个），时长正确 |
| 播放 | 播放键与空格键都能推进时钟；`→` 快进 5 s；`Esc` 关侧栏 |
| 设置面板 | 6 组 / 18 个字段，侧栏无横向溢出（`scrollWidth == clientWidth`） |
| 工作台 | canvas 960×720（4:3）；明/暗主题切换生效；三种取景都重绘；快速开关 4 轮无报错、无 blob 泄漏 |
| 导出 | WebM / VP9 / 1440×1080@60 实际导出成功，EBML 头 `1a45dfa3`，文件名 `曲名-分辨率-fps-日期.webm` |
| i18n | `?lang=zh` / `?lang=en` 都完整，无裸 key 漏出；`<html lang>` 跟随语言 |
| 本地存储 | `layout.v1` / `.studio.v1` / `.export.v1` 三键都写入；玩家与工作台排版互不覆盖；写坏 JSON 回落默认、不白屏 |
| 300 小节长谱 | 载入 0.71 s，工作台预览 1.09 s，JS 堆 29 → 36 MB，无异常 |
| 失败路径 | 喂垃圾 `.gp5` → 错误条 + 回到空状态（拖拽区/选择文件仍可用），之后可再次载入正常曲谱 |
| 静态服务 | `Host: [` → 400 且进程存活；畸形请求行/版本/Content-Length → 400；端口占用 → 退出码 1 |
| console | 无 error；只有 alphaTab `ScriptProcessorNode` 弃用警告与 canvas `willReadFrequently` 提示 |

## 导出编解码（本机实测）

| 编码 | headless Edge | 带窗口 Edge |
|---|---|---|
| VP9 / VP8 | 支持 | 支持 |
| H.264 (`avc1.64002a` 等) | **不支持** | 支持 |
| Opus / AAC | 支持 | 支持 |

headless 没有 H.264 编码器（Media Foundation 不在 headless 进程里），所以**自动化测试里不要断言
MP4/AVC 可用**；真实使用（带窗口 Edge）MP4 + H.264 没问题。导出对话框会逐个探测并禁用不支持
的编码，探测失败时 MP4 回退成 VP9-in-MP4。

## 自动化驱动（`?debug=1` + CDP，无需 puppeteer）

1. 起服务后跑
   `msedge.exe --headless=new --disable-gpu --mute-audio --autoplay-policy=no-user-gesture-required --remote-debugging-port=9333 --user-data-dir=<临时目录> "http://127.0.0.1:4173/?debug=1&lang=zh"`
2. Node 22 自带全局 `WebSocket`，连 `http://127.0.0.1:9333/json/list` 里的 page target 发 CDP 命令。
3. 喂曲谱：`DOM.getDocument` → `DOM.querySelector('input[type=file]')` →
   `DOM.setFileInputFiles`（会真的触发 change 事件）。
4. 取证据：`Page.captureScreenshot`，或 `canvas.getContext('2d').getImageData()` 数暗像素
   （3 小节谱在 960×720 上约 0.4% 暗像素；含量尺/长谱 1–2%）。

`?debug=1` 在 `window.__gsp` 上暴露：

| 成员 | 用途 |
|---|---|
| `setStudio / getStudio` | 工作台设置（aspect / theme / credit ...） |
| `setLayout / getLayout` | 工作台排版（mode / scale / stretch ...） |
| `setNotation / setView` | 谱表开关、播放器↔工作台切换 |
| `getApi()` | 当前 `AlphaTabApi` 实例（断言 `masterVolume` / `playbackSpeed` 等） |
| `getPlayback()` | 播放器 UI 侧真值（volume / speed / metronome / countIn / loop） |

`?lang=zh|en` 切语言。如需一条命令跑完冒烟测试，可把上面的流程固化成 `scripts/smoke.mjs`
（尚未添加）。
