# Duck Score Motion（独立网页版）

Guitar Pro / MusicXML 曲谱播放器 + 动态曲谱视频工作台。纯前端（React + alphaTab），
`dist/` 是静态目录，自包含，不依赖上级仓库。

## 运行

```bash
npm ci
npm start        # 构建 + 起服务 → http://127.0.0.1:4173/
npm run typecheck
npm run build
npm run serve    # 只起服务（需先 build）
npm run smoke    # geckodriver + 本机 Firefox 的端到端回归（需先 build）
```

必须走 http(s)，不能 `file://`（worker / fetch 会被拦）。导出依赖 WebCodecs → **Firefox 160**
（本机唯一浏览器，没有 Chromium 系）。验收门槛：`typecheck` + `build` + `npm run smoke`
（「载入 → 播放 → 工作台 → 导出 → 坏谱失败恢复 → 外部媒体变速」全在里面）。

端口写法、拷贝遗留、geckodriver 安装与浏览器 console 捕获见 `docs/local-env.md`。

## 硬性规则

- **远端写操作逐项确认，不许推断**：`git push`（哪怕 1 个提交）、remote 配置、建仓、PR、
  tag/release、仓库设置、任何触发部署的操作，都要先问并得到「推送 / 发布 / 上线」这类明确答复。
  反例：用户说「修一下图标」「别在 README 写网址」≠「可以再推一次」。
- 默认**只做本地提交**，收尾报告「待推送 N 个提交 + 会触发几次部署」；用户常攒批推送。
- 本地动作（改代码、typecheck、build、本地提交、起服务、跑测试）不需要逐次确认。
- 预览与离线导出共用 `layoutVideoCanvas` / `paintVideoFrame`：视觉改动两边必须一致，
  只允许分辨率/帧率不同。
- alphaTab 的谱面署名必须保留可见（不删、不遮、不裁、不改渲染结果）；实现机制见
  `docs/known-issues.md`，别当 bug 修。
- localStorage 三件套 key **不许改**（改就得写迁移）：`gp-score-player.layout.v1` /
  `.studio.v1` / `.export.v1`。
- 站点名只有一处：`index.html` 的 `<title>` + `<meta name="description">`。
- `vendor/`、`brand/` 里的二进制原样拷进 `dist/`，不要在 `build.mjs` 里做转换。

## 结构

| 路径 | 作用 |
|---|---|
| `core/` | 全部业务代码（播放器 / 工作台 / 渲染 / 导出 / i18n / 样式） |
| `src/main.ts` | 外壳：React 绑定 / 语言 / 资源路径（唯一与宿主相关） |
| `scripts/` | `build.mjs`（esbuild + 拷资源）、`serve.mjs`、`static-server.cjs`、`smoke.mjs`（geckodriver 回归） |
| `scripts/fixtures/` | 冒烟用的小曲谱（`smoke.musicxml` + 坏谱 `garbage.gp5`） |
| `brand/` | 站点图标与 logo（构建时拷到 `dist/brand/`） |
| `vendor/` | alphaTab worker/core、SMuFL 字体、Sonivox 音色库（不要手改） |
| `.github/workflows/pages.yml` | GitHub Pages 构建与部署 |

## 按需阅读

| 什么时候读 | 文档 |
|---|---|
| 改 `core/` 里任何文件之前 | `core/AGENTS.md`（谱面/相机/游标/侧栏/导出的硬约束） |
| 本机跑不起来、换端口、走代理、LAN/HTTPS | `docs/local-env.md` |
| 要跑回归、验证功能、写自动化脚本 | `docs/verification.md` |
| 想知道哪里脆弱、什么不能乱改 | `docs/known-issues.md` |
| 部署、Pages 缓存与体积限制 | `docs/deploy.md` |
| 换图标 / logo | `brand/README.md` |
