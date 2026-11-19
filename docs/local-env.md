# 本机环境与已知坑

> 2026-11-16 在本机实测（LMDE 7 / Linux x86_64）。这套项目是从 Windows 整目录拷过来的，
> 下面「拷贝遗留」几节都实际踩过。换机器、升级 Node / Firefox / geckodriver 后要重新核对，
> 不要当成普适事实。

## 环境

| 项 | 实测值 | 备注 |
|---|---|---|
| 系统 | LMDE 7 (gigi)，内核 6.12.117+deb13-amd64，x86_64 | 不是 Windows；没有 PowerShell |
| 桌面 | X11 / Cinnamon | 有窗口的调试可以直接看到 Firefox |
| Shell | bash 5.2 | `VAR=value cmd`、`ss -ltnp`、`&&` 串联；DSH 的 shell 工具落在这里 |
| 仓库位置 | `/home/cx/文档/Code/dynamic-guitar-tab` | 路径含中文：功能都正常，只是报错栈里会把 `文档` 转成 `%E6%96%87%E6%A1%A3`，属正常现象，别为此挪目录或改 `TMPDIR` |
| Node / npm | v26.13.1 / 11.20.0（fnm 管理） | `package.json` 只要求 `>=18`，CI 用 22；本机实测 26 可用 |
| npm 安装 | `npm ci` 装 17 个包、约 1 s、0 漏洞 | npm 11 会警告 esbuild 的 postinstall 未批准，**可忽略**（见下） |
| 浏览器 | **Firefox 160.0**，真实二进制 `/opt/firefox/firefox` | 本机**没有** Chrome / Chromium / Edge；`/usr/bin/firefox` 只是转调 `/opt/firefox/firefox` 的 shell 脚本 |
| geckodriver | **0.37.1**，装在 `~/.local/bin/geckodriver`（已在 PATH） | 与 Firefox 160 配对正常，已实测建会话 / 导入曲谱 / 播放 / 工作台 / 导出 |
| WebCodecs | VP8 / VP9 / H.264 视频编码可用；Opus 音频可用；**AAC 不可用** | 见下面「导出编解码」 |
| ffmpeg / ffprobe | 未安装 | 要量分辨率 / 时长先 `sudo apt install ffmpeg`；日常回归不依赖它 |
| openssl | 3.5.7（`/usr/bin/openssl`） | 可生成 LAN HTTPS 自签证书 |
| 端口 | 4173（HTTP）/ 4443（HTTPS，可选） | 实测时 4173 空闲；`ss -ltnp \| grep 4173` 查占用 |
| 证书目录 | `certs/` 不存在 | 已 gitignore，LAN HTTPS 需自己生成 |
| CPU / 内存 | 16 线程 / 16 GB | `navigator.hardwareConcurrency = 16` |

## 运行

bash 语法直接生效（Windows 那份文档里的 PowerShell 写法作废）：

```bash
npm ci
npm start                    # 构建 + 起服务 → http://127.0.0.1:4173/
PORT=5173 npm start          # 换端口
HOST=0.0.0.0 npm start       # 给局域网看
npm run typecheck            # tsc --noEmit
npm run build                # 只构建到 dist/
npm run serve                # 只起服务（需先 build）
npm run smoke                # geckodriver + 本机 Firefox 的端到端回归（见下）
```

实测：`typecheck` 0 错；`build` 约 0.3 s，`dist/` 22 个文件 / 16 MB（其中 `app.js.map`
6.5 MB、`alphaTab.core.mjs` 2.5 MB，部署时会被裁掉，裁完 19 个文件 / 约 6 MB）。

PowerShell 写法对照（旧文档 / 旧习惯用得上）：

| 用途 | PowerShell | bash |
|---|---|---|
| 设环境变量起服务 | `$env:PORT=5173; npm start` | `PORT=5173 npm start` |
| 一次性设代理 | `$env:HTTPS_PROXY=...` | `HTTPS_PROXY=... git clone ...` |
| 查端口 | `Get-NetTCPConnection -LocalPort 4173` | `ss -ltnp \| grep 4173` |
| 找进程 / 杀掉 | `Get-Process node \| Stop-Process` | `pgrep -f "serve.mjs"` + `kill <pid>` |
| 后台起服务 | `Start-Process -RedirectStandardOutput ...` | `npm start > /tmp/dev.log 2>&1 &` |
| 新建 + 递归删目录 | `New-Item -ItemType Directory -Force` | `mkdir -p` / `rm -rf` |

**长驻进程不要接管道**：`node scripts/serve.mjs | head -5` 会让进程在管道关闭后收到
SIGPIPE/EPIPE。用 `&` 丢到后台、输出重定向到文件，或者用 DSH 的后台任务。

## 拷贝遗留（已处理，换机器时照做）

1. **`node_modules/` 不能跨系统拷**：从 Windows 带来的是 `@esbuild/win32-x64`，本机
   `npm run build` 直接失败：

   ```
   You installed esbuild for another platform than the one you're currently using.
   Specifically the "@esbuild/win32-x64" package is present but this platform
   needs the "@esbuild/linux-x64" package instead.
   ```

   修复就是 `rm -rf node_modules && npm ci`（已做）。`dist/` 同理，重新 `npm run build`。
   npm 11 那句 `npm warn install-scripts esbuild@0.25.12 (postinstall: ...)` **不用处理**：
   esbuild 的平台二进制来自可选依赖 `@esbuild/linux-x64`，实测构建正常。

2. **git 配置带的是 Windows 值**：拷过来时 `core.filemode=false`、`core.ignorecase=true`、
   `core.symlinks=false`，在 Linux 上会让权限变化不显示、大小写不同的文件冲突。已改成：

   ```bash
   git config --local core.filemode true
   git config --local core.ignorecase false
   git config --local core.symlinks true
   ```

   另外 `.gitattributes` 里 `* text=auto eol=lf` 保留不动——它就是防止 Windows 克隆把
   换行改回 CRLF 的。本仓库当前所有被跟踪文件都是 LF（`git ls-files -z | xargs -0 file`
   里没有 CRLF）。

3. **文档与脚本里的 PowerShell / Edge 假设**：`docs/`、`AGENTS.md`、`README.md` 已按本机
   改写（bash + Firefox/geckodriver）。脚本本身（`scripts/*.mjs`）用的是 `node:path` /
   `fileURLToPath`，没有写死平台路径，只要重装依赖就能跑。

## 浏览器验证通道：geckodriver + 本机 Firefox

**这是本机唯一的自动化通道**（没有 Chromium，也没有 Playwright 自带的浏览器）。

```bash
npm run build                # smoke 不自带构建，先 build
npm run smoke                # 自带静态服务 + geckodriver，headless Firefox
SMOKE_HEADLESS=0 npm run smoke   # 开窗口看
SMOKE_URL=http://127.0.0.1:4173 npm run smoke  # 复用已在跑的服务
```

- 脚本：`scripts/smoke.mjs`（零依赖，WebDriver 就是 HTTP + JSON）。
- 它自己挑空闲端口起 `scripts/serve.mjs`（默认 4399）和 geckodriver（随机端口），
  跑完全部收掉；**不会**去碰别人占着的 4444（同机另一个项目常有 geckodriver 常驻）。
- 环境变量：`PORT`（服务端口，默认 4399）、`SMOKE_URL`、`GECKODRIVER`（二进制名或路径）、
  `FIREFOX_BIN`、`SMOKE_HEADLESS=0`、`SMOKE_TIMEOUT`（单次等待上限，默认 60000 ms）。
- 覆盖：preflight → 起服务 → 起 geckodriver → 建会话 → 控制台捕获自检 → 导入曲谱 →
  播放推进 → 工作台画布 → 三种取景 → 深色主题 → 三个 localStorage 键 → 导出 720p 视频 →
  校验下载文件头（EBML / ftyp）→ 中英 i18n → 坏谱失败路径（错误 toast + 空投区恢复 +
  同页重载好谱）→ 外部媒体 0.5× 变速与 seek → 无 console error。
- 实测 18/18 通过，约 18–28 s（headless）。

### geckodriver 是怎么装上的

LMDE 的 `firefox-geckodriver` 包**只装了文档、没有二进制**（`dpkg -L` 里只有
`/usr/share/doc`），所以光装包 `geckodriver` 仍然不在 PATH。本机是从 GitHub release 装的：

```bash
curl -L -o /tmp/geckodriver.tar.gz \
  https://github.com/mozilla/geckodriver/releases/download/v0.37.1/geckodriver-v0.37.1-linux64.tar.gz
tar xzf /tmp/geckodriver.tar.gz -C /tmp
install -m 755 /tmp/geckodriver ~/.local/bin/geckodriver   # ~/.local/bin 已在 PATH
geckodriver --version
```

升级 Firefox 大版本时顺手 `geckodriver --version` 核对一下；0.37.x 支持 Firefox 128+。

### 浏览器 console 怎么拿

Firefox 没有 Chromium 那种 CDP 日志端点。可行做法是给 `moz:firefoxOptions.prefs` 设
`devtools.console.stdout.content: true`，浏览器的 console 会以
`console.error: "..."` / `JavaScript error: <url>, line N: ...` 的形式混进 geckodriver 的
stdout，脚本按行前缀过滤即可（`scripts/smoke.mjs` 里就是这个办法）。

已知噪声（都不是页面错误，脚本里已忽略）：

- `RemoteAgent WARN PollPromise timed out after 0 ms`：geckodriver 每 200 ms 轮询 console
  websocket 的提示，量很大，脚本在收集日志时就丢掉。
- `console.error: "Experiment ... has unknown featureId: ..."`：Firefox 自身 Nimbus 实验的
  chrome 级日志。
- `[GFX1-]: RenderCompositorSWGL ...`、`console.error: "Warning: unrecognized command line flag"`：
  前者是 headless 无 GPU 的正常回退；后者来自给 Firefox 传了它不认识的参数（`--width` /
  `--height` 是 Chrome 的参数，窗口大小要用 WebDriver 的 `setWindowRect`）。

## 导出编解码（本机实测，headless Firefox）

| 编码 | `isConfigSupported` | 说明 |
|---|---|---|
| VP9 / VP8（视频） | 支持 | WebM 完全正常 |
| H.264 `avc1.64002a`（视频） | 支持 | Firefox 160 有 H.264 编码器，MP4 可选 AVC |
| Opus（音频） | 支持 | WebM 音轨；MP4 在没有 AAC 时回退到 Opus |
| AAC `mp4a.40.2`（音频） | **不支持** | 所以 MP4 + AAC 在本机上不可用，`chooseAudioCodec` 会退到 Opus |

另外：headless 下 `Screen Capture` / `getDisplayMedia` 不可用，本项目的导出不走屏幕录制
（`renderOfflineVideo` 逐帧画 canvas + WebCodecs 编码），所以 headless 能正常导出。
实测一次 960×720@60fps 的 6 秒 WebM（冒烟用的 3 小节单谱表曲谱）：约 190 KiB，
文件头 `1a45dfa3`（EBML）。

## LAN / HTTPS

`scripts/serve.mjs` 只在 `TLS_PORT>0` 且 `certs/dev-cert.pem` + `certs/dev-key.pem` 都存在时
才起 HTTPS 监听；本机没有这两个文件，`TLS_PORT=4443 npm run serve` 只会打印
「no certificate found」。要 LAN 测试先自己生成（仓库没有生成脚本）：

```bash
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout certs/dev-key.pem -out certs/dev-cert.pem -subj "/CN=duckscore-dev" \
  -addext "subjectAltName=IP:127.0.0.1,IP:<你的局域网IP>"
```

## 坑

1. **`?debug=1` 才会挂测试钩子**：`window.__gsp`（`setStudio` / `setLayout` / `getApi` /
   `getPlayback` 等）只在 URL 带 `debug` 参数时存在，正常使用不挂。自动化脚本务必带
   `?debug=1`。
2. **上传曲谱要走真实的 `change` 事件**：WebDriver 的
   `POST /session/{id}/element/{eid}/value` 指到 `input[type=file]` 会真的触发 `change`，
   React 才认；用 `DataTransfer` 在页面里伪造也行，但不如前者接近真实用户。
3. **播放按钮会“看起来点了没反应”**：`postRenderFinished` 之前 transport 是 disabled，
   `api.play()` 在合成器就绪前返回 `false`（UI 只弹一个 toast）。自动化里先等按钮不再
   disabled，再用 `api.play()` 的返回值判断合成器是否就绪。
4. **工作台的画布刚出现时是全透明的**：`getImageData` 里透明像素读出来是 `(0,0,0)`，
   按亮度数会被当成「全黑」。判断“画没画”要同时看 alpha（`scripts/smoke.mjs` 的
   `CANVAS_INK`）。
5. **版本锁定**：`package.json` 用 `^` 范围，`npm ci` 只吃 `package-lock.json`。改依赖后必须
   `npm install` 并提交 lock，否则 CI 与本机版本会分叉。
6. **`npm run smoke` 不会自动 build**：`dist/` 缺失时它直接报
   「dist/index.html is missing - run `npm run build` first」，避免拿旧产物跑回归。
