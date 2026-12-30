# LUVU 架构与产品总览

> 整理自旧文档（commit `8c4d48a`：SILICON_LIFE_VISION / PRD / ARCHITECTURE / ARCHITECTURE_MOTION_SYSTEM / DECISIONS / STATUS）与 2026-12 当前代码事实。与当前代码冲突处以代码为准；旧文档原文用 `git show 8c4d48a:<路径>` 查看。

## 1. 产品定位

- **一句话**：LUVU 不是单一的 AI 伴侣，而是「可以装载不同灵魂的硅基生命容器」；LUVU 既是项目名也是默认灵魂名。
- **身体与灵魂解耦**：身体 = Live2D 立绘 + 语音 + 感知 + 工具；灵魂 = 人格 yaml + memory.db + 情感状态。同一容器可换角色、多灵魂并行、跨机迁移。
- **目标用户**：希望桌面上有一个长期相处、记得自己、能主动说话、能操作电脑/画画/做文档的私人 AI 伴侣的个人用户（非商用自用为主）。
- **四大支柱**：
  1. **灵魂可换 Soul-Swap**：多角色 CRUD、4 个 yaml、v0.1→v2.0 迁移、auto-learner、字段级 diff 审计、character pack、跨灵魂情感联动、多灵魂同框（M8）。
  2. **真控计算机 Embodiment**：Planner / LLM tool → nut-js 鼠键 + vision grounding + agent loop + 审批/信任模式 + Cmd+Shift+Esc 全局熔断。
  3. **创造 Creative**：ComfyUI t2i / i2i / t2v / i2v（全部本地真机跑通；t2v 走本地 MiniMax H3 导演台节点，不调用云端付费 API）、桌面贴纸浮窗、MotionFactory 生成 motion3.json、Office 文档生成。
  4. **主体性 Agency**：PerceptionBus 5 sensor → AttentionScheduler → BehaviorPlanner → 9 种 BehaviorAction → renderer PlanExecutor。
- **非目标（明确不做）**：在线遥测/用户统计；强制云端 LLM（必须可全本地）；商业化角色市场；直播/公开表演；Cubism 2 兼容；强 NSFW 绑定（病娇 ≠ NSFW）；完全自主取代主人决策。
- **设计原则**：可换灵魂（新字段先问属于容器还是灵魂）；本地优先（默认无网络，联网 opt-in）；主人可中断；可解释（日志/toast/历史）；真存在（不为流量/商业）。

## 2. 进程与模块

```
Electron Main (Node) —— services + IPC + 窗口/托盘
  ↕ contextBridge IPC（shared/channels + preload）
Electron Renderer (Vue 3 + Pinia + PixiJS Live2D + three / @pixiv/three-vrm VRM)
  ↕ 本地 HTTP（用户自配，可选）
Python TTS Sidecar (FastAPI, 端口 5050) | ComfyUI (用户自部署, 8188) | LLM / Embedding endpoint (OpenAI-compat / Anthropic / Ollama)
```

- **主进程** `electron/src/main/`：`index.ts` 入口注册 24+ IPC 模块（`ipc/` 25 文件含 channel-helpers）与 15 个 service 目录。
- **渲染层** `electron/src/renderer/src/` 五大域：
  - `avatar/`：Live2DStage / Live2DInstance（多实例同框）/ **VRMStage / VRMInstance（v0.24 3D 舞台，异步 chunk 按需加载）** / StickerOverlay / render（live2d-renderer、**vrm-renderer、vrm-expression、vrm-gestures**、cubism-multi-context、motion-player、expression-matcher）/ layout / interaction（alpha-hit、window-interaction）/ plan-executor / **avatar-mode（2D↔3D 切换）**。
  - `brain/`：dialog store（流式 + tool loop + RAG 注入）、parser、token-estimate、dialog-export。
  - `presence/`：speech store（TTS 队列 + wlipsync 嘴型）、stt（`voice-asr.ts` 麦克风 WAV 录音→主进程远程 ASR；`web-speech.ts` 可选 Web Speech）。
  - `hands/`：approval-store。
  - `infra/`：config / character stores、39 个 Vue 组件（SettingsPanel、CreatorStudioPanel、MotionFactoryPanel、ModelLibraryPanel、CharacterPicker、SoulEditor、EvalRunner…）、eventbus、主题。
  - **模块边界**：跨域只走 `infra/eventbus` 或 IPC；纯 util 可跨域。
- **共享层** `electron/src/shared/`：types、tools、motion、attention、api.ts、25 个 channel 域（`channels/`），main / preload / renderer 共用类型契约。
- **workspace 子包**：`packages/motion-factory`（motion3.json encoder / validator / scorer）、`packages/soul-loader`（soul 加载 / 迁移 / diff / merger / system-prompt）。
- **sidecar** `sidecar/qwen-tts-server/`：FastAPI，`main.py` + `backends/{cosyvoice,f5tts,rvc}.py`；edge-tts 与 OpenAI-compat TTS 内置于 main.py（v0.24：openai_compat 转发支持可选 Bearer，读 `LUVU_TTS_OPENAI_API_KEY` / `LUVU_TTS_API_KEY`，默认空=不发）。**主进程当前不会自动拉起 sidecar**，需手动启动并在 设置→声音 填 `tts_sidecar_url`。

### 2.1 双形象舞台：2D Live2D + 3D VRM（v0.24）

- **切换真源**：灵魂档案 `identity.yaml` 的 `avatar.type`（`live2d` 默认 / `vrm`）+ `avatar.vrm_model_path`。`App.vue` 按 `avatarMode` 二选一挂载 `Live2DStage`（原路径一行不变）或 `VRMStage`（`defineAsyncComponent` 按需加载，three/three-vrm 独立 chunk，2D 用户首屏零额外开销）。入口：右键菜单「切到 3D/2D 形象」、托盘、设置 → 立绘 →「3D 形象 (VRM)」、VRM 缺模型卡片按钮。
- **VRMRenderer**（`avatar/render/vrm-renderer.ts`）：`GLTFLoader` + `VRMLoaderPlugin`（three-vrm 3.7，VRM 0.x / 1.0 同一条加载链路；`VRMUtils.rotateVRM0` 统一朝向）；透明背景 WebGLRenderer（`preserveDrawingBuffer` 供 AlphaSampler 命中）、透视相机、半球光+主光+补光；模型按包围盒归一化到 1.0 高、默认占屏约 52%（与 Live2D 默认半屏高一致），支持 `scale` / `offset` 与偏好持久化（key `vrm:<characterId>`）。
- **表情与口型**（`vrm-expression.ts` 纯函数 + 通道适配）：wlipsync 五元音 `A/I/U/E/O → aa/ih/ou/ee/oh`（按最强元音归一到 mouthOpen；五元音全 0 时 `aa` 兜底）；情绪 `happy/angry/surprise/shy/tease/sleepy/missing/anxious/neutral → happy/angry/surprised/relaxed/sad` 配比 × `(0.3+0.7×intensity)`；每帧指数平滑写入。通道优先 `VRMExpressionManager`（VRM 1.0 原生；three-vrm v3 加载 VRM 0.x 时也把 `blendShapeMaster` 归一化成它），回退 `blendShapeMaster`（VRM 0.x 原始 `blendShapeGroup.setValue` + preset 名映射 joy/sorrow/fun/a/i/u/e/o），都没有则 no-op 不崩。
- **待机与动作**：`vrm-gestures.ts` 程序化动作库（happy_bounce / angry_stomp / nod / shake / shy_tilt / surprise_jump / wink_tilt / sleepy_sway / wave / hover_react），用归一化人形骨骼小幅欧拉增量 + 整体位移，缺骨骼自动跳过；每帧重置到初始四元数后叠加呼吸/放松站姿（手臂下垂）/头颈辅助朝向/手势。自动眨眼（随机 2.2–5.5s，150ms 曲线）。模型内嵌 glTF 动画（如有）走 `AnimationMixer`，`playAnimation()` 按需播放，播放期间让位给动画。`plan-executor` 通过结构契约 `StageRenderer { setGaze, playMotionGroup, playTemplate? }` 接入：VRM 实现 `playMotionGroup`（Live2D group 名 → 手势）与 `playTemplate`（动作工坊模板 id → 手势），Live2D 无 `playTemplate` → 原路径不变。情绪变化（intensity>0.4，1.5s 冷却）附带对应小动作。
- **视线跟随**：`avatar:mouse-inside`（主进程 50ms cursor poll）→ `setPointerFromClient` → 归一化指针平滑 → `VRMLookAt.target` 放在头部前上方偏移位置（模型面 +Z，相机在 +Z），同时头颈做小幅辅助朝向；`setGaze(x,y)` 兼容 plan-executor 的 `glance_at_screen` / `look_back_to_master`。
- **交互复用**：`WindowInteraction` 与 `AlphaSampler` 直接复用（`AlphaSampler` 参数放宽为结构契约 `AlphaSource`，`WindowInteraction` 的 `renderer` 字段类型放宽为 unknown，`isOverUiElement` 增加 `.vrm-stage` 同 `.live2d-stage` 放行）；`avatar:zoom` / `avatar:move` / `avatar:reload-model` / `avatar:lipsync` / `avatar:vowel-weights` / `brain:emotion-changed` / `attention:execute-plan` 全部同一套总线；`avatar:head-pos` 通过头骨投影让对话气泡跟随 3D 头顶。
- **模型库与缺模型提示**：主进程 `services/vrm-library.ts` + `ipc/vrm.ts`（`vrm:list / resolve / pick / import-paths / reveal-dir`）：模型库存 `~/.luvu/vrm-models/`；相对路径限制在库内（防穿越），绝对路径仅把该文件所在目录追加进 `luvu-asset://` 白名单；`.vrm` 扩展名 + 500MB 上限校验。缺模型/坏文件返回 `{ code, reason }`，`VRMInstance` 显示明确中文提示卡片 +「去设置选择模型 / 切回 2D 形象」按钮，不白屏。
- **多灵魂同框（扩展）**：3D 舞台默认单灵魂；`VRMStage` 的 `renderList` = active + mounted 中 `avatar_type==='vrm'` 且带 `vrm_model_path` 的角色，复用 `computeInstanceLayout` / `computeVisualState` 横排等分与视觉降级；不与 Live2D 混排。非 active 实例只做待机/眨眼/呼吸与渲染，不抢口型/情绪/视线/缩放。
- **可测性**：`VRMStage` 挂载 `window.__luvuVrm` 只读调试句柄（`getState()` 返回版本/通道/表情权重/视线 yaw·pitch/手势等快照，`emit()` 注入总线事件，`playGesture/playAnimation`），卸载即移除；`LUVU_USER_DATA_DIR` 环境变量可隔离数据目录（e2e 用临时目录，不碰真实 `~/.luvu`）。

## 3. 主体性循环

- **PerceptionBus 5 sensor**：Mouse / Idle / Window / Time / Vision → `AttentionScheduler`（focus_on_master / focus_on_screen / concern_level / idle_ms / time_period）→ `Planner`（LLM + rule fallback，限流 6/min；每灵魂独立 planner 实例 `getPlanner(characterId)`）→ IPC `attention:plan` → renderer `PlanExecutor`。
- **双路触发**：proactive（默认每 45s）+ reactive（typing_burst / mouse_stayed / app_focus_changed 等）；`agent_task` 运行期间 scheduler `pause()`（`pauseDepth` 引用计数）。
- **9 种 BehaviorAction**：`speak`、`play_motion`、`play_group`、`change_emotion`、`idle_subtle`、`glance_at_screen`、`look_back_to_master`、`generate_sticker`（ComfyUI 出图→StickerOverlay）、`agent_task`（nut-js 自动化）。

## 4. 灵魂系统（详见 SOUL_SCHEMA.md）

- 三层人格：Layer 1 底层本质（不变）/ Layer 2 表层风格口癖 / Layer 3 反差变量（`flip_probability` 典型 0.15）。
- 4 个 yaml：`identity.yaml` / `personality.yaml` / `learned_traits.yaml` / `core_memories.yaml`；优先级 `~/.luvu/chars/<id>/soul/` > 仓库 `soul/`；保存任一 yaml 触发热重载；YAML 用 `JSON_SCHEMA` 解析防标签注入。
- system prompt 由 `soul-loader.buildSystemPrompt()` 合成，并自动追加 MCP 工具描述、当前情感切片、国产模型中文增强提示。

## 5. 长期记忆与 RAG（v0.23 已真落地）

- **存储**：每个角色独立 `~/.luvu/chars/<id>/memory.db`（better-sqlite3 WAL），表 `memories(id, kind, text, embedding JSON, importance, source, ts)`；`kind ∈ fact | preference | event | reflection`。检索为应用层 cosine × importance 排序（`memory-store.searchMemories`，最多读 500 条）。
- **写入路径**：
  1. 对话结束 `memory:extract-from-turn`（fire-and-forget）：**优先当前 LLM 结构化抽取** `[{kind,text,importance}]`（最多 5 条、去重、importance 钳制 0.3~0.95）；LLM 未配/失败/不可解析 → 正则启发式兜底。
  2. `creative_generate_sticker` 出图后写入 `event` 记忆（source `creative_generate_sticker`）。
  3. 跨灵魂 passive listening：active 的 speak 写入其他 mounted 角色 `event` 记忆（source `cross_character:<id>`，importance 0.45），**v0.23 起写入真 embedding（或 hash 兜底）**。
  4. 手动 `memory:add`（未带向量时自动补 embedding）。
  5. 每日反思：`kind='reflection'`、source `daily_reflection`。
- **embedding**：`services/embeddings.ts`：`embedTextDetailed(text, { query? })` 按 `embedding_provider` 走两种协议——默认 `openai_compat` 调 `/v1/embeddings`（`embedding_endpoint` + `embedding_model`）；`f16le`（v0.24，POST `/embed`，请求 `{"texts":[...],"query":bool}`，响应 `{"dim","format":"f16le","vectors":[base64]}`，本地解码 IEEE 754 binary16 小端，如 workstation:8388 的 bge-small-zh-v1.5，endpoint 可填 `http://host:8388` 或 `.../embed`）。设置→大脑→「记忆检索 (Embedding)」可配；未配/失败回退 32 维 hash，失败后 30s 冷却；`getRealEmbeddingDim()` 按 provider+endpoint+model 缓存维度。
- **重嵌入迁移**：`ensureMemoryEmbeddings(characterId)` 在 `buildRagContext` 前运行——真 embedding 模式下把维度不匹配的旧记忆（32 维 hash、空向量）逐条重嵌入并回写；全部匹配时不发请求。
- **RAG 注入**：dialog `fetchRagContext`（2.5s 超时）→ IPC `memory:rag-context` → `buildRagContext`（真模式过滤 score ≤ 0.05 的低相关命中）→ 拼入 system prompt；主进程 `ipc/llm.ts` 只在 renderer 未注入时兜底注入（避免双份 RAG / 双 embedding 请求）。
- **每日反思**：`dailyReflection()` 幂等（本地自然日）；LLM 写 60~150 字第一人称日记式反思（未配 LLM 用确定性统计摘要兜底）；主进程 `startDailyReflectionScheduler()` 启动 60s 后检查 + 每 30 分钟检查；设置→灵魂→「长期记忆」提供「生成今日反思」手动入口。
- **遗留**：旧 ROADMAP 提到的记忆强化/遗忘（`recall_count` / `last_recall`）在当前 `memory-store` schema 中未见实现，属待做。

## 6. 工具与真控

- **builtin tools**（`services/tools/`）：`creative_generate_sticker`、`office_create_docx/pptx/xlsx`、`computer_*`（move/click/double_click/type/key/scroll/drag/find_and_click/agent_task）、`fs_*`（list/read/write/append/delete/move/copy/mkdir/search/zip/unzip）、`system_open_path/open_url/notify`、`web_fetch/web_download`、`clipboard_read` 等；受 `fs-safe` 白名单根约束。
- **MCP**：手写 stdio JSON-RPC client（不引官方 SDK），`mcp__<serverId>__<toolName>` 注入 registry；设置→MCP 可增删 server 并查看工具列表。
- **dialog tool loop**：Anthropic 与 OpenAI-compat 均支持 tools / tool_calls（`brain/stores/dialog.ts`，最多 6 轮）；OpenAI-compat 回流 tool_results 时携带真实 `name` + `arguments`（v0.23 修复；旧版为占位 `unknown` / `{}`，严格 OpenAI 校验会拒）。
- **审批与熔断**：`agent_trust_mode` 默认 true（默认放行，可关）；不可逆动作 `agent_confirm_dangerous` 默认仍确认；`Cmd+Shift+Esc` 全局熔断（halt-shortcut）。
- **tool retrieval**：每轮按 embedding 相似度 + 关键词选相关工具子集（默认开，`tool_retrieval_enabled`）。

## 7. 创造能力

- **ComfyUI**（`services/comfyui/client.ts` + `workflows.ts` + `preflight.ts`，`comfyui:*` IPC）：默认端点 `comfyui_endpoint`（图像池）/ `comfyui_video_endpoint`（视频池，未配回落图像端点），默认模型开箱可跑；t2i / i2i / 贴纸 / 背景（默认分件式 Qwen-Image 2.1，cfg=1）/ t2v（本地 MiniMax H3 导演台，2026-12-30 真机跑通）/ i2v（wan2.2-i2v-rapid-aio + euler_ancestral，2026-10-09 真机跑通）。提交前 preflight 校验节点类与权重文件，缺失就明确报错，不静默换模型、不回退云端付费 API。视频展示 UI 未做。
- **MotionFactory**：`services/motion-factory/` 5 策略生成 motion3.json（bootstrap / direct-llm / ensemble / plan-refine / template-based）、parameter-introspector、parser、scorer（`description_match` 仍固定 0.7 占位）、validator、writer；`resources/motion-library/` 16 个 yaml 预设；UI 面板 `MotionFactoryPanel.vue`（v0.23 起接入 设置→更多 / 托盘 / onMenuSelect）。
- **Office**：docx / pptx / xlsx 生成 + illustration。

## 8. 语音（presence）

- TTS：`tts_provider='openai_compat'`（v0.24 首发配置，POST `/v1/audio/speech`：model/input/voice/response_format/speed，适配 VoiceStudio + OmniVoice；Bearer 可选默认不发，`tts_api_key` 或环境变量 `LUVU_TTS_API_KEY`；失败返回清晰错误 + 渲染层 toast，不静默回退）、`sidecar`（本地 FastAPI + edge-tts / RVC，全失败 fallback macOS `say`）、`macos_say`（本地兜底）、`none`；sidecar 用 8 情绪 `emotion_voice_map`；mood-aware prosody；wlipsync AudioWorklet 5 元音嘴型。
- ASR：`asr_provider='openai_compat'`（默认）—— `presence/stt/voice-asr.ts` 用 getUserMedia + Web Audio 录 WAV 16k 单声道 → IPC `asr:transcribe` → 主进程 `services/asr.ts` POST `/v1/audio/transcriptions`（multipart file/model/language/response_format，如 Qwen3-ASR；3900 VoiceStudio 同协议端点也可配）；Bearer 可选默认不发（`asr_api_key` / 环境变量 `LUVU_ASR_API_KEY`）；失败在输入框 placeholder + toast 清晰报错，**不静默回退 Web Speech**；`web_speech` 需显式选择（可能走云端）；旧 sidecar `/v1/audio/transcribe` faster-whisper 仍在。
- 打断（barge-in 第一版，v0.24）：`presence/voice/barge-in.ts` 能量 VAD（RMS ≥ 0.045 连续 180ms，启动宽限 350ms）在 TTS 播放期间旁路监听麦克风；触发 → `speech.stop('barge-in')` 立即停播并丢弃剩余句 → `voice:listen-requested` 打开 InputBar 并自动开始录音。**不含回声消除**：外放可能被自己的播报声误触发（可设 `voice_barge_in=false` 关闭，建议戴耳机）。
- 语音延迟：`presence/stores/voice-latency.ts` 记录最近一轮 `asrMs`（停止录音→识别文本）、`asrToLlmFirstMs`、`llmDoneToPlaybackMs`（可为负=首句提前开播）、`totalMs`（停止录音→播报结束；被打断则到打断时刻）与 `totalFromRecordStartMs`；显示在 设置→声音 与状态灯 TTS hover。

## 9. M8 多灵魂社会

- `character-store.mountedCharacterIds` + IPC `characters:list-mounted` / `characters:set-mounted`（上限 16，active 始终 mounted）。
- 每灵魂独立 planner（`getPlanner(characterId)`，独立 budget/state）。
- 跨灵魂记忆：active speak → 写其他 mounted 角色 memory（passive listening）；planner `collectCrossCharacterContext()` 读 source `cross_character:` 的 event（limit 3）。
- 同框 GUI（0.22）：`Live2DStage` 多实例 + Q3 视觉强调（active 满强度 / 非 active 缩小变暗降饱和）+ A1 active 热切换 + `cubism-multi-context.ts` 多 WebGL context shader 隔离。
- 仍 deferred：非 active 的 hit-test 路由（点击非 active 切换/交互）；灵魂↔灵魂主动 reactive 反应。

## 10. 数据目录与配置

- `~/.luvu/config.json`：RuntimeConfig（LLM provider/endpoint/model/api_key/max_tokens/llm_disable_thinking、embedding_provider/endpoint/model、tts_provider/tts_sidecar_url/tts_model/tts_voice/tts_api_key、asr_provider/asr_endpoint/asr_model/asr_language/asr_api_key/voice_barge_in、RVC 参数、comfyui_endpoint / comfyui_video_endpoint（默认内网 LB 图像池 / 视频池）、vision_*、history_retention_days、agent_trust_mode、agent_confirm_dangerous、tool_retrieval_enabled 等）。语音密钥默认留空（不发送 Authorization），可回退环境变量 `LUVU_TTS_API_KEY` / `LUVU_ASR_API_KEY`。默认 `llm_provider='openai_compat'`、`embedding_provider='openai_compat'`，endpoint/model 留空等用户配置；`llm_disable_thinking=true` 时 openai_compat 请求附带 `chat_template_kwargs: { enable_thinking: false }`（oMLX + Qwen4 实测生效）。
- `~/.luvu/chars/<id>/`：`character.json`、`soul/*.yaml`、`memory.db`、`history.sqlite`、`preferences.json` 等。
- `~/.luvu/history.sqlite`（无 active character 时兜底）、`stickers/`、`logs/main.log`（10MB 轮转 + 敏感字段 redact）、`voice_clones/`、`cosyvoice-repo/`、`models-tts/`、`install.log`、`window-state.json`。
- 设置面板可改配置并支持导出/导入配置（SettingsPanel 底部「更多」相关入口）。

## 11. 安全与隐私

- 默认无遥测；LLM / TTS / vision / embedding / ComfyUI 全部走用户自配 endpoint。
- Electron：contextIsolation on / nodeIntegration off / preload contextBridge；`luvu-asset://` 自定义协议替代 file:// 加载本地资产。
- 工具：fs 白名单根（`fs-safe`）、URL/SSRF 校验（`url-guard`）、审批策略 `policy-store`、危险动作确认、全局熔断。
- 日志敏感字段 redact（`logger.ts`）；YAML 使用 `JSON_SCHEMA` 防标签注入；sidecar URL 经 `validateSidecarUrl` 校验。

## 12. 关键架构决策（ADR 摘要，来自旧 DECISIONS.md）

| ADR | 主题 | 状态 |
|---|---|---|
| ADR-100 | 项目重定向：常驻桌面自我进化型 AI 智能体，五大能力域，hands 是灵魂 | 已采纳 |
| ADR-101 | 砍 8 项过度设计（alpha mask / 窗口散步 / 10 状态 FSM 等） | 已采纳 |
| ADR-102 | 模块边界 + 跨域事件总线 `<domain>:<verb>_<noun>` | 已采纳 |
| ADR-103 | Live2D 模型路径归属 soul/identity.yaml，不放 RuntimeConfig | 已采纳 |
| ADR-104 | 灵魂档案拆 4 个 YAML（旧 default.yaml 自动迁移） | 已采纳 |
| ADR-105 | LLM Provider 抽象：Anthropic 主路径 + OpenAI-compat + Ollama | 已采纳 |
| ADR-106 | 向量记忆使用 ChromaDB | 已被取代：实际为 per-character SQLite + 应用层 cosine |
| ADR-107 | MCP 使用官方 SDK | 已被取代：ADR-203 手写 stdio JSON-RPC client |
| ADR-200 | 从 Tauri 2 + Rust 整壳迁移 Electron + TS | 已采纳 |
| ADR-201 | TypeScript Tier 3 严格化（RFC 0001） | 已采纳 |
| ADR-202 | Attention Scheduler + 主体性 AI 循环 | 已采纳 |
| ADR-203 | 手写 MCP stdio JSON-RPC（15s timeout / crash reject / quit 清理） | 已采纳 |
| ADR-204 | 硅基生命容器重定向（四大支柱，PRD/ROADMAP v2.0） | 已采纳 |
| ADR-205 | Subagent 守护开发流程 | 已采纳 |

## 13. 旧文档去向

旧 `8c4d48a` 的 36 份文档（SILICON_LIFE_VISION / PRD / ARCHITECTURE / ROADMAP / DECISIONS / SOUL_SCHEMA / USER_GUIDE / SIDECAR_SETUP / RELEASE_v0.13~21 / CHANGELOG / RFC 0001-0002 / docs/live2d 索引等）在 `89137e8` 被整体删除；其有效内容已提炼为 `docs/` 下四份现行文档（本文件、SOUL_SCHEMA、ROADMAP、USER_GUIDE）。历史原文：`git show 8c4d48a:<path>`。
