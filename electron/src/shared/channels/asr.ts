/**
 * ASR IPC channel (v0.24) — 渲染层录音后送主进程调配置的 OpenAI 兼容转写端点。
 */
import { defineChannel } from '../ipc-channel'

export interface AsrTranscribePayload {
  audio_base64: string
  mime?: string
  language?: string
}

export interface AsrTranscribeResult {
  ok: boolean
  text?: string
  reason?: string
  code?: string
  status?: number
}

export const asrTranscribe = defineChannel<AsrTranscribePayload, AsrTranscribeResult>(
  'asr:transcribe',
)
