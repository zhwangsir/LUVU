import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  cfg: {} as Record<string, unknown>,
}))
vi.mock('./config-store', () => ({ loadConfig: vi.fn(() => h.cfg) }))

import { transcribeWithConfiguredAsr } from './asr'

const WAV_BYTES = Buffer.from('RIFF....WAVEfmt ')
const wavB64 = WAV_BYTES.toString('base64')
const originalFetch = global.fetch

beforeEach(() => {
  h.cfg = {
    asr_provider: 'openai_compat',
    asr_endpoint: 'http://asr.local:3910',
    asr_model: 'qwen3-asr-1.7b',
    asr_language: 'zh',
    asr_api_key: '',
  }
  vi.stubEnv('LUVU_ASR_API_KEY', '')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  global.fetch = originalFetch
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('transcribeWithConfiguredAsr', () => {
  it('成功：POST /v1/audio/transcriptions multipart；默认不发送 Authorization', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: ' 你好，世界 ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    global.fetch = fetchMock as unknown as typeof fetch

    const r = await transcribeWithConfiguredAsr({ audio_base64: wavB64, mime: 'audio/wav' })
    expect(r).toEqual({ ok: true, text: '你好，世界' })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://asr.local:3910/v1/audio/transcriptions')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({})
    const form = init.body as FormData
    expect(form.get('model')).toBe('qwen3-asr-1.7b')
    expect(form.get('language')).toBe('zh')
    expect(form.get('response_format')).toBe('json')
    const file = form.get('file') as File
    expect(file.name).toBe('audio.wav')
    expect(file.type).toBe('audio/wav')
    expect(Buffer.from(await file.arrayBuffer()).equals(WAV_BYTES)).toBe(true)
  })

  it('密钥：配置优先，其次环境变量 LUVU_ASR_API_KEY；均有才附 Bearer', async () => {
    const okResponse = (): Response =>
      new Response(JSON.stringify({ text: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    const fetchMock = vi.fn().mockImplementation(async () => okResponse())
    global.fetch = fetchMock as unknown as typeof fetch

    h.cfg.asr_api_key = 'cfg-secret'
    vi.stubEnv('LUVU_ASR_API_KEY', 'env-secret')
    await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toEqual({
      authorization: 'Bearer cfg-secret',
    })

    h.cfg.asr_api_key = ''
    await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect((fetchMock.mock.calls[1]![1] as RequestInit).headers).toEqual({
      authorization: 'Bearer env-secret',
    })
  })

  it('401 未配密钥 → ok=false / code=auth_required，清晰报错含状态码与配置指引', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: 'Invalid API key', type: 'authentication_error' } }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof fetch

    const r = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('auth_required')
    expect(r.status).toBe(401)
    expect(r.reason).toContain('HTTP 401')
    expect(r.reason).toContain('Invalid API key')
    expect(r.reason).toContain('未配置密钥')
    expect(r.reason).toContain('asr_api_key')
    expect(r.reason).toContain('LUVU_ASR_API_KEY')
  })

  it('完整路径 endpoint + 空 language → 不重复拼路径、不带 language 字段', async () => {
    h.cfg.asr_endpoint = 'http://asr.local:3910/v1/audio/transcriptions/'
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: 'hi' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    global.fetch = fetchMock as unknown as typeof fetch
    const r = await transcribeWithConfiguredAsr({ audio_base64: wavB64, language: '' })
    expect(r.ok).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://asr.local:3910/v1/audio/transcriptions')
    expect((init.body as FormData).get('language')).toBeNull()
  })

  it('500 → code=http_error，不抛异常', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response('engine crashed', { status: 500 }),
    ) as unknown as typeof fetch
    const r = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('http_error')
    expect(r.status).toBe(500)
    expect(r.reason).toContain('HTTP 500')
  })

  it('端点不可达 → code=unreachable，含 URL 与错误原因', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')) as unknown as typeof fetch
    const r = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('unreachable')
    expect(r.reason).toContain('http://asr.local:3910/v1/audio/transcriptions')
    expect(r.reason).toContain('ECONNREFUSED')
  })

  it('纯文本响应也可解析；JSON 无 text → invalid_response', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response('转写结果', { status: 200, headers: { 'content-type': 'text/plain' } }),
    ) as unknown as typeof fetch
    expect(await transcribeWithConfiguredAsr({ audio_base64: wavB64 })).toEqual({
      ok: true,
      text: '转写结果',
    })

    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ foo: 'bar' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as unknown as typeof fetch
    const bad = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(bad.ok).toBe(false)
    expect(bad.code).toBe('invalid_response')
  })

  it('未配置端点 / provider=web_speech / none → 清晰错误且不发请求', async () => {
    const fetchMock = vi.fn()
    global.fetch = fetchMock as unknown as typeof fetch

    h.cfg.asr_endpoint = ''
    const r1 = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r1.code).toBe('not_configured')
    expect(r1.reason).toContain('asr_endpoint')

    h.cfg.asr_endpoint = 'http://asr.local:3910'
    h.cfg.asr_provider = 'web_speech'
    const r2 = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r2.code).toBe('not_configured')
    expect(r2.reason).toContain('web_speech')

    h.cfg.asr_provider = 'none'
    const r3 = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r3.code).toBe('disabled')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('安全校验：云元数据地址被拦截', async () => {
    h.cfg.asr_endpoint = 'http://169.254.169.254/v1/audio/transcriptions'
    const r = await transcribeWithConfiguredAsr({ audio_base64: wavB64 })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('not_configured')
    expect(r.reason).toContain('安全校验')
  })
})
