/**
 * ASR IPC handler (v0.24) — 语音识别走配置的 OpenAI 兼容端点（white:3910 Qwen3-ASR）。
 */
import { asrTranscribe } from '@shared/channels/asr'
import { transcribeWithConfiguredAsr } from '../services/asr'
import { handleInvoke } from './channel-helpers'

export function registerAsrIpc(): void {
  handleInvoke(asrTranscribe, (payload) => transcribeWithConfiguredAsr(payload))
}
