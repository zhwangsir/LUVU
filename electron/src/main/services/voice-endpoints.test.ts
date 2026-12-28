import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  describeVoiceHttpError,
  openaiSpeechUrl,
  openaiTranscriptionsUrl,
  resolveVoiceApiKey,
  voiceAuthHeaders,
  voiceServiceRoot,
} from './voice-endpoints'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolveVoiceApiKey / voiceAuthHeaders（默认不发 Bearer）', () => {
  it('无配置无环境变量 → 空串；headers 为空对象', () => {
    vi.stubEnv('LUVU_TTS_API_KEY', '')
    vi.stubEnv('LUVU_ASR_API_KEY', '')
    expect(resolveVoiceApiKey('tts', undefined)).toBe('')
    expect(resolveVoiceApiKey('asr', '')).toBe('')
    expect(voiceAuthHeaders('')).toEqual({})
  })

  it('配置优先于环境变量；配置为空才回退环境变量', () => {
    vi.stubEnv('LUVU_TTS_API_KEY', 'env-key')
    expect(resolveVoiceApiKey('tts', '  cfg-key  ')).toBe('cfg-key')
    expect(resolveVoiceApiKey('tts', '')).toBe('env-key')
    expect(voiceAuthHeaders('cfg-key')).toEqual({ authorization: 'Bearer cfg-key' })
  })

  it('asr 读取 LUVU_ASR_API_KEY', () => {
    vi.stubEnv('LUVU_ASR_API_KEY', 'asr-env')
    expect(resolveVoiceApiKey('asr')).toBe('asr-env')
  })
})

describe('端点 URL 归一化', () => {
  it('openaiSpeechUrl：base / v1 / 完整路径均可', () => {
    expect(openaiSpeechUrl('http://h:3900')).toBe('http://h:3900/v1/audio/speech')
    expect(openaiSpeechUrl('http://h:3900/')).toBe('http://h:3900/v1/audio/speech')
    expect(openaiSpeechUrl('http://h:3900/v1')).toBe('http://h:3900/v1/audio/speech')
    expect(openaiSpeechUrl('http://h:3900/v1/audio/speech/')).toBe('http://h:3900/v1/audio/speech')
  })

  it('openaiTranscriptionsUrl：base / v1 / 完整路径均可', () => {
    expect(openaiTranscriptionsUrl('http://h:3910')).toBe('http://h:3910/v1/audio/transcriptions')
    expect(openaiTranscriptionsUrl('http://h:3910/v1/')).toBe('http://h:3910/v1/audio/transcriptions')
    expect(openaiTranscriptionsUrl('http://h:3910/v1/audio/transcriptions')).toBe(
      'http://h:3910/v1/audio/transcriptions',
    )
  })

  it('voiceServiceRoot：去掉 /v1 路径用于健康探测', () => {
    expect(voiceServiceRoot('http://h:3900/v1/audio/speech')).toBe('http://h:3900')
    expect(voiceServiceRoot('http://h:3900/v1/audio/speech/')).toBe('http://h:3900')
    expect(voiceServiceRoot('http://h:3900/v1')).toBe('http://h:3900')
    expect(voiceServiceRoot('http://h:3900')).toBe('http://h:3900')
  })
})

describe('describeVoiceHttpError', () => {
  it('403 且未配密钥 → 清晰指引到配置项与环境变量', () => {
    const err = describeVoiceHttpError(
      'tts',
      403,
      '{"error":{"message":"authenticated consumer required"}}',
      false,
    )
    expect(err.code).toBe('auth_required')
    expect(err.reason).toContain('HTTP 403')
    expect(err.reason).toContain('未配置密钥')
    expect(err.reason).toContain('tts_api_key')
    expect(err.reason).toContain('LUVU_TTS_API_KEY')
    expect(err.reason).toContain('authenticated consumer required')
  })

  it('401 且已配密钥 → 提示密钥可能无效', () => {
    const err = describeVoiceHttpError('asr', 401, '{"error":{"message":"Invalid API key"}}', true)
    expect(err.code).toBe('auth_required')
    expect(err.reason).toContain('ASR')
    expect(err.reason).toContain('HTTP 401')
    expect(err.reason).toContain('已发送 Bearer')
    expect(err.reason).toContain('LUVU_ASR_API_KEY')
    expect(err.reason).toContain('asr_api_key')
  })

  it('非鉴权错误 → http_error + 截断响应体', () => {
    const err = describeVoiceHttpError('asr', 500, 'x'.repeat(500), false)
    expect(err.code).toBe('http_error')
    expect(err.reason).toContain('HTTP 500')
    expect(err.reason.length).toBeLessThan(300)
  })
})
