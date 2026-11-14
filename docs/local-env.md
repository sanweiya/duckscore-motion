# 本机环境与已知坑

> 2026-11-14 在本机实测（Windows 10 IoT LTSC 19044）。换机器、升级 Node 或浏览器后要重新核对，
> 不要当成普适事实。

## 环境

| 项 | 实测值 | 备注 |
|---|---|---|
| 系统 | Windows 10 IoT 企业版 LTSC 10.0.19044 | 不是 Win11；`pwsh` 与 `cmd` 都可 |
| Shell | PowerShell 7.7.0 (Core) | DSH 的 shell 工具落在这里 |
| Node / npm | v22.23.2 / 10.9.8 | `package.json` 声明 `>=18`，CI 用 22 |
| git | 2.55.0.windows.3 | 默认 schannel，见下面「拉取仓库」 |
| 浏览器 | Edge 157.0.4341.46 | **本机唯一 Chromium**，没装 Chrome |
| 其它浏览器 | Firefox 已安装 | 未实测其 WebCodecs，导出按 Edge 验证 |
| 代理 | `http://127.0.0.1:7890` | 只有访问 GitHub 时需要；npm 走默认源即可 |
| 端口 | 4173 空闲 | 本机无 4173 / 4443 占用 |
| 证书目录 | `certs/` 不存在 | 已被 gitignore，LAN HTTPS 需自己生成 |
| CPU / 内存 | Ryzen 7 5800H / 16 GB | `navigator.hardwareConcurrency = 16` |

## 运行

`README.md` 里的 `PORT=5173 npm start` 是 bash 语法，PowerShell 下**不生效**：

```powershell
npm install
npm start                        # 构建 + 起服务 → http://127.0.0.1:4173/
$env:PORT=5173; npm start        # 换端口
$env:HOST='0.0.0.0'; npm start    # 给局域网看
npm run typecheck                # tsc --noEmit
npm run build                    # 只构建到 dist/
npm run serve                    # 只起服务（需先 build）
```

实测：`typecheck` 0 错；`build` 约 0.3 s，`dist/` 22 个文件 / 15.1 MB（其中 `app.js.map`
6.5 MB、`alphaTab.core.mjs` 2.5 MB 部署时会被裁掉，裁完 19 个文件 / 6.1 MB）。

### LAN / HTTPS

`scripts/serve.mjs` 只在 `TLS_PORT>0` 且 `certs/dev-cert.pem` + `certs/dev-key.pem` 都存在时才
起 HTTPS 监听；本机没有这两个文件，`$env:TLS_PORT=4443` 只会打印「no certificate found」。
要 LAN 测试先自己生成（仓库没有生成脚本）：

```powershell
New-Item -ItemType Directory -Force certs | Out-Null
openssl req -x509 -newkey rsa:2048 -nodes -days 365 `
  -keyout certs/dev-key.pem -out certs/dev-cert.pem -subj "/CN=duckscore-dev" `
  -addext "subjectAltName=IP:127.0.0.1,IP:<你的局域网IP>"
```

## 坑

1. **拉取仓库**：直连 `git clone` 会报 `schannel: AcquireCredentialsHandle failed:
   SEC_E_NO_CREDENTIALS`。可行写法：

   ```powershell
   $env:HTTPS_PROXY='http://127.0.0.1:7890'; $env:HTTP_PROXY='http://127.0.0.1:7890'
   git -c http.sslBackend=openssl clone https://github.com/sanweiya/duckscore-motion.git .
   ```

   `.git/config` 里已持久化 `http.proxy`/`https.proxy`；`sslBackend=openssl` 只在命令行临时传，
   所以直接 `git push` 若再报 schannel 错误，仍需加 `-c http.sslBackend=openssl`。

2. **DSH 沙箱**：`workspace-write` 模式下 npm / esbuild 的子进程走命名管道会被拒（`EPERM`），
   npm 默认缓存 `%LOCALAPPDATA%\npm-cache` 也在沙箱外。受限模式下的写法：

   ```powershell
   node "$(Split-Path (Get-Command node).Source)\node_modules\npm\bin\npm-cli.js" install --ignore-scripts --cache .\.npm-cache
   ```

   `--ignore-scripts` 不影响本仓库（esbuild 的平台二进制是可选依赖，直接可用）。
   `danger-full-access` 下普通 `npm ...` 即可；`.npm-cache/` 已进 `.gitignore`。

3. **长驻进程不要接管道**：`node scripts/serve.mjs | Select-Object -First 5` 会把整条管道挂住。
   起服务用后台任务，读日志用 `Start-Process -RedirectStandardOutput`。

4. **版本锁定**：`package.json` 用 `^` 范围，`npm ci` 只吃 `package-lock.json`。改依赖后必须
   `npm install` 并提交 lock，否则 CI 与本机版本会分叉。
