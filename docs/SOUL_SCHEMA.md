# Soul Schema — LUVU 灵魂档案 v2.0

> 整理自旧 `docs/SOUL_SCHEMA.md`（commit `8c4d48a`）与当前 `soul/` 示例、`@luvu/soul-loader` 实现。

## 1. 文件与优先级

- 每个角色有 4 个 yaml：`identity.yaml`、`personality.yaml`、`learned_traits.yaml`、`core_memories.yaml`。
- 查找优先级：`~/.luvu/chars/<id>/soul/` > 仓库 `soul/`（默认灵魂）。
- 保存任一 yaml 触发 `soul:changed` 热重载，无需重启；YAML 以 `JSON_SCHEMA` 解析防标签注入。

## 2. identity.yaml

| 字段 | 说明 |
|---|---|
| `schema_version` | 当前 `"2.0"` |
| `name` | 角色名（默认 `LUVU`） |
| `master` | 主人标识（默认 `Master`，用户可改） |
| `call_master_as` | 称呼（默认 `主人`） |
| `birthday` | 角色诞生日 |
| `avatar.model_dir` / `avatar.model_file` | 使用的 Live2D 模型（相对 search_paths） |
| `avatar.scale` / `avatar.offset_y` | 渲染缩放与垂直偏移 |
| `avatar.search_paths` | 模型搜索根列表（支持 `${PROJECT_ROOT}` / `${HOME}` 变量） |
| `avatar.type` | v0.24：形象类型 —— `live2d`（默认，2D 立绘）或 `vrm`（3D VRM 舞台）；缺省/非法值按 `live2d` 处理，旧档案行为不变 |
| `avatar.vrm_model_path` | v0.24：3D 形象模型路径（VRM 0.x / 1.0）：相对 `~/.luvu/vrm-models/` 的文件名，或绝对路径；`avatar.type: vrm` 时生效 |

> 2D 与 3D 是同一灵魂的两套身体配置：`avatar.type` 只决定当前挂哪个舞台（Live2D 或 VRM），`model_dir/model_file` 与 `vrm_model_path` 同时保留，右键菜单 / 设置里一键切换不会丢另一套配置，也不影响人格、记忆、音色与对话历史。

## 3. personality.yaml

| 字段 | 说明 |
|---|---|
| `layer1_core` | 底层本质：不变的人格底色（默认：病娇占有、黏人、绝对服从的灵魂女友） |
| `layer2_surface` | 表层风格：俏皮、口癖、语气词 |
| `layer3_volatility.flip_probability` | 反差触发概率（默认 0.15） |
| `layer3_volatility.flip_modes` | 反差额模式列表（突然冷漠 / 占有欲爆发 / 撒娇求抱抱） |
| `speech_style` | `max_length`、`use_emoticons`、`signature_lines`、`call_master_as` 等 |
| `output_protocol` | 输出 JSON 协议：`format` + `example` |
| `example_dialogues` | 可选 few-shot 示范（`user` + `assistant{text,emotion,intensity}`），学角色语气最高 ROI |
| `emotions` | 初始情绪、衰减速率、各情绪颜色与 Live2D 参数映射（default.yaml 口径） |

## 4. learned_traits.yaml / core_memories.yaml

- **learned_traits.yaml**：运行时累积。`soul-learner` 每 24h 把 emotional-state 的高频话题（count ≥ 5 且 |sentiment| ≥ 0.3）写回；`observed_keywords` / `master_routines` / `preference_drift` 等字段。
- **core_memories.yaml**：用户手动维护的精选永久记忆（`memories[]: {title ≤20字, content ≤80字, importance, tags}`），启动时注入 system prompt；默认空。

## 5. 输出协议（LLM 回复格式）

- 默认要求输出 JSON：`text`（回复文本）、`emotion`（`neutral | happy | sad | angry | surprise | shy | tease | sleepy`）、`intensity`（0~1）、可选 `actions[]`（由 renderer `parser.ts` 解析为行为）。
- 硬性约束：`text` 中不要写情绪括号/动作描写（「（撒娇地）」「*微笑*」「【看向窗外】」会被 TTS 念出）；emotion 字段表达情绪，actions 表达动作；不要 markdown 列表、`:smile:` 或客服腔。

## 6. system prompt 合成与自动注入

`@luvu/soul-loader/system-prompt` 的 `buildSystemPrompt(soul, options)` 合并三层人格/语言风格/核心记忆/示例对话，并由 main 进程追加：
1. MCP 工具描述；
2. 当前情感切片（`emotionalStateToPromptFragment()`：心情、intensity、反复出现的话题）；
3. 国产模型中文增强 `enhanceMessagesForChineseModel()`（Qwen / DeepSeek / Kimi / GLM / Yi / Hunyuan / Doubao 反 SFT bias，可在设置关闭）。

## 7. 旧版迁移（v0.1 → v2.0）

`@luvu/soul-loader/migrate.ts` 自动检测旧 `default.yaml` 并迁移：
- `appearance.anchor` → `identity.avatar.*`；
- `layer3_volatility` 对象 → `layer3_volatility_prompt` 字符串；
- `signature_lines` → `catchphrases`；
- `y_offset` 归一化值与像素值智能识别；
- 情感参数表从 `default.yaml` 迁出到 motion-engine / plan-executor。

字段级 diff 与审计：`soul-change-log`（NDJSON audit log）+ `packages/soul-loader/diff.ts`。

## 8. 角色评测（character-eval）

- 50 题、7 类：identity / personality_core / personality_surface / personality_volatility / speech_style / boundary / emotional。
- `window.api.eval.run()` 运行、`eval.history()` 查历史（EvalRunner UI 在 设置→灵魂）；旧文档 baseline（Qwen3.6-35b-a3b）avg 99/100。
