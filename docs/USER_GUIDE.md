# LUVU 用户指南

> 整理自旧 `docs/USER_GUIDE.md` / `SIDECAR_SETUP.md` / `INSTALL.md`（commit `8c4d48a`）并按当前 Electron 代码校正（2026-12）。

## 1. 安装与启动

**前置**：Node.js ≥ 20（推荐 22+）、pnpm ≥ 9；可选 Python 3.10+（TTS sidecar）；macOS / Windows / Linux（macOS-first）。

```bash
pnpm install          # 安装依赖（首次会下载 Electron 二进制，约 100MB+）
pnpm dev              # 开发模式启动（构建 packages 后 electron-vite dev）
pnpm build            # 生产构建到 electron/out/
pnpm typecheck        # 类型检查
pnpm test             # 单测
pnpm package:mac      # 打包 dmg（未签名；win/linux 同理）
```

- 首次运行如遇 `~/.npmrc` 代理失效导致 pnpm ECONNREFUSED：确认本地代理端口是否在运行，或临时用 `NPM_CONFIG_USERCONFIG=/dev/null pnpm install` 直连。
- 换 Node/Electron 版本后若 `better-sqlite3` 报 `NODE_MODULE_VERSION` 不匹配：`pnpm -F luvu-electron rebuild`。
- 打包 DMG 未签名时 macOS Gatekeeper 拦截：系统设置 → 隐私与安全性 → 「仍要打开」，或 `xattr -dr com.apple.quarantine /Applications/LUVU.app`。

## 2. 首次配置（Onboarding / 设置面板）

1. **LLM（必需才可对话）**：设置 → 大脑：提供商（openai_compat / anthropic / ollama）、Endpoint（如 LM Studio `http://127.0.0.1:1234`、Ollama `http://127.0.0.1:11434/v1`）、Model、API Key（本地可留空）、max_tokens（thinking 模型如 Qwen3 / DeepSeek-R1 建议 8000~16000+）。
2. **Embedding（可选，记忆语义检索）**：设置 → 大脑 → 「记忆检索 (Embedding)」选协议并填 Endpoint（+ Model）。`OpenAI 兼容` 走 `/v1/embeddings`（如 `nomic-embed-text`、`bge-m3` 等）；`f16le 自定义` 走 POST `/embed`（请求 `{"texts":[...],"query":bool}`，响应 `{"dim":512,"format":"f16le","vectors":[base64]}`，如 workstation:8388 的 bge-small-zh-v1.5）。留空则使用 32 维 hash 兜底（弱匹配）。
3. **Live2D 模型（可选但建议）**：见 §3。
4. **语音 TTS / ASR（可选）**：设置 → 声音：
   - TTS 方案选 `OpenAI 兼容 TTS` 填 Endpoint + Model（如 VoiceStudio `omnivoice`；默认不发 Bearer，填 `tts_api_key` 或环境变量 `LUVU_TTS_API_KEY` 才附带）；`sidecar` 模式见 §5；`macos_say` 为本地兜底；`none` 关闭。
   - ASR 方案默认 `OpenAI 兼容 ASR`：填 Endpoint（如 Qwen3-ASR `http://host:3910`，或 VoiceStudio 3900 的 `/v1/audio/transcriptions`）+ Model + Language；默认不发 Bearer（`asr_api_key` / 环境变量 `LUVU_ASR_API_KEY`）。失败会在输入框和 toast 明确报错，不会悄悄改用 Web Speech；`web_speech` 需手动选择（可能走云端）。
   - 语音输入：点输入框麦克风开始录音，再点一次结束并自动发送（最长 60s）。
   - 播报打断（barge-in 第一版）：默认开启，播报中检测到连续约 180ms 人声即停播并自动转入聆听；无回声消除，外放建议戴耳机，可在 设置→声音 关闭 `voice_barge_in`。
   - 延迟显示：每轮语音结束后，设置→声音 的「上次语音链路延迟」与状态灯 TTS hover 会显示 录音结束→识别文本 / 识别完成→LLM 首字 / LLM 完成→开始出声 / 整轮总时长。

## 3. Live2D 模型（不入仓）

仓库不包含 Live2D 模型（`.gitignore` 排除 `electron/models-library/`、`HuTao-Live2D/`、`public/live2d/`）。新克隆后：

```bash
python3 scripts/live2d-fetch-samples.py          # 从 Live2D 官方 sample-data 下载示例模型到 public/live2d/samples/
python3 scripts/live2d-install-recommended.py    # 安装推荐模型到 electron/models-library/
# 或 python3 scripts/live2d-install-all.py      # 安装全部官方示例模型
```

- 也可以用运行时入口：往窗口里拖入 `.zip` 或解压后的模型目录，或在角色编辑里指定模型。
- `electron/models-library/` 中已有模型时应用扫描为可选角色资产（旧版本地机可能有 765 个精选模型，不入仓）。
- **授权提醒**：Live2D Cubism Core 受 Live2D 授权约束；官方示例模型按各自许可使用；HuTao 等第三方模型仅限个人使用，不要分发。

## 3.1 3D 形象（VRM，可选，不入仓）

v0.24 起同一灵魂同时支持 2D Live2D 与 3D VRM 形象：

- **安装模型**：把 `.vrm`（VRM 0.x / 1.0）拖进窗口，或 设置 → 立绘 → 3D 形象 →「选择 .vrm 文件…」；模型会复制到 `~/.luvu/vrm-models/`。也可直接把 `.vrm` 放进该目录后点「刷新列表」。
- **切换形象**：右键人物 →「切到 3D 形象 (VRM)」/「切到 2D 形象 (Live2D)」，或 设置 → 立绘 → 形象类型（2D · Live2D / 3D · VRM）→ 保存。只改灵魂档案 `avatar.type`，同一灵魂、记忆、音色、对话历史全部不变，另一套模型配置也保留。
- **3D 能力**：说话口型（五元音）、情绪表情、自动眨眼、呼吸、视线跟随鼠标、程序化动作（点头 / 摇头 / 挥手 / 开心 / 害羞 / 惊讶 / 困倦 / 眨眼歪头）、模型内嵌 glTF 动画（如有）；滚轮缩放、拖动位置、右键菜单、透明区穿透与 2D 一致。
- **缺模型提示**：舞台显示「还没有选择 3D 模型」/「找不到 3D 模型文件」卡片，可一键「去设置选择模型」或「切回 2D 形象」，不会白屏。
- **多 VRM 同框（扩展）**：默认单灵魂；mounted 角色里显式标了 `avatar_type: "vrm"` 且有 `vrm_model_path` 的多个 VRM 角色会横排同框（不与 Live2D 混排）。
- **开发期验证**：`pnpm -F luvu-electron fetch-vrm-sample` 下载 three-vrm 仓库自带的 MIT 示例 VRM 到 `electron/e2e/.fixtures/`（已 gitignore，不入库）；`*.vrm` 全局不入库，第三方角色资产请勿提交。

## 4. macOS 权限（首次弹窗时分别授权）

| 权限 | 用途 | 不授权的后果 |
|---|---|---|
| 屏幕录制 | `vision-grounding` 截屏给 vision LLM、`screen-sensor` 检测当前 app | 视觉部分不可用，基本对话仍可用 |
| 麦克风 | F8 / 鼠标键 push-to-talk 语音输入 | 无法语音输入 |
| 辅助功能 / Apple Events | `agent_task` 控制鼠键、osascript | 自动化工具不可用 |
| 通知（可选） | `system_notify` 工具 / 进度提示 | 无通知 |

安全：`Cmd+Shift+Esc` 全局熔断随时停掉自动化；`agent_trust_mode` 默认开（信任模式），不可逆动作 `agent_confirm_dangerous` 仍会确认，可在设置中调整。

## 5. TTS Sidecar（可选）

```bash
bash sidecar/install.sh            # 完整：venv + edge-tts/依赖 + CosyVoice 仓库 + CosyVoice2-0.5B 模型（约 1.1GB，5-15 分钟）
bash sidecar/install.sh --minimal  # 仅基础依赖（edge-tts，无需下载模型）
bash sidecar/install.sh --reset    # 删除 venv 重装
```

启动（**当前主进程不会自动拉起 sidecar，需要手动启动**）：
```bash
cd sidecar/qwen-tts-server && source .venv/bin/activate && uvicorn main:app --host 127.0.0.1 --port 5050
```

- 启动后到 设置 → 声音 填 `tts_sidecar_url`（支持填多个 URL 做 fallback，数组形式）；`tts_provider='sidecar'`。若 sidecar 用 `openai_compat` 转发远程 TTS（如 VoiceStudio），可设 `LUVU_TTS_OPENAI_ENDPOINT` / `LUVU_TTS_OPENAI_MODEL=omnivoice`，需要 Bearer 时设 `LUVU_TTS_OPENAI_API_KEY`（默认空 = 不发 Authorization）。
- 探活：`curl http://127.0.0.1:5050/healthz`；音色列表：`/v1/voices`；RVC 音色：`/v1/rvc/voices`。
- 接口：`POST /v1/audio/speech`（`{text, voice, emotion, backend?, rvc_voice?, rvc_f0_up_key?, ...}`）、`POST /v1/audio/clone`（multipart 上传样本注册音色）、`POST /v1/audio/register-batch`（批量目录注册）、`POST /v1/audio/transcribe`（本地转写）。
- 后端：edge-tts（默认，需联网）、openai_compat（转发任意 OpenAI-compat `/v1/audio/speech`）、cosyvoice、f5tts、RVC 变声（`rvc_voice` 参数）。
- 模型/仓库位置：`~/.luvu/models-tts/cosyvoice2-0.5b`、`~/.luvu/cosyvoice-repo`；安装日志 `~/.luvu/install.log`；国内 HuggingFace 失败自动 fallback modelscope。

## 6. 数据目录 `~/.luvu/`

```
~/.luvu/
├── config.json                 # RuntimeConfig（LLM / embedding / TTS / RVC / ComfyUI / vision 等）
├── active-character.json       # 当前 active 与 mounted 角色 id
├── chars/<id>/
│   ├── character.json          # 角色元数据（名字、模型、亲密度等）
│   ├── soul/*.yaml             # 4 个灵魂档案
│   ├── memory.db               # 长期记忆（SQLite WAL）
│   ├── history.sqlite          # 对话历史（该角色）
│   └── preferences.json
├── history.sqlite              # 无 active 角色时的历史兜底
├── vrm-models/                 # VRM 3D 模型库（*.vrm，本地资产不入仓）
├── stickers/                   # ComfyUI 贴纸出图
├── voice_clones/               # sidecar 注册的音色
├── models-tts/  cosyvoice-repo/  # TTS 模型/仓库（可选，数 GB）
├── logs/main.log               # 运行日志（10MB 轮转，敏感字段脱敏）
└── install.log
```

> 开发 / e2e 可设环境变量 `LUVU_USER_DATA_DIR=/tmp/xxx` 临时覆盖数据目录（不读写真实 `~/.luvu`）；未设置时仍优先 `~/.luvu`。

## 7. 记忆与每日反思

- 对话结束后自动抽取关于主人的 fact / preference / event（优先 LLM 结构化抽取，失败回退启发式）；设置 → 灵魂 → 长期记忆 可手动「生成今日反思」。
- 每天首次检查时自动写一条反思日记（主进程启动 60s 后 + 每 30 分钟检查，按本地自然日幂等）。
- 配置真 embedding 后，旧的 hash 记忆会在下次检索时自动重嵌入为新维度；跨灵魂「听到的话」也会写入真向量并可被 RAG 召回。
- 模型建议：任意 OpenAI 兼容 embedding 模型（LM Studio 的 `text-embedding-nomic-embed-text-v1.5`、Ollama 的 `bge-m3` / `nomic-embed-text` 等）。

## 8. 备份与迁移

- 整机备份：`tar czf luvu-backup-$(date +%Y%m%d).tar.gz --exclude='models-tts' --exclude='cosyvoice-repo' ~/.luvu`；还原 `tar xzf … -C ~`。
- 角色级：设置 → 灵魂 → 角色 pack 导出/导入 `.zip`（含 soul、情感状态、缩略图，`memory.db` 可选包含）；导入到新机器需要同样的 Live2D 模型（pack 不含模型）。
- 换机器后模型路径变化时在 设置 → 立绘 重新选模型。

## 9. 常见问题排查

- 看日志：`tail -f ~/.luvu/logs/main.log`（子模块标识 `[attention] [planner] [openai-compat] [memory] [embeddings] [comfyui] [tts]` 等）。
- **立绘不显示**：确认有模型在 `electron/models-library/` 且 `model3.json` 可读；检查 设置 → 立绘 是否选中模型；看日志 `[live2d]` / `[model-scanner]`。
- **LLM 无响应 / 答非所问**：`curl <endpoint>/v1/models` 测连通；thinking 模型被推理占满 → 调大 max_tokens；OpenAI-compat 可试着关/开「合并 system 到 user」。
- **记不住**：确认已在 设置 → 大脑 配 embedding（否则只有 hash 弱匹配）；查看 `~/.luvu/chars/<id>/memory.db` 是否有记录；每日反思需当天有对话或记忆。
- **ComfyUI 不工作**：`curl http://<comfyui>/system_stats`；默认端点已内置（内网 LB 图像池 / 视频池），可用 `comfyui_endpoint` / `comfyui_video_endpoint` 覆盖；模型或节点缺失时提交前预检会明确报「缺哪个文件 / 当前可选有哪些」，不会静默换模型，也不会回退云端付费 API。
- **TTS 没声**：先确认 `tts_sidecar_url` 已填；`openai_compat` 模式下点 设置 → 声音 →「探测」看 `/health` 与 `/v1/audio/voices`（401/403 会明确提示填密钥或环境变量）；`sidecar` 模式确认 `curl http://127.0.0.1:5050/healthz` 通，不配时回退 macOS `say`。
- **完全重置**：退出应用后 `mv ~/.luvu ~/.luvu.bak`，重启进入 onboarding。

## 10. 资源占用

应用本体约 250MB；`electron/models-library` 可数 GB；TTS sidecar 模型/venv 可选数 GB；`~/.luvu` 记忆/历史随对话增长（可设置 `history_retention_days` 定期裁剪，设置 → 更多/磁盘占用可查）。
