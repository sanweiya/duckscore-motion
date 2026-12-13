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
| `core/video.ts` 的 `creditAnchor.firstNoteX` | 输入 `bounds.x` 已含 `offsetX`，拼装时又加一次；2026-11-20 新佐证：同表达式 fallback 分支的 `firstBarBounds.x` 却是**完全未偏移**坐标——两个分支错得方向相反，正确值都应为单次偏移。横向默认 zoom 下署名比正确位置右偏几十输出像素。**仍先看成片**：这些位置是用户逐张确认过的，改锚点要用户点头。 |
| `core/AGENTS.md` 的「同一 zoom 下两种单行取景谱表线距必须一致」 | 已在 headless Firefox 中实测验证（720p 下 200% 为 9.5 px / 400% 为 25 px，两种取景误差 ≤0.5 px；1080p 对应 12.5 px 阶梯）。 |

## 未做（记录备查）

- `core/styles.ts` 里约 120 行 CSS 类在本仓库零引用（宿主插件版遗留），删之前要与插件仓库确认。
- `vendor/brand/*.svg` 两张「Powered by alphaTab」图全仓零引用（署名已换成 `core/brand.ts`
  内联的「Notation by」图），可归档或删除。
- i18n 有 6 个 key（`type.*`、`footer.attribution`、`toast.exportDone`）本仓库无人使用，
  疑为宿主插件侧消费。
- 静态服务不支持 `Range` / `ETag`（alphaTab 整取，不影响功能）。畸形请求与端口占用路径
  已于 2026-11-20 在 Linux 复验（400 / 404 / 退出码 1），见 `docs/verification.md`。
- **已核查说明**：无内嵌音频导出用恒等 syncPoints，隐含假设 `exportAudio`（`useSyncPoints:false`）
  合成的样本时长与 `scoreTimelineMs` 对齐。经核查 `vendor/alphaTab.core.mjs` 中
  `AlphaSynthAudioExporter.render()` 实现：其内部按 64 样本微缓冲步进，并在
  `this._sequencer.isFinished` 时立即中止并调用 `noteOffAll(true)` 截取已生成长度，不会追加长
  release 尾巴；两者误差至多在单个微缓冲（约 1.33 ms）内。
- **存疑待验证**：工作台预览拖动进度条会无条件暂停播放（`video-studio.tsx` 的 `seek`）；可能是
  刻意（重拖后重新对齐媒体时钟），也可能是漏了续播。验证法：播放中拖时间轴，若产品期望续播
  需在 seeked 后按原 playingRef 恢复。
- 2026-11-14 那份 Windows 矩阵里的长谱（300 小节）在 Linux 上还没复跑；垃圾 `.gp5` 失败
  路径已并入 `npm run smoke`（19 步之一），不再需要手工验证。
- `core/video.ts` 的 `paintVideoFrame` 目前没有「导出时运行中」的快速冒烟断言，只验证了
  最终成片能导出；帧级视觉回归仍需人眼或截图对比。

## 2026-12-13 的修复（摘要）

- `core/score-style.ts`：`applyFontOverrides` 每次先从 `new alphaTab.RenderingResources()` 恢复默认字体，再按当前配置覆盖；修复播放器中清除/清空字体覆盖后仍残留旧字体的问题。
- `core/studio-types.ts` / `core/studio-storage.ts`：新增 `defaultStudio()`，避免默认 `DEFAULT_STUDIO.credit` 引用在内存中被共享修改。
- `core/offline-export.ts`：`synthesizeScoreAudio` 改为按已渲染样本帧数计算合成进度（原实现误将常量 `chunk.endTime` 当当前进度导致首次分块即跳 100%）；`videoCodecSupported` 与 `chooseEncoderCodec` 统一通过 `findVideoEncoderCodec` 探测真实编码器字符串；`buildTickSegments` 跨小节继承最近有效 BPM；编码器背压等待循环补全取消/错误/状态守卫。
- `core/video.ts`：合并 `padSvg` + `scaleSvgResolution` 为单次 DOM parse/serialize 的 `prepareTileSvg`；tile 范围与 `firstNoteX` 改用 `for` 循环遍历，消除超长谱面 `Math.min/max(...arr)` 爆栈风险（锚点坐标语义不变）。
- `core/video-studio.tsx`：MIDI 合成预览模式下显示并启用静音按钮；`openExport` 打开弹窗时暂停 MIDI 预览；切换容器时选择当前分辨率下实际受支持的编码器并在编码器不可用时禁用「开始导出」；关闭导出结果条时一并清理定时器和 ObjectURL；`drawFrame` 复用 memo 化 `Set`。
- `core/index.tsx`：坏谱失败路径补全 `destroyApi()` 销毁与 `bytesRef`/`fileName` 清理；`loadFile` 读取文件前立即暂停旧谱/媒体并校验 `fileTokenRef` 防止异步竞态；`changeTrack` 后自动重放已设置的小节宽度；`bindApi` 对外部媒体事件监听去重；音频同步「校准」按 `playbackSpeed` 换算用户时间。
- `scripts/static-server.cjs`：仅允许 `GET`/`HEAD`（其余返回 `405`），正确处理 `HEAD` 响应，并在客户端断开时销毁文件读取流。
- 工作台画布乐谱排版优化（`core/video.ts`、`core/video-studio.tsx`、`core/offline-export.ts`）：
  - `layoutVideoCanvas` 与 `paintVideoFrame` 的顶部栏高度/字号改按 `min(width, height)` 与动态测量的徽标保留宽度排版，修复 `9:16` / `3:4` 竖屏顶栏过高、文字偏小与长标题重叠风险，同时保持横屏（`16:9` / `4:3`）比例零变化；
  - 横向取景改按谱线垂直中心居于 `[scoreTop, scoreTop + scoreH]` 中央，并通过共享 `horizontalScrollBounds` 裁除 `TILE_PADDING` 透明留白边界，修复 300–400% 大缩放下谱面下沉/底边裁切与首屏左侧大空白问题；
  - `pageLine` 单行取景优先只绘制当前行瓦片并保留 `TILE_PADDING` 留白，避免外伸符干/和弦/加线被硬裁切，同时修复无游标首帧与 `page` 模式 `scrollFor` 参照系一致化；
  - 瓦片光栅化按 48M 像素面积预算与 8192 px 最大边自适应 2×–2.5× 倍率，开启高质量缩放平滑，并在 `drawFrame` 中拦截模式切换过渡期的旧排版错配渲染。

## 2026-11-14 的修复（摘要）

已修并在 `docs/verification.md` 的矩阵里回归过：dev server 被畸形 `Host` 打死、`clientError`
400 死代码、端口占用静默失败、工作台改完 `masterVolume`/`playbackSpeed` 不归还、渲染出错永久
loading、载入失败后空状态消失、导出取消对 MIDI 合成无效、导出 blob 不回收、编码器 `configure`
抛错泄漏会话、`<html lang>` 不跟随语言、toast/hover/focus 对比度不足、`export.note` 只写 WebM、
`tsconfig` 缺 `isolatedModules`。逐条细节见 git log 的 `f9900b5`。

## 2026-11-20 的修复（两轮深度审查，18/18 回归过）

- **外部媒体变速双重换算**（高）：alphaTab 自己做用户域↔媒体域的 ÷/× 速率换算，应用侧
  `pushMediaPosition` 又除了一次 `media.playbackRate`、`handler.seekTo` 又乘了一次 →
  0.5× 下进度以 2× 墙钟推进、seek 落到速率² 的位置。已改为原样传媒体毫秒 / 已换算值，
  并给 `npm run smoke` 加了 0.5× 变速 + seek 的端到端断言。
- `audioCodecSupported` 只探 `isConfigSupported`，`configure` 临时失败会废掉整个导出；
  改为真实「构造→configure→close」试探，失败走既有无声降级。
- 坏谱同步失败路径遗留 90 s 渲染超时定时器（持着已销毁的 api）；`waitForRender` 改为可
  `dispose`。
- 页面/横向切换后小节宽度不再失同步：`applyPlayerLayout` 检测模式变化后经
  `postRenderFinished` 重放 `applyBarWidths`。
- `sanitizeLayout` 的 `fonts` 兜底回退到 `base.fonts`（旧数据不再丢 `barNumber` serif 默认）。
- `creditAnchor` 删除两个零引用字段（`firstNoteBottom`/`secondBarX`）及死代码链。
- 长谱准备提速：tile 光栅化从严格串行改 8 个一批并行（几何零变化）；`paintVideoFrame` 的
  背景/光晕渐变与标题截断按帧缓存（游标相关每帧照算）；`svgToImage` 加 60 s 超时兜底。
