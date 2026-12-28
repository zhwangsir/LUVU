/**
 * v0.23 记忆与 RAG 真落地 — memory-extractor 单测
 *
 * 覆盖：
 *   - parseExtractedMemories：合法 JSON / 代码块包裹 / 非法 / 空数组 / 过滤非法项与钳制 importance / 最多 5 条
 *   - extractMemoriesFromTurn：LLM 结构化抽取路径 / LLM 明确返回 [] 不回退启发式 / LLM 失败回退启发式 / 去重
 *   - ensureMemoryEmbeddings + buildRagContext：旧 32 维 hash 记忆按真维度重嵌入 / 真模式过滤低分 / hash 模式保留旧行为
 *   - dailyReflection：无角色 / 今天没内容 / 当天幂等 / LLM 总结 / 未配 LLM 的确定性兜底
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

interface Stored {
  id: string
  kind: string
  text: string
  embedding: number[]
  importance: number
  source: string
  ts: number
}

const h = vi.hoisted(() => ({
  memories: [] as Stored[],
  active: { id: 'c1', name: 'Luvu', call_master_as: '主人' } as null | {
    id: string
    name: string
    call_master_as: string
  },
  llmReply: null as string | null,
  llmCalls: 0,
  realEmbed: false,
  hitScore: 0.9,
  recentTurns: [] as Array<Record<string, unknown>>,
  embedCalls: [] as Array<{ text: string; opts: { query?: boolean } | undefined }>,
}))

vi.mock('./memory-store', () => ({
  addMemoryForActive: vi.fn((m: Omit<Stored, 'id' | 'ts'>) => {
    const full: Stored = { ...m, id: 'mem_' + (h.memories.length + 1), ts: Date.now() }
    h.memories.push(full)
    return full
  }),
  listMemories: vi.fn((_cid: string, opts?: { kind?: string; limit?: number }) => {
    let rows = h.memories.slice()
    if (opts && opts.kind) rows = rows.filter((m) => m.kind === opts.kind)
    return rows.slice(0, opts && opts.limit ? opts.limit : 50)
  }),
  listAllMemories: vi.fn(() => h.memories.slice()),
  searchMemories: vi.fn((_cid: string, q: number[], k = 5) => {
    return h.memories.slice(0, k).map((m) => ({
      ...m,
      score: q.length === 3 ? h.hitScore : 0.2,
    }))
  }),
  updateMemoryEmbedding: vi.fn((_cid: string, id: string, emb: number[]) => {
    const m = h.memories.find((x) => x.id === id)
    if (m) m.embedding = emb
  }),
}))

vi.mock('./character-store', () => ({ getActiveCharacter: vi.fn(() => h.active) }))

vi.mock('./config-store', () => ({
  loadConfig: vi.fn(() => ({
    llm_provider: 'openai_compat',
    llm_endpoint: 'http://llm.local/v1',
    llm_model: 'test-chat',
    llm_api_key: '',
    embedding_endpoint: h.realEmbed ? 'http://embed.local/v1' : '',
    embedding_model: h.realEmbed ? 'test-embed' : '',
  })),
}))

vi.mock('./llm', () => ({
  buildProvider: vi.fn(() => ({
    name: 'openai_compat',
    chatStream: vi.fn(
      async (_m: unknown, _o: unknown, onEvent: (e: { delta?: string }) => void) => {
        h.llmCalls += 1
        if (h.llmReply !== null) onEvent({ delta: h.llmReply })
      },
    ),
  })),
}))

vi.mock('./embeddings', () => ({
  fallbackEmbedding: vi.fn(() => [0.5, 0.5]),
  embedTextDetailed: vi.fn(async (text: string, opts?: { query?: boolean }) => {
    h.embedCalls.push({ text, opts })
    if (h.realEmbed) return { vector: [1, 0.2, 0.3], real: true }
    return { vector: [0.5, 0.5], real: false }
  }),
  getRealEmbeddingDim: vi.fn(async () => (h.realEmbed ? 3 : null)),
  isEmbeddingCoolingDown: vi.fn(() => false),
}))

vi.mock('./history-store', () => ({
  listRecent: vi.fn(() => h.recentTurns),
}))

import {
  parseExtractedMemories,
  extractMemoriesFromTurn,
  ensureMemoryEmbeddings,
  buildRagContext,
  dailyReflection,
} from './memory-extractor'

describe('parseExtractedMemories', () => {
  it('合法 JSON 数组 → 解析 + trim + 截断 200 字 + importance 钳制到 0.3~0.95', () => {
    const raw = JSON.stringify([
      { kind: 'fact', text: '  主人是程序员  ', importance: 0.8 },
      { kind: 'PREFERENCE', text: '主人喜欢冰美式', importance: 5 },
      { kind: 'event', text: 'a'.repeat(300), importance: 0.01 },
    ])
    const out = parseExtractedMemories(raw)
    expect(out).not.toBeNull()
    expect(out!.length).toBe(3)
    expect(out![0]).toEqual({ kind: 'fact', text: '主人是程序员', importance: 0.8 })
    expect(out![1]!.kind).toBe('preference')
    expect(out![1]!.importance).toBe(0.95)
    expect(out![2]!.importance).toBe(0.3)
    expect(out![2]!.text.length).toBe(200)
  })

  it('代码块包裹（json fence）→ 仍能解析', () => {
    const fence = String.fromCharCode(96, 96, 96)
    const raw = fence + 'json\n[{"kind":"event","text":"主人今天完成了 LUVU 调研","importance":0.6}]\n' + fence
    expect(parseExtractedMemories(raw)?.[0]?.text).toBe('主人今天完成了 LUVU 调研')
  })

  it('空数组 [] → 返回 []（模型认为没什么可记，不是解析失败）', () => {
    expect(parseExtractedMemories('[]')).toEqual([])
  })

  it('非 JSON / 无数组 / 非法 kind / 空文本 → 过滤或返回 null', () => {
    expect(parseExtractedMemories('我觉得没什么好记的')).toBeNull()
    expect(parseExtractedMemories('')).toBeNull()
    expect(parseExtractedMemories('[{"kind":"reflection","text":"x"}]')).toEqual([])
    expect(parseExtractedMemories('[{"kind":"fact","text":"   "}]')).toEqual([])
  })

  it('最多保留 5 条', () => {
    const arr = Array.from({ length: 9 }, (_, i) => ({
      kind: 'fact',
      text: '事实' + i,
      importance: 0.5,
    }))
    expect(parseExtractedMemories(JSON.stringify(arr))!.length).toBe(5)
  })
})

describe('extractMemoriesFromTurn', () => {
  beforeEach(() => {
    h.memories = []
    h.active = { id: 'c1', name: 'Luvu', call_master_as: '主人' }
    h.llmReply = null
    h.llmCalls = 0
    h.realEmbed = false
  })

  it('LLM 结构化抽取：优先用 LLM 草稿写入记忆（含 embedding）', async () => {
    h.llmReply = JSON.stringify([
      { kind: 'preference', text: '主人喜欢喝冰美式', importance: 0.7 },
    ])
    const mems = await extractMemoriesFromTurn('我每天早上都喝冰美式', '记住啦', 'turn-1')
    expect(h.llmCalls).toBe(1)
    expect(mems.length).toBe(1)
    expect(mems[0]!.kind).toBe('preference')
    expect(mems[0]!.text).toBe('主人喜欢喝冰美式')
    expect(mems[0]!.embedding).toEqual([0.5, 0.5])
    expect(mems[0]!.source).toBe('turn-1')
  })

  it('LLM 明确返回 [] → 不写记忆，也不回退启发式', async () => {
    h.llmReply = '[]'
    const mems = await extractMemoriesFromTurn('我喜欢喝咖啡', '好的', 'turn-2')
    expect(mems).toEqual([])
    expect(h.memories.length).toBe(0)
  })

  it('LLM 无输出 → 回退正则启发式（我喜欢… → preference）', async () => {
    h.llmReply = null
    const mems = await extractMemoriesFromTurn('我喜欢喝咖啡', '好的', 'turn-3')
    expect(mems.length).toBe(1)
    expect(mems[0]!.kind).toBe('preference')
    expect(mems[0]!.text).toContain('我喜欢喝咖啡')
    expect(mems[0]!.importance).toBe(0.7)
  })

  it('LLM 输出乱码 → 回退启发式（长对话 → event）', async () => {
    h.llmReply = '这不是 JSON'
    const userText = '今'.repeat(60)
    const mems = await extractMemoriesFromTurn(userText, '收到', 'turn-4')
    expect(mems.length).toBe(1)
    expect(mems[0]!.kind).toBe('event')
    expect(mems[0]!.importance).toBe(0.4)
  })

  it('已存在的相同文本去重', async () => {
    h.llmReply = JSON.stringify([{ kind: 'fact', text: '主人是程序员', importance: 0.8 }])
    await extractMemoriesFromTurn('我是程序员', 'ok', 'turn-5')
    const second = await extractMemoriesFromTurn('我是程序员', 'ok', 'turn-6')
    expect(second).toEqual([])
    expect(h.memories.length).toBe(1)
  })

  it('无 active character → 直接返回 []', async () => {
    h.active = null
    const mems = await extractMemoriesFromTurn('我喜欢猫', 'ok', 'turn-7')
    expect(mems).toEqual([])
  })
})

describe('ensureMemoryEmbeddings + buildRagContext', () => {
  beforeEach(() => {
    h.memories = []
    h.active = { id: 'c1', name: 'Luvu', call_master_as: '主人' }
    h.realEmbed = false
    h.hitScore = 0.9
    h.embedCalls = []
  })

  it('hash 模式（未配 embedding）→ 仍返回 RAG 文本（保留 v0.22 行为）', async () => {
    h.memories.push({
      id: 'm1',
      kind: 'fact',
      text: '主人是程序员',
      embedding: [0.5, 0.5],
      importance: 0.8,
      source: 't',
      ts: Date.now(),
    })
    const ctx = await buildRagContext('我是做什么的', 5)
    expect(ctx).toContain('# 关于 主人（长期记忆，相关度排序）')
    expect(ctx).toContain('主人是程序员')
    // v0.24：检索 query 必须带 query:true（f16le 协议据此区分 query/document 两侧嵌入）
    expect(h.embedCalls[h.embedCalls.length - 1]).toEqual({ text: '我是做什么的', opts: { query: true } })
  })

  it('真 embedding 模式：旧 32 维 hash 记忆被重嵌入为当前维度', async () => {
    h.realEmbed = true
    h.memories.push({
      id: 'm1',
      kind: 'fact',
      text: '主人是程序员',
      embedding: new Array(32).fill(0.1) as number[],
      importance: 0.8,
      source: 't',
      ts: Date.now(),
    })
    await ensureMemoryEmbeddings('c1')
    expect(h.memories[0]!.embedding).toEqual([1, 0.2, 0.3])
    const ctx = await buildRagContext('我是做什么的', 5)
    expect(ctx).toContain('主人是程序员')
  })

  it('真 embedding 模式：空向量（跨灵魂事件）也会被回填', async () => {
    h.realEmbed = true
    h.memories.push({
      id: 'm2',
      kind: 'event',
      text: 'Alpha 对 master 说: hi',
      embedding: [],
      importance: 0.45,
      source: 'cross_character:x',
      ts: Date.now(),
    })
    await ensureMemoryEmbeddings('c1')
    expect(h.memories[0]!.embedding.length).toBe(3)
  })

  it('真 embedding 模式：低分命中（score ≤ 0.05）被过滤 → 返回空字符串', async () => {
    h.realEmbed = true
    h.hitScore = 0
    h.memories.push({
      id: 'm1',
      kind: 'fact',
      text: '无关记忆',
      embedding: [1, 0.2, 0.3],
      importance: 0.8,
      source: 't',
      ts: Date.now(),
    })
    const ctx = await buildRagContext('晚饭吃什么', 5)
    expect(ctx).toBe('')
  })

  it('无 active character → 空字符串', async () => {
    h.active = null
    expect(await buildRagContext('hi')).toBe('')
  })
})

describe('dailyReflection', () => {
  beforeEach(() => {
    h.memories = []
    h.active = { id: 'c1', name: 'Luvu', call_master_as: '主人' }
    h.llmReply = null
    h.llmCalls = 0
    h.recentTurns = []
    h.realEmbed = false
  })

  it('无 active → reason=no active character', async () => {
    h.active = null
    const r = await dailyReflection()
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('no active character')
  })

  it('今天没有对话/记忆 → nothing_today，不写垃圾记忆', async () => {
    const r = await dailyReflection()
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('nothing_today')
    expect(h.memories.length).toBe(0)
  })

  it('当天已写过 → 幂等返回已有反思 (already_today)', async () => {
    h.memories.push({
      id: 'r1',
      kind: 'reflection',
      text: '今天的日记',
      embedding: [0.5, 0.5],
      importance: 0.6,
      source: 'daily_reflection',
      ts: Date.now(),
    })
    const r = await dailyReflection()
    expect(r.ok).toBe(true)
    expect(r.reason).toBe('already_today')
    expect(r.reflection?.text).toBe('今天的日记')
    expect(h.llmCalls).toBe(0)
    expect(h.memories.length).toBe(1)
  })

  it('有今日对话 + LLM 可用 → LLM 写第一人称反思并写入 reflection 记忆', async () => {
    const now = Date.now()
    h.recentTurns = [
      { id: 't1', role: 'user', text: '我今天好累', emotion: null, intensity: null, ts: now, error: null, session_id: 'default' },
      { id: 't2', role: 'assistant', text: '主人辛苦了', emotion: 'shy', intensity: 0.6, ts: now + 1, error: null, session_id: 'default' },
    ]
    h.llmReply = '今天主人说很累，我有点心疼。明天想多陪陪主人。'
    const r = await dailyReflection()
    expect(h.llmCalls).toBe(1)
    expect(r.ok).toBe(true)
    expect(r.reflection?.kind).toBe('reflection')
    expect(r.reflection?.source).toBe('daily_reflection')
    expect(r.reflection?.text).toBe('今天主人说很累，我有点心疼。明天想多陪陪主人。')
    expect(r.reflection?.embedding).toEqual([0.5, 0.5])
  })

  it('有今日数据但 LLM 不可用 → 确定性统计摘要兜底（不再是写死的占位文案）', async () => {
    const now = Date.now()
    h.recentTurns = [
      { id: 't1', role: 'user', text: '我今天好累', emotion: null, intensity: null, ts: now, error: null, session_id: 'default' },
    ]
    h.memories.push({
      id: 'm1',
      kind: 'fact',
      text: '主人是程序员',
      embedding: [0.5, 0.5],
      importance: 0.8,
      source: 't',
      ts: now,
    })
    h.llmReply = null
    const r = await dailyReflection()
    expect(r.ok).toBe(true)
    expect(r.reflection?.text).toContain('聊了 1 句')
    expect(r.reflection?.text).toContain('记下了 1 条')
    expect(r.reflection?.text).not.toContain('占位')
  })
})
