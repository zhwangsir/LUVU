/**
 * 语音识别（ASR）—— 调配置的 OpenAI 兼容 /v1/audio/transcriptions 端点
 * （当前部署：white:3910 的 Qwen3-ASR；3900 VoiceStudio 同协议端点也可通过 asr_endpoint 指向）。
 *
 * 失败一律返回清晰 reason/code，不抛异常、不静默回退到 Web Speech。
 * Authorization 头默认不发送；仅 asr_api_key 或环境变量 LUVU_ASR_API_KEY 非空时附带 Bearer。
 */
import { loadConfig } from './config-store'
import { validateSidecarUrl } from './url-guard'
import {
  describeVoiceHttpError,
  openaiTranscriptionsUrl,
  resolveVoiceApiKey,
  voiceAuthHeaders,
  type VoiceErrorCode,
} from './voice-endpoints'

export interface AsrTranscribePayload {
  audio_base64: string
  mime?: string
  language?: string
}

export interface AsrTranscribeResult {
  ok: boolean
  text?: string
  reason?: string
  code?: VoiceErrorCode | 'disabled' | 'too_large'
  status?: number
}

const MAX_AUDIO_BYTES = 25 * 1024 * 1024
const DEFAULT_ASR_MODEL = 'qwen3-asr-1.7b'

function mimeToExt(mime: string): string {
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3'
  if (mime.includes('ogg') || mime.includes('opus')) return 'ogg'
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a'
  return 'wav'
}

/** 调配置的 OpenAI 兼容 ASR 端点；失败返回清晰错误，不抛异常 */
export async function transcribeWithConfiguredAsr(
  payload: AsrTranscribePayload,
): Promise<AsrTranscribeResult> {
  const cfg = loadConfig()
  const provider = cfg.asr_provider ?? 'openai_compat'
  if (provider === 'none') {
    return { ok: false, code: 'disabled', reason: '语音识别已关闭（asr_provider=none）' }
  }
  if (provider !== 'openai_compat') {
    return {
      ok: false,
      code: 'not_configured',
      reason: `当前 ASR 方案为 ${provider}，不走远程端点（请改用 openai_compat 或 设置→声音→语音识别 切换）`,
    }
  }
  const endpoint = cfg.asr_endpoint?.trim() ?? ''
  if (!endpoint) {
    return {
      ok: false,
      code: 'not_configured',
      reason:
        'ASR 端点未配置（asr_endpoint）— 请在 设置→声音→语音识别 填写，如 Qwen3-ASR 的 /v1/audio/transcriptions 服务地址',
    }
  }
  const guard = validateSidecarUrl(endpoint)
  if (!guard.ok) {
    return {
      ok: false,
      code: 'not_configured',
      reason: `ASR 端点被安全校验拦截: ${guard.reason ?? 'invalid url'}`,
    }
  }
  const audioB64 = payload.audio_base64 ?? ''
  if (!audioB64) return { ok: false, code: 'invalid_response', reason: '录音数据为空' }
  const buf = Buffer.from(audioB64, 'base64')
  if (buf.length === 0) {
    return { ok: false, code: 'invalid_response', reason: '录音数据 base64 解码为空' }
  }
  if (buf.length > MAX_AUDIO_BYTES) {
    return {
      ok: false,
      code: 'too_large',
      reason: `录音过大（${(buf.length / 1024 / 1024).toFixed(1)}MB > 25MB）`,
    }
  }

  const url = openaiTranscriptionsUrl(endpoint)
  const apiKey = resolveVoiceApiKey('asr', cfg.asr_api_key)
  const mime = payload.mime?.trim() || 'audio/wav'
  const language = (payload.language ?? cfg.asr_language ?? 'zh').trim()
  const model = cfg.asr_model?.trim() || DEFAULT_ASR_MODEL

  const form = new FormData()
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  form.append('file', new Blob([ab], { type: mime }), `audio.${mimeToExt(mime)}`)
  form.append('model', model)
  if (language) form.append('language', language)
  form.append('response_format', 'json')

  const t0 = Date.now()
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { ...voiceAuthHeaders(apiKey) },
      body: form,
      signal: AbortSignal.timeout(60_000),
    })
  } catch (e) {
    const reason = `ASR 端点不可达（${url}）: ${e instanceof Error ? e.message : String(e)}`
    console.warn(`[asr] ${reason}`)
    return { ok: false, code: 'unreachable', reason: reason.slice(0, 300) }
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const err = describeVoiceHttpError('asr', res.status, body, Boolean(apiKey))
    console.warn(`[asr] ${err.reason}`)
    return { ok: false, code: err.code, status: res.status, reason: err.reason }
  }

  const ct = res.headers.get('content-type') ?? ''
  let text = ''
  try {
    if (ct.includes('application/json')) {
      const json = (await res.json()) as { text?: unknown; result?: unknown; transcript?: unknown }
      const raw = json.text ?? json.result ?? json.transcript
      if (typeof raw === 'string') text = raw.trim()
    } else {
      text = (await res.text()).trim()
    }
  } catch (e) {
    const reason = `ASR 响应解析失败: ${e instanceof Error ? e.message : String(e)}`
    console.warn(`[asr] ${reason}`)
    return { ok: false, code: 'invalid_response', reason }
  }
  if (!text) {
    return {
      ok: false,
      code: 'invalid_response',
      reason: 'ASR 响应中没有可用文本（期望 {"text": "..."}）',
    }
  }
  console.log(
    `[asr] ok model=${model} bytes=${buf.length} chars=${text.length} dt=${Date.now() - t0}ms`,
  )
  return { ok: true, text }
}
