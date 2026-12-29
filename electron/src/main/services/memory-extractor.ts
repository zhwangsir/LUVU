/**
 * 长期记忆：对话记忆抽取 + RAG 上下文注入 + 每日反思。
 *
 * v0.23（记忆与 RAG 真落地）：
 * - 写入/检索统一走 embeddings.ts:embedTextDetailed（配了 embedding_endpoint/model 用真语义向量；
 *   未配或失败回退 32 维 hash，失败后 30s 冷却）
 * - extractMemoriesFromTurn 优先用当前 LLM 结构化抽取（JSON 数组），失败/未配再退回正则启发式
 * - buildRagContext 异步：先确保旧记忆（32 维 hash / 空向量）按当前模型维度重嵌入，再语义检索
 * - dailyReflection 用 LLM 写第一人称反思（未配 LLM 时给确定性统计摘要），每天幂等
 * - startDailyReflectionScheduler：主进程定时器（启动 60s 后 + 每 30 分钟检查，跨天即写）
 */
import type { ChatMessage } from '@shared/types'
import {
  addMemoryForActive,
  listAllMemories,
  listMemories,
  searchMemories,
  updateMemoryEmbedding,
  type Memory,
} from './memory-store'
import { getActiveCharacter } from './character-store'
import { loadConfig } from './config-store'
import { buildProvider } from './llm'
import {
  embedTextDetailed,
  getRealEmbeddingDim,
  isEmbeddingCoolingDown,
} from './embeddings'
import { listRecent, type StoredTurn } from './history-store'

/** 兼容旧调用方 — 实现已挪到 embeddings.ts（避免循环依赖） */
export { fallbackEmbedding } from './embeddings'

export interface ExtractedMemoryDraft {
  kind: 'fact' | 'preference' | 'event'
  text: string
  importance: number
}

const EXTRACT_KINDS = new Set(['fact', 'preference', 'event'])
const MAX_EXTRACTED = 5

const EXTRACT_SYSTEM_PROMPT = [
  '你是一个长期记忆抽取器。阅读主人与角色的对话，只抽取关于「主人」的、未来仍值得记住的稳定信息。',
  '只输出一个 JSON 数组，不要输出任何额外文字或代码块。',
  '可抽取三类：',
  '- fact：客观事实（工作、住址、家人、设备、正在做的项目等）',
  '- preference：偏好与习惯（喜欢/讨厌、作息、口头禅、常用工具）',
  '- event：值得记住的事件（今天发生的重要事、约定、计划）',
  '要求：最多 3 条；没有值得记的就输出 []；text 用第三人称陈述「主人…」且不超过 80 字；importance 在 0.3~0.9。',
  '不要记录寒暄、角色自己的话、临时情绪或对话里没有依据的推测。',
  '输出示例：[{"kind":"preference","text":"主人喜欢喝冰美式","importance":0.7}]',
].join('\n')

const REFLECTION_SYSTEM_PROMPT_TEMPLATE = [
  '你是 {NAME}，正在写今天的私人日记。它只会作为你自己的长期记忆保存，不会发给别人。',
  '请用第一人称、贴合角色口吻，根据今天的对话与记忆写一段 60~150 字的反思：',
  '今天了解了 {MASTER} 什么、有什么感受、明天想为 {MASTER} 做什么。',
  '只输出日记正文，不要 markdown 标题，不要加引号，不要复述对话原文。',
].join('\n')

interface LlmTextOptions {
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
}

/** 用当前配置的 LLM 生成一段文本；未配置/失败/超时返回 null（绝不抛错阻塞对话） */
async function llmText(messages: ChatMessage[], opts: LlmTextOptions = {}): Promise<string | null> {
  const cfg = loadConfig()
  if (!cfg.llm_endpoint || !cfg.llm_model) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000)
  let text = ''
  try {
    const impl = buildProvider(cfg.llm_provider, cfg.llm_endpoint, cfg.llm_api_key)
    await impl.chatStream(
      messages,
      {
        model: cfg.llm_model,
        temperature: opts.temperature ?? 0.3,
        max_tokens: opts.maxTokens ?? 600,
      },
      (evt) => {
        if (evt.delta) text += evt.delta
      },
      ctrl.signal,
    )
    if (ctrl.signal.aborted) return null
    const trimmed = text.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch (e) {
    console.warn('[memory] LLM helper failed (non-fatal):', e instanceof Error ? e.message : e)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 解析 LLM 抽取输出为记忆草稿。
 * 返回 null = 没找到合法 JSON 数组（调用方应回退启发式）；返回 [] = 模型明确认为没什么可记。
 */
export function parseExtractedMemories(raw: string): ExtractedMemoryDraft[] | null {
  if (!raw) return null
  let text = raw.trim()
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const out: ExtractedMemoryDraft[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const kind = String(obj.kind ?? '').toLowerCase()
    const t = typeof obj.text === 'string' ? obj.text.trim() : ''
    if (!EXTRACT_KINDS.has(kind) || !t) continue
    const impRaw = typeof obj.importance === 'number' ? obj.importance : Number(obj.importance)
    const importance = Number.isFinite(impRaw) ? Math.min(0.95, Math.max(0.3, impRaw)) : 0.5
    out.push({
      kind: kind as ExtractedMemoryDraft['kind'],
      text: t.slice(0, 200),
      importance,
    })
    if (out.length >= MAX_EXTRACTED) break
  }
  return out
}

/** 无 LLM / LLM 输出不可解析时的正则启发式兜底（v0.15 旧逻辑，保持兼容） */
function heuristicDrafts(userText: string, assistantText: string): ExtractedMemoryDraft[] {
  const out: ExtractedMemoryDraft[] = []
  const preferenceMatch = userText.match(/(我喜欢|我讨厌|我是|我在做|我的工作是|我每天)/)
  if (preferenceMatch) {
    out.push({ kind: 'preference', text: userText.slice(0, 200), importance: 0.7 })
  } else if (userText.length > 50) {
    out.push({
      kind: 'event',
      text: `${userText.slice(0, 100)} → ${assistantText.slice(0, 100)}`,
      importance: 0.4,
    })
  }
  return out
}

/**
 * 对话 turn 完成后抽取长期记忆：
 * 1. 优先 LLM 结构化抽取（fact / preference / event + importance + 第三人称文本）
 * 2. LLM 未配置/失败/输出无法解析 → 回退正则启发式
 * 3. 每条用真 embedding（或 hash 兜底）写入当前 active character 的 memory.db，去重已存在文本
 */
export async function extractMemoriesFromTurn(
  userText: string,
  assistantText: string,
  turnId: string,
): Promise<Memory[]> {
  const active = getActiveCharacter()
  if (!active) return []

  const existing = new Set(listMemories(active.id, { limit: 500 }).map((m) => m.text))
  let drafts: ExtractedMemoryDraft[] = []

  const raw = await llmText(
    [
      { role: 'system', content: EXTRACT_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `【主人】${userText.slice(0, 1500)}\n【${active.name}】${assistantText.slice(0, 1500)}`,
      },
    ],
    { temperature: 0.2, maxTokens: 600, timeoutMs: 15_000 },
  )
  const parsed = raw ? parseExtractedMemories(raw) : null
  drafts = parsed ?? heuristicDrafts(userText, assistantText)

  const memories: Memory[] = []
  for (const d of drafts) {
    if (existing.has(d.text)) continue
    const { vector } = await embedTextDetailed(d.text)
    const m = addMemoryForActive({
      kind: d.kind,
      text: d.text,
      embedding: vector,
      importance: d.importance,
      source: turnId,
    })
    if (m) {
      existing.add(d.text)
      memories.push(m)
    }
  }
  return memories
}

const migrationInFlight = new Map<string, Promise<void>>()

/**
 * 真 embedding 迁移：把该角色 memory.db 里「维度 != 当前真向量维度」的旧记忆
 * （v0.22 及以前的 32 维 hash、空向量 [] 等）逐条重嵌入并回写。
 * 全部维度已匹配时不发任何 embedding 请求（只读一次 SQLite）；并发调用复用同一个 Promise。
 */
export async function ensureMemoryEmbeddings(characterId: string): Promise<void> {
  const existing = migrationInFlight.get(characterId)
  if (existing) return existing
  const job = (async () => {
    const dim = await getRealEmbeddingDim()
    if (dim === null || isEmbeddingCoolingDown()) return
    const all = listAllMemories(characterId)
    let migrated = 0
    for (const m of all) {
      if (m.embedding.length === dim) continue
      if (isEmbeddingCoolingDown()) break
      const r = await embedTextDetailed(m.text)
      if (!r.real || r.vector.length !== dim) break
      updateMemoryEmbedding(characterId, m.id, r.vector)
      migrated += 1
    }
    if (migrated > 0) {
      console.log(`[memory] re-embedded ${migrated}/${all.length} memories (${characterId}, dim=${dim})`)
    }
  })()
  migrationInFlight.set(characterId, job)
  try {
    await job
  } finally {
    migrationInFlight.delete(characterId)
  }
}

/**
 * 给 chat 提供 RAG 上下文 — 真 embedding 检索与当前 query 相关的长期记忆，prepend 到 prompt。
 * 真向量模式下过滤掉 score 过低的命中（避免把不相关记忆硬塞给 LLM）；hash 模式保持旧行为。
 */
export async function buildRagContext(queryText: string, k = 5): Promise<string> {
  const active = getActiveCharacter()
  if (!active) return ''
  await ensureMemoryEmbeddings(active.id)
  const { vector: queryEmbedding, real } = await embedTextDetailed(queryText, { query: true })
  const hits = searchMemories(active.id, queryEmbedding, k)
  const relevant = real ? hits.filter((h) => h.score > 0.05) : hits
  if (relevant.length === 0) return ''
  const lines = [`# 关于 ${active.call_master_as}（长期记忆，相关度排序）`]
  for (const h of relevant) {
    const dateStr = new Date(h.ts).toLocaleDateString('zh-CN')
    lines.push(`- [${dateStr} · ${h.kind}] ${h.text}`)
  }
  lines.push('')
  return lines.join('\n')
}

export interface DailyReflectionResult {
  ok: boolean
  reflection?: Memory
  reason?: string
}

function startOfToday(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * 每日反思 — 角色基于今天（本地时区 0 点起）的对话与记忆写一段第一人称总结，
 * 作为 kind='reflection' source='daily_reflection' 写入 memory.db。
 * 幂等：当天已写过直接返回已有条目（reason='already_today'）；
 * 今天没有任何对话/记忆 → 不写垃圾记忆，返回 reason='nothing_today'。
 * 未配置 LLM 或调用失败 → 用确定性统计摘要兜底（不再写死「占位 reflection」）。
 */
export async function dailyReflection(): Promise<DailyReflectionResult> {
  const active = getActiveCharacter()
  if (!active) return { ok: false, reason: 'no active character' }

  const dayStart = startOfToday()
  const existingToday = listMemories(active.id, { kind: 'reflection', limit: 50 }).find(
    (m) => m.source === 'daily_reflection' && m.ts >= dayStart,
  )
  if (existingToday) return { ok: true, reflection: existingToday, reason: 'already_today' }

  let turns: StoredTurn[] = []
  try {
    turns = listRecent(200).filter((t) => t.ts >= dayStart && !t.error)
  } catch (e) {
    console.warn('[memory] dailyReflection history read failed (non-fatal):', e)
  }
  const todayMemories = listMemories(active.id, { limit: 200 }).filter(
    (m) => m.ts >= dayStart && m.kind !== 'reflection' && !m.source.startsWith('daily_reflection'),
  )
  const userTurns = turns.filter((t) => t.role === 'user')
  if (userTurns.length === 0 && todayMemories.length === 0) {
    return { ok: false, reason: 'nothing_today' }
  }

  let text: string | null = null
  if (turns.length > 0) {
    const transcript = turns
      .slice(-40)
      .map((t) => `${t.role === 'user' ? '主人' : active.name}: ${t.text.slice(0, 200)}`)
      .join('\n')
    const memLines = todayMemories
      .slice(0, 15)
      .map((m) => `- [${m.kind}] ${m.text}`)
      .join('\n')
    const prompt = REFLECTION_SYSTEM_PROMPT_TEMPLATE
      .replace(/\{NAME\}/g, active.name)
      .replace(/\{MASTER\}/g, active.call_master_as)
    const raw = await llmText(
      [
        { role: 'system', content: prompt },
        {
          role: 'user',
          content: `今天的对话：\n${transcript}\n\n今天记下的记忆：\n${memLines || '（无）'}`,
        },
      ],
      { temperature: 0.6, maxTokens: 400, timeoutMs: 20_000 },
    )
    if (raw) text = raw.replace(/```[\s\S]*?```/g, '').trim().slice(0, 300)
  }

  if (!text) {
    const snippets = todayMemories
      .slice(0, 3)
      .map((m) => m.text.slice(0, 40))
      .filter((s) => s.length > 0)
    text =
      `今天和${active.call_master_as}聊了 ${userTurns.length} 句，记下了 ${todayMemories.length} 条关于${active.call_master_as}的事` +
      (snippets.length > 0 ? `：${snippets.join('；')}` : '') +
      '。'
  }

  const { vector } = await embedTextDetailed(text)
  const m = addMemoryForActive({
    kind: 'reflection',
    text,
    embedding: vector,
    importance: 0.6,
    source: 'daily_reflection',
  })
  return m ? { ok: true, reflection: m } : { ok: false, reason: 'save failed' }
}

let reflectionTimer: ReturnType<typeof setInterval> | null = null
let reflectionKickoff: ReturnType<typeof setTimeout> | null = null
let reflectionInFlight = false

/** 定时器/启动检查的统一入口（导出给测试与主进程手动触发） */
export async function runScheduledReflection(): Promise<void> {
  if (reflectionInFlight) return
  reflectionInFlight = true
  try {
    const r = await dailyReflection()
    if (r.ok && r.reason !== 'already_today' && r.reflection) {
      console.log(`[memory] daily reflection saved: ${r.reflection.text.slice(0, 60)}`)
    }
  } catch (e) {
    console.warn('[memory] scheduled reflection failed:', e)
  } finally {
    reflectionInFlight = false
  }
}

/**
 * 主进程启动时调用：启动 60s 后检查一次（不阻塞启动），之后每 30 分钟检查一次。
 * dailyReflection 本身按「本地自然日」幂等，所以同一天只会写一条；跨天后的首次检查会生成新反思。
 */
export function startDailyReflectionScheduler(intervalMs = 30 * 60 * 1000): void {
  if (reflectionTimer) return
  reflectionKickoff = setTimeout(() => {
    void runScheduledReflection()
  }, 60_000)
  reflectionTimer = setInterval(() => {
    void runScheduledReflection()
  }, intervalMs)
}

export function stopDailyReflectionScheduler(): void {
  if (reflectionKickoff) {
    clearTimeout(reflectionKickoff)
    reflectionKickoff = null
  }
  if (reflectionTimer) {
    clearInterval(reflectionTimer)
    reflectionTimer = null
  }
}
