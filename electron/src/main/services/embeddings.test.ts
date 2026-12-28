import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ endpoint: '', model: '', provider: '' as string }))

vi.mock('./config-store', () => ({
  loadConfig: vi.fn(() => ({
    embedding_provider: h.provider || undefined,
    embedding_endpoint: h.endpoint,
    embedding_model: h.model,
  })),
}))

import {
  cosineSim,
  decodeF16leVector,
  embedTextDetailed,
  fallbackEmbedding,
  getRealEmbeddingDim,
  hasRealEmbedding,
  isEmbeddingCoolingDown,
} from './embeddings'

const originalFetch = global.fetch
beforeEach(() => {
  h.provider = ''
})
afterEach(() => {
  global.fetch = originalFetch
  vi.restoreAllMocks()
})

/** 把一组 binary16 位模式编码成小端 base64（手工构造，不依赖编码器实现） */
function b64FromF16Bits(bits: number[]): string {
  const buf = Buffer.alloc(bits.length * 2)
  bits.forEach((b, i) => buf.writeUInt16LE(b, i * 2))
  return buf.toString('base64')
}

describe('cosineSim', () => {
  it('相同向量 → 1', () => {
    expect(cosineSim([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6)
  })
  it('正交向量 → 0', () => {
    expect(cosineSim([1, 0], [0, 1])).toBeCloseTo(0, 6)
  })
  it('反向向量 → -1', () => {
    expect(cosineSim([1, 2, 3], [-1, -2, -3])).toBeCloseTo(-1, 6)
  })
  it('长度不一致（真/hash 混用）→ 0 安全降级', () => {
    expect(cosineSim([1, 2, 3], [1, 2])).toBe(0)
  })
  it('空向量 / 零向量 → 0', () => {
    expect(cosineSim([], [])).toBe(0)
    expect(cosineSim([0, 0], [0, 0])).toBe(0)
  })
})

describe('decodeF16leVector（f16le 协议解码）', () => {
  it('典型值精确还原：1 / -0.5 / 0.25 / 0.125 / 0', () => {
    const b64 = b64FromF16Bits([0x3c00, 0xb800, 0x3400, 0x3000, 0x0000])
    expect(decodeF16leVector(b64)).toEqual([1, -0.5, 0.25, 0.125, 0])
    expect(decodeF16leVector(b64, 5)).toHaveLength(5)
  })

  it('subnormal 值：0x0001 → 2^-24', () => {
    const v = decodeF16leVector(b64FromF16Bits([0x0001]))
    expect(v[0]).toBeCloseTo(2 ** -24, 12)
  })

  it('声明 dim 与实际长度不一致 → 抛错（由调用方回退 hash）', () => {
    const b64 = b64FromF16Bits([0x3c00, 0xb800, 0x3400])
    expect(() => decodeF16leVector(b64, 4)).toThrow(/维度不匹配/)
  })

  it('空 / 奇数字节 → 抛错', () => {
    expect(() => decodeF16leVector('')).toThrow(/字节长度非法/)
    expect(() => decodeF16leVector(Buffer.from([1, 2, 3]).toString('base64'))).toThrow(/字节长度非法/)
  })
})

describe('embedTextDetailed / hasRealEmbedding / getRealEmbeddingDim（v0.23）', () => {
  it('未配置 endpoint/model → hash 兜底 real=false', async () => {
    h.endpoint = ''
    h.model = ''
    const r = await embedTextDetailed('hello')
    expect(r.real).toBe(false)
    expect(r.vector).toEqual(fallbackEmbedding('hello'))
    expect(hasRealEmbedding()).toBe(false)
    expect(await getRealEmbeddingDim()).toBeNull()
  })

  it('配置后调 OpenAI-compat /v1/embeddings 并返回真向量 real=true；维度探测缓存', async () => {
    h.endpoint = 'http://embed.ok:1234/v1'
    h.model = 'nomic-embed-text'
    expect(hasRealEmbedding()).toBe(true)
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), { status: 200 }),
    )
    global.fetch = fetchMock as unknown as typeof fetch
    const r = await embedTextDetailed('主人喜欢冰美式')
    expect(r.real).toBe(true)
    expect(r.vector).toEqual([0.1, 0.2, 0.3])
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://embed.ok:1234/v1/embeddings')
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: 'nomic-embed-text',
      input: '主人喜欢冰美式',
    })
    // 维度探测 1 次 + 缓存复用（第二次不再发请求）
    expect(await getRealEmbeddingDim()).toBe(3)
    expect(await getRealEmbeddingDim()).toBe(3)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('f16le 协议：POST /embed，请求 {texts, query:false}，解码 f16le 向量；model 可留空', async () => {
    h.provider = 'f16le'
    h.endpoint = 'http://embed.local:8388'
    h.model = ''
    expect(hasRealEmbedding()).toBe(true)
    const b64 = b64FromF16Bits([0x3c00, 0xb800, 0x3400, 0x0000]) // [1, -0.5, 0.25, 0]
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ dim: 4, format: 'f16le', vectors: [b64] }), { status: 200 }),
    )
    global.fetch = fetchMock as unknown as typeof fetch

    const r = await embedTextDetailed('主人喜欢冰美式')
    expect(r.real).toBe(true)
    expect(r.vector).toEqual([1, -0.5, 0.25, 0])

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://embed.local:8388/embed')
    expect(JSON.parse(String(init.body))).toEqual({
      texts: ['主人喜欢冰美式'],
      query: false,
    })

    // 维度来自 f16le 响应：探测 1 次 + 缓存复用
    expect(await getRealEmbeddingDim()).toBe(4)
    expect(await getRealEmbeddingDim()).toBe(4)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const probeBody = JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body))
    expect(probeBody).toMatchObject({ texts: ['luvu memory embedding probe'], query: false })
  })

  it('f16le 协议：endpoint 已带 /embed 不重复拼；query=true 透传给检索 query', async () => {
    h.provider = 'f16le'
    h.endpoint = 'http://embed.local:8388/embed/'
    h.model = 'bge-small-zh-v1.5'
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({ dim: 2, format: 'f16le', vectors: [b64FromF16Bits([0x3c00, 0x3c00])] }),
        { status: 200 },
      ),
    )
    global.fetch = fetchMock as unknown as typeof fetch

    const r = await embedTextDetailed('主人喜欢喝什么', { query: true })
    expect(r.real).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://embed.local:8388/embed')
    expect(JSON.parse(String(init.body))).toEqual({ texts: ['主人喜欢喝什么'], query: true })
  })

  it('endpoint 失败 → 回退 hash real=false 并进入 30s 冷却（冷却期内不再发请求）', async () => {
    h.endpoint = 'http://embed.fail:9999/v1'
    h.model = 'broken-model'
    const fetchMock = vi.fn().mockResolvedValue(new Response('boom', { status: 500 }))
    global.fetch = fetchMock as unknown as typeof fetch
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await embedTextDetailed('hello')
    expect(r.real).toBe(false)
    expect(r.vector.length).toBe(32)
    expect(isEmbeddingCoolingDown()).toBe(true)
    const r2 = await embedTextDetailed('again')
    expect(r2.real).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await getRealEmbeddingDim()).toBeNull()
    warnSpy.mockRestore()
  })

  it('f16le 响应格式/维度非法 → 回退 hash 且冷却（不会把坏向量写进记忆）', async () => {
    // 跳过上一测试留下的 30s 冷却
    const realNow = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 31_000)
    h.provider = 'f16le'
    h.endpoint = 'http://embed.bad:8388'
    h.model = ''
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        // 声明 dim=4，但只给了 3 个 f16 值 → 解码校验失败
        JSON.stringify({ dim: 4, format: 'f16le', vectors: [b64FromF16Bits([0x3c00, 0xb800, 0x3400])] }),
        { status: 200 },
      ),
    )
    global.fetch = fetchMock as unknown as typeof fetch
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await embedTextDetailed('hello')
    expect(r.real).toBe(false)
    expect(r.vector).toEqual(fallbackEmbedding('hello'))
    expect(r.vector.length).toBe(32)
    expect(isEmbeddingCoolingDown()).toBe(true)
    expect(warnSpy).toHaveBeenCalled()
  })
})
