# LUVU TTS Sidecar

Python HTTP 子进程（FastAPI），负责文本转语音、RVC 音色转换、声音克隆注册与本地转写。由 Electron 主程序通过本地 HTTP 调用（**主程序不会自动拉起，需要按下面「启动」手动运行**）。

## Backend 支持

| backend | 状态 | 联网 | 备注 |
|---|---|---|---|
| `edge_tts`（默认） | ✅ 可用 | 是 | 微软 Edge TTS，覆盖中文多种音色，质量高，免费 |
| `openai_compat` | ✅ 可用 | 视端点 | 转发到任意 OpenAI-compat `/v1/audio/speech` |
| `cosyvoice` | ✅ 可用（需安装） | 否 | 阿里 CosyVoice2-0.5B 本地推理 + voice clone（`backends/cosyvoice.py`） |
| `f5tts` | ✅ 可用（需安装） | 否 | F5-TTS zero-shot voice clone（`backends/f5tts.py`） |
| RVC 变声 | ✅ 可用（需安装） | 否 | `/v1/audio/speech` 传 `rvc_voice` 等参数即时变声（`backends/rvc.py`） |

> 默认 `edge_tts` 无需 GPU、无需下载模型，开箱即用。完整安装（CosyVoice 模型约 1.1GB）用仓库根 `bash sidecar/install.sh`；只要基础依赖用 `--minimal`。

## 启动

```bash
cd sidecar/qwen-tts-server
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 5050
```

然后在 LUVU「设置 → 声音」填 `tts_sidecar_url`（如 `http://127.0.0.1:5050`，支持多个 URL fallback）；不配时主程序回退 macOS `say`。

## 接口

| Method | Path | 用途 |
|---|---|---|
| GET | `/healthz` | 探活 + 版本 + 音色数 |
| GET | `/v1/voices` | 列出已注册音色 |
| GET | `/v1/rvc/voices` | 列出可用 RVC 音色 |
| POST | `/v1/audio/speech` | 合成（`{text, voice, emotion, backend?, rvc_voice?, rvc_f0_up_key?, rvc_index_rate?, ...}`） |
| POST | `/v1/audio/clone` | 上传单个样本注册一个 voice（multipart） |
| POST | `/v1/audio/register-batch` | `{dir: "..."}` 扫描子目录批量注册 |
| POST | `/v1/audio/transcribe` | 本地语音转写（faster-whisper） |

## 批量注册示例

把项目根的 `example_voice/` 自动注册为 4 个情绪音色：

```bash
curl -X POST http://127.0.0.1:5050/v1/audio/register-batch \
  -H 'Content-Type: application/json' \
  -d '{"dir":"~/Documents/Project/LUVU/example_voice"}'
```

注册后会出现：
- `clone_基础`
- `clone_撒娇`
- `clone_伤心难过`
- `clone_责怪`

主程序会在 LUVU 设置 → 声音 → 情绪映射表里使用这些 id。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `LUVU_TTS_BACKEND` | `edge_tts` | 默认 backend |
| `LUVU_TTS_OPENAI_ENDPOINT` | `http://127.0.0.1:8080/v1/audio/speech` | `openai_compat` 转发端点（如 VoiceStudio `http://<host>:3900/v1/audio/speech`） |
| `LUVU_TTS_OPENAI_MODEL` | `tts-1` | `openai_compat` 模型名（VoiceStudio OmniVoice 用 `omnivoice`） |
| `LUVU_TTS_OPENAI_API_KEY` | （空） | `openai_compat` 的 Bearer 密钥；默认空 = 不发送 Authorization（兼容读取 `LUVU_TTS_API_KEY`） |
| `LUVU_TTS_OPENAI_VOICE` | （空） | `openai_compat` 强制覆盖 voice（如 VoiceStudio 的 `default`） |
| `RVC_HOME` | `C:\\LUVU-rvc` | RVC 仓库根目录 |
| `RVC_BASE_TTS` | `edge_tts` | RVC 流水线的底座 TTS（先生成中性 wav 再喂给 RVC） |
| `RVC_DEVICE` | `cuda:0` if avail | RVC 推理设备 |
| `RVC_INDEX_RATE` | `0.75` | 索引检索权重默认 |
| `RVC_F0_METHOD` | `rmvpe` | F0 提取算法 |

## RVC voice conversion

**RVC 是音色转换不是 TTS**。流水线：

```
text → edge_tts/f5tts (中性女声 wav) → RVC.convert(wav, voice_id) → 你的音色 wav
```
