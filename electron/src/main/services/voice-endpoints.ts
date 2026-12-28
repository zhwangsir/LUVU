/**
 * 语音端点（TTS / ASR）公共工具 —— 端点归一化、Bearer 密钥解析、清晰错误文案。
 *
 * v0.24：语音改走远程 VoiceStudio（TTS，OpenAI 兼容 /v1/audio/speech）与
 * Qwen3-ASR（ASR，OpenAI 兼容 /v1/audio/transcriptions）。端点与密钥全部来自
 * RuntimeConfig / 环境变量，代码里不写死任何服务地址。
 *
 * 鉴权策略（用户 2026-12-28 决定）：默认【不发送】Authorization 头；只有配置项
 * （tts_api_key / asr_api_key）或环境变量（LUVU_TTS_API_KEY / LUVU_ASR_API_KEY）
 * 提供了密钥时才附加 Bearer。服务端仍返回 401/403 时由 describeVoiceHttpError 给出清晰指引。
 */
export type VoiceEndpointKind = 'tts' | 'asr'

export const VOICE_API_KEY_ENV: Record<VoiceEndpointKind, string> = {
  tts: 'LUVU_TTS_API_KEY',
  asr: 'LUVU_ASR_API_KEY',
}

/** 解析语音服务密钥：配置优先，其次环境变量；都为空 → ''（不发送 Authorization） */
export function resolveVoiceApiKey(kind: VoiceEndpointKind, configured?: string | null): string {
  const fromConfig = (configured ?? '').trim()
  if (fromConfig) return fromConfig
  return (process.env[VOICE_API_KEY_ENV[kind]] ?? '').trim()
}

/** 仅在密钥非空时返回 Authorization 头（默认关闭） */
export function voiceAuthHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {}
}

function trimBase(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, '')
}

/** 归一化 OpenAI 兼容 TTS 端点：base / .../v1 / .../v1/audio/speech 均可 */
export function openaiSpeechUrl(endpoint: string): string {
  const base = trimBase(endpoint)
  if (/\/v1\/audio\/speech$/i.test(base)) return base
  if (/\/v1$/i.test(base)) return `${base}/audio/speech`
  return `${base}/v1/audio/speech`
}

/** 归一化 OpenAI 兼容转写端点：base / .../v1 / .../v1/audio/transcriptions 均可 */
export function openaiTranscriptionsUrl(endpoint: string): string {
  const base = trimBase(endpoint)
  if (/\/v1\/audio\/transcriptions$/i.test(base)) return base
  if (/\/v1$/i.test(base)) return `${base}/audio/transcriptions`
  return `${base}/v1/audio/transcriptions`
}

/** 从 endpoint 推导服务根（去掉 /v1/... 路径），用于健康探测 */
export function voiceServiceRoot(endpoint: string): string {
  return trimBase(endpoint)
    .replace(/\/v1\/audio\/(speech|transcriptions)$/i, '')
    .replace(/\/v1$/i, '')
}

export type VoiceErrorCode =
  | 'auth_required'
  | 'http_error'
  | 'unreachable'
  | 'invalid_response'
  | 'not_configured'

export interface VoiceHttpError {
  code: VoiceErrorCode
  reason: string
}

function bodySnippet(body: string): string {
  const compact = body.replace(/\s+/g, ' ').trim()
  return compact.length > 200 ? `${compact.slice(0, 200)}…` : compact
}

/**
 * 把非 2xx 响应转成清晰中文错误。
 * 401/403 统一指引到配置项/环境变量（默认不发 Authorization；未配密钥时服务端 401/403 属预期）。
 */
export function describeVoiceHttpError(
  kind: VoiceEndpointKind,
  status: number,
  body: string,
  keyConfigured: boolean,
): VoiceHttpError {
  const label = kind === 'tts' ? 'TTS' : 'ASR'
  const snippet = bodySnippet(body)
  if (status === 401 || status === 403) {
    const keyField = kind === 'tts' ? 'tts_api_key' : 'asr_api_key'
    const envName = VOICE_API_KEY_ENV[kind]
    const hint = keyConfigured
      ? `已发送 Bearer（来源：${keyField} 或环境变量 ${envName}），但服务端仍拒绝——密钥可能无效或无权限`
      : `未配置密钥（默认不发送 Authorization）：请在设置→声音填写 ${keyField}，或设置环境变量 ${envName}`
    return {
      code: 'auth_required',
      reason: `${label} 服务要求鉴权（HTTP ${status}${snippet ? `: ${snippet}` : ''}）— ${hint}`,
    }
  }
  return {
    code: 'http_error',
    reason: `${label} 服务返回 HTTP ${status}${snippet ? `: ${snippet}` : ''}`,
  }
}
