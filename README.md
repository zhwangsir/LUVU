# LUVU

硅基生命容器：Electron 桌面端。版本 0.22.0（v0.23 开发中，未发版）。维护中。

> 最后更新：2026-12-28

## 身份与远程

- 前身 TiaLynn，2026-07-04 正名为 LUVU
- 远程仓库：https://github.com/zhwangsir/LUVU （origin，main 分支；公开）
- 许可：MIT（第三方资产声明见 LICENSE；Live2D 模型不在仓库内分发）

## 文档

- 根目录五件套：README / AGENTS / DEVELOPMENT / STATE.json / TEST_LOG
- `docs/`（旧 36 份文档在 89137e8 移出仓库，内容已提炼为现行文档；历史原文可用 `git show 8c4d48a:<path>` 查看）：
  - [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 愿景 / 四大支柱 / 五大域 / 记忆 RAG / 工具 / 创造 / ADR
  - [docs/SOUL_SCHEMA.md](docs/SOUL_SCHEMA.md) — 灵魂档案 schema v2.0 与迁移
  - [docs/ROADMAP.md](docs/ROADMAP.md) — M0–M10 路线图与当前状态
  - [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — 安装 / 上手 / 权限 / 数据目录 / sidecar / 排障

## 四大支柱（0.21 口径，保留原 README 事实）

1. 灵魂可换：多角色 memory / 历史 / 立绘 / 语音；三层人格；跨机迁移；多灵魂并行（同框 GUI + 跨灵魂情感，0.22 收口）
2. 真控计算机：Planner → nut-js 鼠键 + vision + agent loop + 全局熔断
3. 创造：ComfyUI 出图/视频 → 桌面 sticker（t2i/i2i/i2v/t2v 全部本地真机跑通；t2v 走本地 MiniMax H3 导演台节点，不调用云端付费 API）
4. 主体性：5 sensor → AttentionScheduler → BehaviorPlanner → BehaviorAction

## 五大域

avatar（Live2D 2D + VRM 3D 双舞台 + 透明置顶）/ brain（多 LLM provider + RAG）/ presence（TTS sidecar + RVC）/ hands（MotionFactory + agent + Comfy）/ attention（PerceptionBus）

## 启动

前置：Node >= 20，pnpm >= 9。可选 Python 3.10+ 给 TTS sidecar。

pnpm install 后 pnpm dev。根脚本还有 build / typecheck / test / package:mac|win|linux。

首次配本地 LLM（设置 → 大脑，或 Onboarding）；可选 Live2D 与 sidecar。默认灵魂在 soul/。

### Live2D 模型（不入仓，需要自己获取）

仓库不含 Live2D 模型（`.gitignore` 排除 `electron/models-library/`、`HuTao-Live2D/`、`public/live2d/`）。新克隆后：

1. `python3 scripts/live2d-fetch-samples.py` — 从 Live2D 官方 sample-data 下载示例模型到 `public/live2d/samples/`（需联网）
2. `python3 scripts/live2d-install-recommended.py`（或 `scripts/live2d-install-all.py`）— 安装到 `electron/models-library/`
3. 重启 / 重扫模型，或在运行时把模型 `.zip` / 目录拖进窗口

模型授权见 LICENSE 与 Live2D 官方条款（HuTao 等第三方模型仅个人使用，不要分发）。

### 3D 形象 VRM（可选，不入仓）

同一灵魂可同时拥有 2D Live2D 与 3D VRM 形象（`three` + `@pixiv/three-vrm`，均 MIT；支持 VRM 0.x / 1.0）：

- **切形象**：右键人物 →「切到 3D 形象 (VRM)」/「切到 2D 形象 (Live2D)」，或 设置 → 立绘 →「3D 形象 (VRM)」。只改灵魂档案 `avatar.type`（`live2d` 默认 / `vrm`）与 `avatar.vrm_model_path`，同一灵魂 / 记忆 / 音色不变。
- **装模型**：把 `.vrm` 拖进窗口，或 设置 → 立绘 → 3D 形象 →「选择 .vrm 文件…」，复制进 `~/.luvu/vrm-models/`（`*.vrm` 已进 `.gitignore`，不入库）。
- **3D 能力**：口型（wlipsync 五元音 → aa/ih/ou/ee/oh）、情绪表情（happy/angry/sad/relaxed/surprised）、自动眨眼、呼吸、视线跟随鼠标、程序化动作（点头/摇头/挥手/开心弹跳/害羞/惊讶/困倦/眨眼歪头）、模型内嵌 glTF 动画（如有）；滚轮缩放 / 拖拽 / 右键 / 透明区穿透与 Live2D 一致；缺模型显示明确提示卡片而不是白屏。
- **多 VRM 同框（扩展）**：默认单灵魂；mounted 里 `avatar_type: "vrm"` 且有 `vrm_model_path` 的多个角色可横排同框（不与 Live2D 混排）。
- **开发验证**：`pnpm -F luvu-electron fetch-vrm-sample` 把 three-vrm 自带 MIT 示例 VRM 下载到 `electron/e2e/.fixtures/`（gitignore，不入库），随后 `pnpm -F luvu-electron e2e` 跑真机验收。

### TTS sidecar（可选）

`bash sidecar/install.sh`（或 `--minimal`）→ 手动启动 `cd sidecar/qwen-tts-server && source .venv/bin/activate && uvicorn main:app --port 5050` → 设置 → 声音 填 `tts_sidecar_url`。
注意：主进程目前不会自动拉起 sidecar；不配时回退 macOS `say`。

## 注意

默认无遥测。LLM / TTS / vision / embedding / ComfyUI 走用户自配 endpoint。不分发角色资产。远端只有 GitHub 一个 remote。

## 用户接触面

- 资源商店：Live2D / RVC / 在线 repo 浏览安装
- 角色 picker：切灵魂；M8 mount 多灵魂并行入口
- 创作工坊（M7）：ComfyUI 出图 / 图生图 / 文生视频 / 图生视频（默认端点 + 默认模型开箱可跑；t2v 本地推理，不走云端付费 API）
- 动作工坊：prompt → LLM 生成 motion3.json（设置 → 更多 → 动作工坊 / 托盘菜单）
- 长期记忆：LLM 自动抽取 + 真 embedding RAG（设置 → 大脑 → 记忆检索 配置 embedding endpoint/model）+ 每日反思（设置 → 灵魂 → 长期记忆）
- Spotlight、设置面板（LLM / TTS / RVC / vision / attention / MCP）

## 架构摘要

Renderer：Vue 3 + Pinia + PixiJS Live2D + three / @pixiv/three-vrm（VRM 舞台按需异步加载）。Main：LLM 路由、SQLite per-character、PerceptionBus、ComfyUI client、agent loop。Sidecar（可选 Python）：edge-tts / CosyVoice / F5-TTS / RVC。

## 版本路线（DEVELOPMENT / 原 README）

M0-M6 完成；M7 创造完成；M8 灵魂社会 0.22 收口（多灵魂同框 GUI：Q2 同框 + Q3 视觉强调 + active 热切换；跨灵魂情感闭环）；M9/M10 规划中。v0.22.0 将是第一个 GitHub Release。

### 近期变化（v0.23 开发中，未发版 / 未打 tag）

- **VRM 3D 舞台（v0.24）**：新增 `VRMStage / VRMInstance / VRMRenderer / vrm-expression / vrm-gestures` 与主进程 `vrm-library` / `vrm:*` IPC；同一灵魂 2D ↔ 3D 切换（右键菜单 / 托盘 / 设置 / 缺模型卡片一键切回）；表情与五元音口型接 VRM `expressionManager` / VRM 0.x `blendShapeMaster`；呼吸·眨眼·视线跟随·程序化动作·内嵌动画；缺模型明确提示；可选多 VRM 同框；示例 VRM 本地下载不入库。
- 记忆与 RAG 真落地：OpenAI-compat `/v1/embeddings` 真语义向量 + 旧记忆自动重嵌入迁移 + 跨灵魂事件真 embedding；LLM 结构化记忆抽取（失败回退启发式）；dailyReflection 真总结 + 主进程定时器 + 设置入口；设置面板新增 Embedding 配置。
- OpenAI-compat tool_calls 严格序列修复（回流 tool_results 时保留真实 function.name / arguments）。
- 旧文档提炼为 `docs/` 四份现行文档；校正 README / DEVELOPMENT / sidecar 文档与代码不一致处（sidecar 不自动拉起等）。
- 动作工坊 `MotionFactoryPanel` 接线（设置 → 更多 / 托盘 / onMenuSelect）。

## 资源占用（原 README）

electron/models-library 可达数 GB；~/.luvu/chars 每角色 memory/history；sidecar venv 可选数 GB。
