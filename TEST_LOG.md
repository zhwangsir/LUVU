# TEST_LOG.md — LUVU

> 最后更新：2026-12-31

- 2026-12-31 **阶段 1 收尾：默认端点 / 默认模型校正 + 本地 t2v（工作树 `.worktrees/local-comfy-defaults`，分支 `feat/local-comfy-defaults`，未 commit / 未 push / 未部署）**：
  - 默认 checkpoint 校正：旧默认「GhostMix鬼混_V2.0」在任何 ComfyUI 上都不存在 → 默认图像模型改成分件式 `qwen_image_2.1_int8_convrot.safetensors`（UNETLoader + CLIPLoader(qwen_image) + VAELoader + TextEncodeQwenImage21），预设 cfg=1 / 25 步 / euler / simple（cfg>1 真机过曝发白）。预设按**精确文件名**匹配：同族但没真机验证过的权重（如 `chatrlabs\qwen-image-2.1-step90000-…`）归 unsupported，不列进「能跑」
  - 默认端点：`comfyui_endpoint=http://workstation:28390`（LB 图像池）、`comfyui_video_endpoint=http://workstation:28391`（LB 视频池，未配回落图像端点）。选 LB 是因为它有「节点类 + 权重」能力路由、`/interrupt` 只打断自己的 prompt（直连 ComfyUI 的 interrupt 是后端全局的，会误伤同机其它项目的任务）、缺能力时诚实 503
  - t2v 本地化：删除 `Wan2TextToVideoApi`（云端付费、需登录 Comfy 账号），改本地 MiniMax H3 导演台节点（`MiniMaxH3Director` + `CreateVideo` + `SaveVideo` mp4/h264）；`timeline_data` 必须 v5 + `editMode=segment` + `segments[0].prompt`（空串 / v4 `global.prompt` 都被节点忽略）；seed 钳 INT32；**workflow 里不再有任何 `*Api` 节点，也不做静默回退**
  - 新增 `services/comfyui/preflight.ts`：提交前校验节点类与权重文件，缺失就明确报错（带当前可选清单），不静默换模型、不回退云端付费 API；产物全部下载失败也抛错
  - `client.ts`：出图 / 出片两个端点单例；取消改为 pid 作用域（`cancelPrompt`：先确认自己的 prompt 在 running/pending，再发 `/interrupt {prompt_id}` 或 `/queue {delete:[pid]}`，查不到就一个中断请求都不发）；下载超时覆盖**读 body 全过程** + 网络类失败重试 3 次（真机踩坑：body 阶段 `read ETIMEDOUT` → undici `terminated`，t2i 曾在 124.9s 断过一次）
  - UI（创作工坊）：模型 / sampler / scheduler / steps / cfg 留空即用 main 侧预设；t2v 表单换成本地视频模型 + 比例 + 时长 + seed；显示视频端点与 unsupported 提示
  - 测试：`workflows.test.ts` 重写（30 例）、`client.test.ts`（19 例）、新增 `preflight.test.ts`（14 例）、`config-store.test.ts` / `builtin-creative.test.ts` 补默认端点与预检用例；`m7-e2e.smoke.test.ts` 改成**默认配置 + LUVU 自己的代码路径**（t2i / sticker / t2v）
  - 验证（macOS arm64，Node 24 / pnpm 10）：
    - `pnpm typecheck` exit 0
    - `pnpm test`：**62 文件 passed / 5 skipped；888 passed / 9 skipped（897 用例）**
    - `pnpm -F luvu-electron build` exit 0；`npx playwright test e2e/launch.spec.ts`：2 passed（真 Electron 启动 + IPC ready）
    - `SMOKE_TEST=1` `m7-e2e.smoke.test.ts`：3 passed（默认配置真机出图 / 出片）
      - t2i：`http://workstation:28390` + `qwen_image_2.1_int8_convrot.safetensors`，prompt_id `85f9caa2-41ca-493e-9cf9-c07e177f05d7`，26.3s，1024×1024 PNG 2180.1 KB
      - sticker（builtin `creative_generate_sticker` 同款 workflow）：prompt_id `2cef3a71-7475-4ce9-a9fa-884de83e345c`，11.2s，PNG 1384.6 KB
      - t2v：`http://workstation:28391` + `MiniMax_H3_FL2VA_pruned_nvfp4.safetensors`，prompt_id `0b0e011f-c386-424f-b118-e1ba17ca8f2a`，33.3s，864×480 / 24fps / 56 帧 / 2.33s / h264+aac / 0.89 MB（抽帧目检与提示词一致）
    - 真应用（空白数据目录 = 纯默认配置）核对：`status()` 返默认端点 + `video_ok=true`；`listCheckpoints()` 3 个能跑（默认排第一）+ 21 个 unsupported；`listVideoModels()` 1 个能跑 + 9 个 unsupported
  - 未做：git commit / push / tag / Release / 部署（需用户单独确认）；ToIV 在用的 8188/8189 未改配置、未中断任务（复查队列 running=0 pending=0）

- 2026-12-28 **v0.23 开发中批（工作区改动，未 commit / 未 push / 未打 tag）**：
  - 方向1 记忆与 RAG 真落地：
    - `embeddings.ts`：`embedTextDetailed`（真 OpenAI-compat `/v1/embeddings`；未配/失败回退 32 维 hash + 30s 冷却）、`getRealEmbeddingDim`（按 endpoint+model 缓存维度）、`fallbackEmbedding` 移入（消除与 memory-extractor 的循环依赖）
    - `memory-extractor.ts`：LLM 结构化记忆抽取（JSON 数组、最多 5 条、importance 钳制 0.3~0.95、文本去重；LLM 未配/失败/不可解析回退正则启发式）；`buildRagContext` 异步 + 真模式过滤 score ≤ 0.05 命中；`ensureMemoryEmbeddings` 自动重嵌入旧 32 维 hash / 空向量记忆（并发复用，全部匹配时零 embedding 请求）；`dailyReflection` LLM 第一人称总结（未配 LLM 用确定性统计摘要兜底，按本地自然日幂等）；`startDailyReflectionScheduler`（启动 60s 后检查 + 每 30 分钟）
    - `attention/index.ts`：跨灵魂 event 写 embedding（v0.23 前为空数组）；`builtin.ts` creative 出图记忆改 `await embedText`；`ipc/memory.ts` memoryAdd 自动补 embedding + ragContext await；`ipc/llm.ts` RAG 注入 await + 3s 超时 + renderer 已注入时跳过（避免双 embedding 请求 / prompt 重复两段记忆）；`main/index.ts` 启停每日反思定时器；`dialog.ts` fetchRagContext 超时 800ms→2500ms
    - UI：设置→大脑新增「记忆检索 (Embedding)」endpoint/model 配置；设置→灵魂新增「长期记忆」区块 +「生成今日反思」按钮；`api.ts` dailyReflection 返回类型补 reflection
    - 测试：新增 `memory-extractor.test.ts`（21 例）、扩展 `embeddings.test.ts`（+3 例）、`attention/index.test.ts`（异步 mock embedding + 抛错降级 1 例）、`openai-compat-tools.test.ts`（+2 例）、`m8-closed-loop.smoke.test.ts` 异步化
  - 快赢包：
    - OpenAI-compat tool_calls 严格序列：`tool_results` 类型（channels/llm、api、llm/types）+ dialog `runTools` 回传真实 `name`/`arguments` + `openai-compat.ts` assistant.tool_calls 原样回填（缺省兜底 unknown/{}，向后兼容）
    - 文档：旧 36 份文档（8c4d48a）提炼为 `docs/{README,ARCHITECTURE,SOUL_SCHEMA,ROADMAP,USER_GUIDE}.md`，旧文档保持删除；校正 README / DEVELOPMENT（sidecar 不自动拉起、数据目录 chars、dialog ComfyUI 已集成、remote/可见性、旧文档去向）；sidecar README / install.sh 校正；`scripts/self-diagnose.sh` 改为 Electron 版；Onboarding / Settings / RVC-VOICES 端口统一 5050；character-store 过时 TODO 注释更新
    - `MotionFactoryPanel.vue` 接线：App.vue 状态 + onMenuSelect('motion-factory') + 设置「更多」按钮 + 托盘菜单项 + passthrough 关闭
  - 验证（macOS arm64，Node 24.23.0 / pnpm 10.33.2；本机 `~/.npmrc` 代理 127.0.0.1:7892 失效，本次命令用 `NPM_CONFIG_USERCONFIG=/tmp/luvu-empty-npmrc` 直连，未改用户配置）：
    - `pnpm typecheck` exit 0
    - `pnpm test`：**51 passed / 5 skipped（56 文件）；715 passed / 7 skipped（722 用例）**（v0.22 基线 688 → +27）
    - `SMOKE_TEST=1` `m8-closed-loop.smoke.test.ts`：3 passed（真 better-sqlite3 异步 notify + planner 读回）
    - `pnpm build` exit 0；`pnpm -F luvu-electron e2e`：3 passed（launch 2 + multi-soul 1）
  - 未做：git commit / push / tag / GitHub Release（需用户单独确认）；打包图标素材待用户提供。

- 2026-08-27 项目管家文档治理：项目根目录收敛为 5 件套，旧文档归档。
- 2026-10-09 **多灵魂同框「非 active 0 像素」修复（c537e1a 之后的补丁，待 commit）**：
  - 现象：真机验证（models-library 碧蓝航线 40 模型入库后，Playwright 真 IPC 建 3 角色 mount）发现三个实例 data-state 全 ready，但**只有 active 有像素**，非 active 画布 0 像素；切 active 后旧 active 从画面消失
  - 定位：renderer console 刷 `WebGL INVALID_OPERATION: bindTexture/bindBuffer/drawElements`；最小复现实验（3 个 PIXI.Application 各载一模型 → 只有最后加载的有像素；单 Application 多模型正常）锁定根因 = **pixi-live2d-display 的 CubismShader_WebGL 模块级单例只在模型加载时 setGl，逐帧 draw 不重指**，多 WebGL context 下单例被最后加载者独占
  - 修复：`avatar/render/cubism-multi-context.ts` —— 每 app renderer prerender 时按 WeakMap 缓存把「每 context 一份 _shaderSets」换进单例（零重编译）；`CubismShader_WebGL` 在 ES 构建有导出，**未改库文件**；类型 shim `renderer/src/types/pixi-live2d-display-cubism4.d.ts`
  - 验证：重建后同框 3 灵魂全部渲染（截图 `Z:\PC\new model\verify-screenshots\`，Q3 视觉档位正常）；新增 swapShaderContext 单测 5 例；全量回归 typecheck ✓ / 688 单测 ✓ / e2e 3 ✓（multi-soul e2e 加了像素报告输出）
- 2026-10-09 **M8 收口批（v0.22.0）**，全量验证在 Windows 工作机（Node 24.20）：

  **单测（vitest）**
  - 全量 `pnpm -r test`：**683 passed / 7 skipped / 0 failed**（52 文件；skip 为 SMOKE_TEST=1 门控的闭环/集成 smoke）
  - 新增 `avatar/layout.test.ts` Q3 视觉强调 4 例（active 满强度 / 非 active 后退档 / N=1 等价 / 数值合理域）
  - 新增 `services/comfyui/workflows.test.ts` 10 例（t2v DynamicCombo 点号键 + seed INT32 钳制 + SaveVideo 结构；i2v 节点链 + euler_ancestral 默认锁定；t2i/i2i/sticker/background 回归保护）
  - 新增 `services/comfyui/client.test.ts` 3 例（fetch 打桩：SaveVideo 输出收集、「完成但 0 输出」富错误、submit node_errors 快速失败）

  **typecheck**：`tsc -p tsconfig.node.json` + `vue-tsc -p tsconfig.web.json` 全绿。

  **E2E（Playwright，真 Electron）**
  - `launch.spec.ts` 2/2 passed（既有回归）
  - 新增 `e2e/multi-soul.spec.ts` passed：真 IPC 建 2 角色 → switch/setMounted → reload boot → 舞台多实例同框 → Q3 视觉档位断言 → active 热切换翻转 → 不崩（2.4s）
  - 备注：e2e 需要 `pnpm build` 先产出 out/；曾因 build 实际未执行（子进程 pnpm 不在 PATH 的假成功）误判「Electron exit 1」，与代码无关

  **真机 smoke（workstation ComfyUI LB `100.68.100.90:8188` 经 Tailscale，单后端 gpu0-alt / RTX PRO 6000 Blackwell 102GB；低强度单发，未动 LB 池配置）**
  - **i2v 端到端 PASS**：LUVU 真 builder 产物（CheckpointLoaderSimple wan2.2-i2v-rapid-aio-v10 + WanImageToVideo + KSampler(euler_ancestral) + SaveAnimatedWEBP）→ status success，出片 `luvu_i2v_*.webp`（animated，输出落 history 的 images 键，extractImages 可收）
  - i2v 关键发现：**uni_pc 采样器三次复现 cusolver INTERNAL_ERROR**（KSampler 阶段，显存充足仍崩，Blackwell sm_120 + 新 torch 栈上游问题）；euler_ancestral 同参数通过 → workflow 默认采样器已改并单测锁定
  - **t2v 验证到执行层**：DynamicCombo v1 点号键格式修复后通过全部校验（此前 400 required_input_missing model.duration/resolution/ratio；seed 超 INT32 也已修），提交后执行报 `Unauthorized: Please login first`——集群 ComfyUI 未登录 Comfy 账号（API 节点要求），属账号/成本决策非代码问题
  - 定位过程产物（/tmp 临时脚本，不入库）：最小 PNG 上传 + 真 builder TS 直跑（Node 24 type-stripping）
