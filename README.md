# Duck Score Motion（独立网页版）

Guitar Pro / MusicXML 乐谱播放器 + 动态曲谱视频工作台。这是一个**自包含**目录：不依赖任何上级仓库。

## 运行

```bash
npm ci
npm start          # 构建 + 起本地服务，默认 http://127.0.0.1:4173/
PORT=5173 npm start        # 换端口
npm run smoke              # geckodriver + 本机 Firefox 的端到端回归（先 npm run build）
```

需要 Node 18 或更新版本（本机 26、CI 用 22）。

用 **Firefox** 或任意 Chromium 系浏览器打开输出的地址，必须通过 http 访问，不要双击 `index.html`
（alphaTab 运行时要 fetch worker 脚本、字体与音色库，`file://` 会被拦，表现为谱面空白或无声）。
视频导出走 WebCodecs，Firefox 160 与 Chrome / Edge 都支持；本机只装了 Firefox。

本机环境（含从 Windows 拷贝过来的遗留、geckodriver 安装、端口与代理）见 `docs/local-env.md`。

## 目录

```
index.html
src/main.ts        外壳：绑定 React / 语言包 / 资源路径，挂载 Player
src/app.css        全窗口布局 + 主题变量兜底
core/              全部业务代码（播放器、工作台、谱面渲染、导出、i18n、样式）
vendor/            alphaTab worker/core、SMuFL 字体、Sonivox 音色库、官方徽标
scripts/build.mjs  esbuild 打包 + 复制 vendor → dist/
scripts/serve.mjs  零依赖静态服务器
scripts/smoke.mjs  geckodriver 驱动的端到端回归（载入→播放→工作台→导出→i18n→失败恢复→外部媒体变速）
scripts/fixtures/  冒烟用小曲谱（好谱 + 一个故意损坏的 .gp5）
```

规则与索引见 `AGENTS.md`：业务代码约束在 `core/AGENTS.md`，本机环境 / 验证 / 已知问题 /
部署分别见 `docs/local-env.md`、`docs/verification.md`、`docs/known-issues.md`、`docs/deploy.md`。
