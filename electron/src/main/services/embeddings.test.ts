import { describe, expect, it, afterEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ endpoint: '', model: '' }))

vi.mock('./config-store', () => ({
  loadConfig: vi.fn(() => ({
    embedding_endpoint: h.endpoint,
    embedding_model: h.model,
  })),
}))

import {
  cosineSim,
  embedTextDetailed,
  fallbackEmbedding,
  getRealEmbeddingDim,
  hasRealEmbedding,
  isEmbeddingCoolingDown,
} from './embeddings'

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
})

describe('cosineSim', () => {
  it('相同向量 → 1', () => {
    expect(cosineSim([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6)
  })
  it('正交向量 → 0', () => {
    expect(cosineSim([1, 0], [0, 1])).toBeCloseTo(0, 6)
  })
  it('反向向量 → -1', () => {
    expect(cosineSim([1, 2], [-1, -2])).toBeCloseTo(-1, 6)
  })
  it('长度不一致（真/hash 混用）→ 0 安全降级', () => {
    expect(cosineSim([1, 2, 3], [1, 2])).toBe(0)
  })
  it('空向量 / 零向量 → 0', () => {
    expect(cosineSim([], [])).toBe(0)
    expect(cosineSim([0, 0], [0, 0])).toBe(0)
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
})
