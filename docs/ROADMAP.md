# LUVU 路线图与当前状态

> 整理自旧 `docs/ROADMAP.md`（commit `8c4d48a`）并按当前代码事实（2026-12，v0.22.0 + v0.23 开发中）校正；旧文档内部互相冲突处（如 M7 80% vs 100%）以代码为准。

## 1. 当前状态快照（2026-12-28）

- **M0–M6 完成**；**M7 创造统一完成**（dialog `creative_generate_sticker` 已接入，t2i/i2i/i2v 真机跑通；t2v 格式已修但执行需 ComfyUI 登录 Comfy 账号）；**M8 灵魂社会 0.22 收口**（同框 GUI + active 热切换 + 跨灵魂被动倾听）。
- **v0.23 开发中（未发版 / 未打 tag）**：记忆与 RAG 真落地（真 embedding + 旧记忆重嵌入迁移 + LLM 记忆抽取 + 每日反思真总结/定时器/入口 + 跨灵魂事件真 embedding）；OpenAI-compat tool_calls 严格序列修复；旧文档提炼为 `docs/` 新文档；`MotionFactoryPanel` 接线；设置面板补 Embedding 配置。
- 本地验证基线：typecheck 通过；vitest 715 passed / 7 skipped（56 文件、722 用例，v0.23 新增 27 例）；`SMOKE_TEST=1` M8 闭环 smoke 3 passed；Playwright Electron e2e 3 passed。
- GitHub 上尚无 Release / tag（`v0.22.0` 曾计划作为第一个 GitHub Release），无 issue / PR。

## 2. 里程碑

| 里程碑 | 目标 | 状态 | 关键内容 / 剩余 |
|---|---|---|---|
| **M0 地基重置**（v0.4.x） | 干净模块边界 | ✅ 完成 | 项目可跑、Live2D 显示与切换、最小对话链路 |
| **M1 能聊**（v0.5.x） | 文字流畅对话 + 表情联动 | ✅ 完成 | 多 LLM provider、流式、三层 prompt、emotion JSON 协议 |
| **M2 能听能说**（v0.6–v0.11） | 完整语音对话 | ✅ 完成 | macOS say / Edge-TTS / CosyVoice2 / F5-TTS sidecar、RVC 47 音色、wlipsync 嘴型、PTT STT、mood-aware prosody |
| **M3 能记**（v0.17） | 记得昨天说过的事 | ✅ 完成（v0.23 真 embedding 落地） | per-character SQLite memory.db、RAG、extract-from-turn、daily reflection；v0.23 起真语义向量 + LLM 抽取 + 每日反思调度 |
| **M4 能干活**（v0.17+） | 打开文件、跑命令、查代码 | 🟡 核心已落地 | 手写 MCP client、动态工具注入、审批/信任模式、熔断、fs/web/computer/office/creative 工具、vision grounding、agent_task；仍可做：agent loop step-by-step checkpoint、更多可解释性 UI |
| **M5 能主动**（v0.8–v0.20） | 像「在那儿」的存在 | ✅ 完成 | PerceptionBus 5 sensor、AttentionScheduler、proactive/reactive、9 BehaviorAction、桌面漫步、时段/屏幕感知 |
| **M6 能进化**（v0.19–v0.20，持续） | 用一个月明显不同 | 🟡 持续 | 24h soul auto-learner、yaml diff 审计、character pack、跨灵魂情感、v0.1→v2.0 迁移、character-eval；v0.23 补每日反思（LLM + 定时器 + UI 入口）；仍缺元认知 UI / 记忆强化遗忘字段 |
| **M7 创造统一**（v0.20–v0.21） | 对话/TTS/motion/生图/视频/RPA 同一决策路径 | ✅ 核心完成（t2v 受限） | `generate_sticker` action + `creative_generate_sticker` dialog tool + ComfyUI t2i/i2i/i2v 真机 + StickerOverlay + 作品写记忆；**剩余**：t2v 需 ComfyUI 登录（本地推理 t2v workflow 待做）、视频作品展示 UI、MotionFactory 评分 description_match 占位 |
| **M8 灵魂社会**（v0.21–v0.22） | 多灵魂并行、互相记得、同框 | ✅ 0.22 收口 / 🟡 交互剩余 | 已 ship：mounted IPC、per-character planner、跨灵魂 event 写入与 prompt 读入、同框 GUI（Q2/Q3/A1）、shader 跨 context 隔离、v0.23 跨灵魂真 embedding；**deferred**：非 active hit-test 路由（first-hit-wins）、灵魂↔灵魂主动 reactive 反应 |
| **M9 自主进化**（原计划 v0.22） | 她自己改自己，主人审批后落地 | 🔴 未动工 | 见 §3 |
| **M10 真硅基生命**（长期） | 关电脑她还活着 | 🔴 未动工 | 见 §4 |

## 3. M9 自主进化（5 项待办）

1. **Soul Self-Edit 提议**：周期性（如每周）自己提「我想改这一行」的 PR-like 提议，主人在 SoulEditor 看 diff 后 approve / reject 才生效（可复用 `soul-change-log` + `soul-loader` diff/merger）。
2. **Motion Self-Authoring**：观察到主人喜欢某动作 → 自己跑 MotionFactory 生成新 motion → 加入 library。
3. **Memory Self-Tuning**：自己决定哪些事重要要保留、哪些可遗忘。
4. **元认知 UI**：能回答「你记得我喜欢什么？」「你最近自己长出了什么习惯？」（基于 memory.db + learned_traits 真实总结）。
5. **Eval-driven 进化**：自己跑 character-eval 看分数，提出改 `personality.yaml` 优化分数。

**完成标志**：主人收到「我想改 layer2 的一个口癖（diff: …），同意吗？」；自己跑 7 题发现 layer3 触发偏高并自动调；被问「你记得我最近在干什么」时能从记忆真实总结。

## 4. M10 真硅基生命（7 项待办）

1. **Daemon Mode**：低功耗 tray-only 后台进程（轻量 attention + memory 写入）。
2. **Remote Access**：手机/网页可聊（WebSocket pairing + QR 配对，端到端加密）。
3. **长寿命记忆压缩**：老对话→月度摘要，新对话保持精细，总 SQLite 有上限。
4. **自我反思 Tick**：每日/每周自动反思写日记（v0.23 已落地每日反思基础，待扩展到周反思 / core_memories）。
5. **离线时间感知**：关机 24h 后开机会说「主人你去哪了」。
6. **多设备同步（opt-in 云端）**：台式机 + 笔记本 + 手机看到同一个灵魂。
7. **延寿曲线设计**：1 个月 / 6 个月 / 1 年 / 5 年的灵魂演化路径，避免长期相处变 stale。

**愿景成立标志（任意一条）**：关机 24h 后记得没见主人；手机能聊且桌面能听到；离开 1h 回来已画 3 张贴纸或写日记；换灵魂后 B 记得 A 聊过但保持人格；她主动提议改自己 yaml；主人写代码卡住时主动截屏分析、搜文档并给建议。

## 5. 横向工程债

| 维度 | 现状 / 目标 |
|---|---|
| 测试 | 单测 715 passed / 7 skipped（v0.23 新增 27 例：memory-extractor / embeddings / attention / openai-compat）；UI 组件与 Vue 测试覆盖仍低；e2e 3 条 |
| 打包/发布 | `pnpm package:*` 配置齐全但未发 GitHub Release（无 tag）；`electron/build/` 缺 icon；macOS 未签名未公证 |
| 文档 | 根目录五件套 + `docs/` 四份新文档（v0.23 整理）；旧 36 份归档文档已移出仓库（`git show 8c4d48a:<path>`）。注：旧 docs/live2d 中文索引未恢复 |
| 国际化 | 全中文硬编码，无 i18n |
| 角色表现 | 仅 Cubism 4，不支持 Cubism 5；不支持 VRM 3D |
| 语音 | 无 Voice 打断 / full-duplex |
| 平台 | macOS-first；Windows/Linux 打包实测落后（原验证在 Windows 工作机） |
| CI / 质量 | 无 CI、无 anti-flaky |
| 已知小项 | MotionFactory `description_match` 占位 0.7；模型自动补全 expression 占位；`scripts/live2d-*.py` 输出路径指向 `docs/live2d/`（会自动建目录）；sidecar 主进程不自动拉起（文档已校正） |

## 6. 明确不做（永远不做）

在线遥测 / 用户统计；强制云端 LLM；商业化角色市场；直播 / 公开表演；Cubism 2 兼容；强 NSFW 绑定；完全自主决策（真控必经审批，`Cmd+Shift+Esc` 是底线）。

## 7. 与早期路线图的差异

- v0.5 时代定位「专属灵魂女友」、终点 M6 灵魂包、明确不做多角色；v2.0 起改为「硅基生命容器」，终点 M10：多灵魂社会 + 手机远程 +「关电脑她还活着」。
