# 验证与回归

## 回归基线（改完代码至少跑这些）

1. `npm run typecheck` —— 0 错。
2. `npm run build` —— 产物完整。
3. `npm run smoke` —— geckodriver + 本机 Firefox 的端到端回归（下面详述），19/19 通过。
4. 需要人眼确认的（署名位置、游标手感、取景构图）另外开
   `SMOKE_HEADLESS=0 npm run smoke` 或 `npm start` 手点一遍。

仓库没有测试框架，上面 4 条就是验收门槛。`npm run smoke` 不自带构建，先 `npm run build`。

## 实测矩阵（2026-11-16，LMDE 7 + Firefox 160 headless + geckodriver 0.37.1）

| 项目 | 结果 |
|---|---|
| `typecheck` / `build` / `serve` | 全绿；build 约 0.3 s，`dist/` 22 个文件 / 16 MB |
| `npm run smoke` | **19/19 通过**，约 18–28 s（连起服务 + 起浏览器 + 导出 + 外部媒体） |
| `dist/` 资源 | `index.html` `app.js` `app.css` `app.js.map` `brand/*` `assets/alphaTab.{worker.js,mjs,core.mjs}` `assets/font/Bravura.woff2` `assets/soundfont/sonivox.sf2` 全部 200 |
| 载入曲谱 | MusicXML 经真实 `<input type=file>` 导入 → alphaTab SVG 渲染（3 小节谱 2 个 svg），`masterBars=3`、`tracks=1` |
| 播放 | 播放键推进时钟（实测 `timePosition` 427 ms）；`api.play()` 在合成器就绪前返回 false，脚本先探测就绪 |
| 工作台 | canvas 960×720（4:3）；横向 0.41% 墨迹、页面（单行）0.60%、页面 0.62%；深色主题把页边从 luma 255 变 0 |
| 导出 | 720p/60fps WebM 实际导出成功，190 KiB，EBML 头 `1a45dfa3`，文件名 `曲名-分辨率-fps-日期.webm` |
| 失败路径 | 垃圾 `.gp5` → 错误 toast + 空投区恢复、无卡死 spinner、旧文件名与失败 api 清理；同页再载好谱成功（alphaTab 按预期打 1 条解析错误日志，由该步骤自行校验并推进 console 基线） |
| 外部媒体变速 | 生成 10 s WAV 走真实音频同步入口，0.5× 下断言：用户域位置按**墙钟**推进（3 s ≈ 3000 ms，双重换算的旧 bug 会得 6000 ms）、媒体位置按 0.5× 推进、seek 2000 ms 用户时间落到媒体 1.0 s（旧 bug 落 0.5 s），以及 0.5× 下音频偏移「校准」保持 ~1.5 s |
| i18n | `?lang=zh` / `?lang=en` 都完整，`<html lang>` 跟随语言（`zh-CN` / `en`） |
| 本地存储 | `layout.v1` / `.studio.v1` / `.export.v1` 三键都写入 |
| 控制台 | 无 error（捕获方式见 `docs/local-env.md`「浏览器 console 怎么拿」） |

上一轮（2026-11-14，Windows + headless Edge + CDP）矩阵里的静态服务畸形请求（坏 `Host`、
坏百分号、路径穿越 → 400/404）与端口占用（退出码 1 + 明确报错）已于 2026-11-20 在 Linux
上复验通过；垃圾 `.gp5` 失败路径已并入 `npm run smoke`（第 11 步）。**300 小节长谱**在
Linux 上还没复跑，需要时手工验证。

## 导出编解码（本机实测）

| 编码 | headless Firefox 160 |
|---|---|
| VP9 / VP8（视频） | 支持 |
| H.264 `avc1.64002a`（视频） | **支持** |
| Opus（音频） | 支持 |
| AAC `mp4a.40.2`（音频） | **不支持** → MP4 音轨回退 Opus |

所以本机 MP4 + H.264 可用，但 MP4 + AAC 不行；导出对话框会逐个探测并禁用 /
回退不支持的编码。自动化里**不要断言 AAC 可用**，需要断言就断言「对话框里被标成不支持」。

## 自动化驱动（`npm run smoke`，geckodriver + WebDriver）

没有 Playwright，也没有 Chromium。`scripts/smoke.mjs` 用标准 WebDriver（HTTP + JSON）驱动
本机 Firefox，流程：

1. 检查 `dist/index.html` 与 `geckodriver --version`；起 `scripts/serve.mjs`（默认 4399）。
2. 随机空闲端口起 `geckodriver`（`--log info`），等 `/status` 就绪。
3. 建会话：`moz:firefoxOptions` 带 `-headless`、音量 0、autoplay 放行、下载目录指向临时目录、
   `devtools.console.stdout.content=true`（见下面「console」）。
4. 控制台捕获自检：页面里 `console.error('smoke-console-selftest')`，确认能在 geckodriver
   日志里查到；查不到直接判失败，避免「console 检查形同虚设」。
5. 打开 `?debug=1&lang=zh`，等 `window.__gsp`，用
   `POST /session/{id}/element/{eid}/value` 给 `input[type=file]` 喂
   `scripts/fixtures/smoke.musicxml`（3 小节、单谱表）。
6. 字体覆盖与清除：打开设置切到「样式」分页，设标题字号 48px，断言 `elementFonts.get(0).size === 48`，点「清除」后恢复默认 32px。
7. 点播放键，等 `api.timePosition > 200` 且 `playerState != 0`。
8. 点「视频工作台」，等画布画出不透明像素，断言 MIDI 预览静音按钮可切换 `masterVolume` 0/1，并依次切换工作台侧栏 4 个分页（画面 / 排版 / 游标 / 样式）验证无横向溢出；三种取景用 `__gsp.setLayout({mode})` 切换后各测一次墨迹；
   主题用 `__gsp.setStudio({theme:'dark'})` 切到黑底再切回。
9. 检查 `gp-score-player.{layout,studio,export}.v1` 三个键。
10. 打开导出对话框 → 选 720p → 开始导出 → 等结果条出现；再校验临时下载目录里的文件头。
11. `?lang=en` / `?lang=zh` 各开一次，检查 `<html lang>` 与空状态文案。
12. 喂坏谱 `scripts/fixtures/garbage.gp5`：断言错误 toast 出现、空投区回来、spinner 不卡死、旧文件名与失败 `api` 清理；
    然后同一页再喂好谱断言恢复（alphaTab 会打 1 条预期解析错误日志，步骤内校验后推进基线）。
13. 外部媒体 + 变速：运行时生成 10 s WAV 喂给音频同步入口，经真实速度下拉设 0.5×，
    播放中断言位置按墙钟推进、媒体按速率推进，暂停后 seek 2000 ms 断言媒体落点 = 2000×0.5，并验证 0.5× 下「校准」偏移计算。
14. 扫 geckodriver 日志里 `JavaScript error:` / `console.error:` 行（过滤浏览器自身噪声）。

`?debug=1` 在 `window.__gsp` 上暴露：

| 成员 | 用途 |
|---|---|
| `setStudio / getStudio` | 工作台设置（aspect / theme / credit ...） |
| `setLayout / getLayout` | 工作台排版（mode / scale / stretch ...） |
| `setNotation / setView` | 谱表开关、播放器↔工作台切换 |
| `getApi()` | 当前 `AlphaTabApi` 实例（断言 `masterVolume` / `playbackSpeed` 等） |
| `getPlayback()` | 播放器 UI 侧真值（volume / speed / metronome / countIn / loop） |

## 测试曲谱

`scripts/fixtures/smoke.musicxml`：3 小节、4/4、每小节 4 个四分音符的单谱表曲谱，
标题 `Smoke Chord Test`。手写生成的，只用来跑冒烟，不是正式曲例。

- 单谱表是刻意的：这个版本 alphaTab 的 MusicXML 导入**不把 TAB 谱号映射成六线谱**（bundle
  里没有任何 TAB 谱号处理），双谱表的「六线谱」会渲染成一排没有品位数字的空音符。真要测
  双谱表，用 Guitar Pro 文件（`.gp5` / `.gpx`）。
- 想换更长的谱：直接替换这个文件，`smoke.mjs` 里断言了小节数（3），换成别的长度要同步改断言。

## 常见误判

- `MaxListenersExceededWarning` 之类 Node 警告、`ScriptProcessorNode` 弃用提示、
  canvas `willReadFrequently` 提示都是**警告**，不是 error。
- alphaTab 自带的「♪ alphaTab」署名在 ≤10 小节且 ≤2 音轨时**不渲染**，工作台里换成
  「Notation by ♪ alphaTab」；这是设计，见 `docs/known-issues.md`。
