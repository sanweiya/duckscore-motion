# 已知问题 / 别乱动

接手时先看这一页：哪些地方脆弱、哪些是"看起来像 bug 其实不是"、哪些确定了但还没改。

## 看起来像 bug，但不是

| 现象 | 原因 |
|---|---|
| 播放器里的谱面没有「♪ alphaTab.net」署名 | alphaTab 自己的规则：**≤10 小节且 ≤2 音轨不画**（`vendor/alphaTab.core.mjs` 的 `ScoreLayout._resolveShowAttribution`）。长谱会画。 |
| 工作台/导出里署名换成了官方「Notation by ♪ alphaTab」 | `core/video.ts:380-390` 只对工作台自己那个 `AlphaTabApi` 实例把内置署名渲染色 index 置 `-1`，由 `paintVideoFrame` 另画。上游已批准（CoderLine/alphaTab#3012）。**不要把这个 patch 挪到共享原型上**，会波及主播放器。 |
| 横向布局里署名在单/双谱表下位置不同 | 用户逐张截图确认的设计：单谱表 → 第一屏右缘、谱线之上；双谱表 → 六线谱下方第一个音符处。见 `core/AGENTS.md`。 |
| 导出文件大小每次不完全一样 | 内容（含署名位置、光标）变了就会变；不是编码设置漂移。 |
| Firefox 控制台/geckodriver 日志里的 `Experiment ... has unknown featureId`、`PollPromise timed out`、`[GFX1-] RenderCompositorSWGL` | 浏览器自身（chrome 进程 / headless 无 GPU）的噪声，不是页面报错。过滤规则见 `docs/local-env.md`。 |
| headless 下 MP4 可选 H.264、但没有 AAC | 本机 Firefox 160 的 WebCodecs 没有 AAC 编码器，MP4 音轨回退 Opus；WebM 不受影响。见 `docs/verification.md`。 |

## 待确认（没把握，别顺手改）

| 位置 | 情况 |
|---|---|
| `core/video.ts:1385` | 页面模式相机目标多加了 `layout.scoreTop`：代数上当前行落在 `0.38 * scoreH`（从画布顶算），而不是 `scoreTop + 0.38 * scoreH`。但 0.38 可能就是对现状调出来的系数，**先看成片再决定**。 |
| `core/video.ts` 的 `creditAnchor.firstNoteX` | 输入 `bounds.x` 已含 `offsetX`，拼装时又加了一次；同一对象里其它字段都在未偏移坐标上加。影响范围仅单行/双谱表署名标横向位置，同样建议先截图确认。 |
| `core/AGENTS.md` 的「同一 zoom 下两种单行取景谱表线距必须一致」 | 这条不变式没有实测验证过（需要逐像素量线距），仍按原文执行。 |

## 未做（记录备查）

- `core/styles.ts` 里约 120 行 CSS 类在本仓库零引用（宿主插件版遗留），删之前要与插件仓库确认。
- `vendor/brand/*.svg` 两张「Powered by alphaTab」图全仓零引用（署名已换成 `core/brand.ts`
  内联的「Notation by」图），可归档或删除。
- i18n 有 6 个 key（`type.*`、`footer.attribution`、`toast.exportDone`）本仓库无人使用，
  疑为宿主插件侧消费。
- 静态服务不支持 `Range` / `ETag`（alphaTab 整取，不影响功能）。畸形请求与端口占用路径
  已于 2026-11-20 在 Linux 复验（400 / 404 / 退出码 1），见 `docs/verification.md`。
- 2026-11-14 那份 Windows 矩阵里的长谱（300 小节）在 Linux 上还没复跑；垃圾 `.gp5` 失败
  路径已并入 `npm run smoke`（17 步之一），不再需要手工验证。
- `core/video.ts` 的 `paintVideoFrame` 目前没有「导出时运行中」的快速冒烟断言，只验证了
  最终成片能导出；帧级视觉回归仍需人眼或截图对比。

## 2026-11-14 的修复（摘要）

已修并在 `docs/verification.md` 的矩阵里回归过：dev server 被畸形 `Host` 打死、`clientError`
400 死代码、端口占用静默失败、工作台改完 `masterVolume`/`playbackSpeed` 不归还、渲染出错永久
loading、载入失败后空状态消失、导出取消对 MIDI 合成无效、导出 blob 不回收、编码器 `configure`
抛错泄漏会话、`<html lang>` 不跟随语言、toast/hover/focus 对比度不足、`export.note` 只写 WebM、
`tsconfig` 缺 `isolatedModules`。逐条细节见 git log 的 `f9900b5`。
