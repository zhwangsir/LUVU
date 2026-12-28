/**
 * 文本 embedding —— 真调 OpenAI-compat /v1/embeddings；未配 endpoint 或失败 → hash 兜底。
 *
 * v0.23（记忆与 RAG 真落地）：
 * - embedTextDetailed 返回 { vector, real }，让调用方知道拿到的是真语义向量还是 32 维 hash 兜底
 * - 真 endpoint 失败后进入 30s 冷却（cooldown），避免每轮对话/每条迁移都重复打挂掉的 endpoint
 * - getRealEmbeddingDim 按 endpoint+model 缓存维度，供记忆重嵌入迁移判断「旧向量是否过期」
 * - fallbackEmbedding 从 memory-extractor 挪到这里，消除 memory-extractor ↔ embeddings 循环依赖
 */
import { loadConfig } from './config-store'

const FAILURE_COOLDOWN_MS = 30_000

function embeddingsUrl(endpoint: string): string {
  const base = endpoint.replace(/\/+$/, '')
  if (/\/embeddings$/.test(base)) return base
  if (/\/v1$/.test(base)) return `${base}/embeddings`
  return `${base}/v1/embeddings`
}

/**
 * Fallback embedding — 32 维 hash 编码，无 embedding endpoint 或端点失败时用。
 * 不是语义向量：仅字符位置/码点哈希归一化，跨文本同义改写的召回很弱。
 */
export function fallbackEmbedding(text: string): number[] {
  const vec = new Array(32).fill(0) as number[]
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    const idx = i % 32
    vec[idx]! += (c % 17) / 17 - 0.5
  }
  let mag = 0
  for (const v of vec) mag += v * v
  mag = Math.sqrt(mag) || 1
  return vec.map((v) => v / mag)
}

let cooldownUntil = 0

/** 真 endpoint 刚失败过 → 冷却期内直接走 hash，不再发请求 */
export function isEmbeddingCoolingDown(): boolean {
  return Date.now() < cooldownUntil
}

/** 是否配置了真 embedding endpoint + model */
export function hasRealEmbedding(): boolean {
  const cfg = loadConfig()
  return Boolean(cfg.embedding_endpoint?.trim() && cfg.embedding_model?.trim())
}

export interface EmbedResult {
  vector: number[]
  /** true = 来自远端/本地 embedding 服务；false = 32 维 hash 兜底 */
  real: boolean
}

/** 调 embeddings endpoint（OpenAI 兼容 /embeddings）；任何失败都回退 hash 且不抛错 */
export async function embedTextDetailed(text: string): Promise<EmbedResult> {
  const cfg = loadConfig()
  const endpoint = cfg.embedding_endpoint?.trim()
  const model = cfg.embedding_model?.trim()
  if (!endpoint || !model) return { vector: fallbackEmbedding(text), real: false }
  if (isEmbeddingCoolingDown()) return { vector: fallbackEmbedding(text), real: false }
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 5000)
    try {
      const res = await fetch(embeddingsUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: text.slice(0, 8000) }),
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> }
      const vec = json.data?.[0]?.embedding
      if (Array.isArray(vec) && vec.length > 0) return { vector: vec, real: true }
      throw new Error('响应无 embedding')
    } finally {
      clearTimeout(timer)
    }
  } catch (e) {
    cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS
    console.warn(
      '[embeddings] 失败，回退 hash（冷却 30s）:',
      e instanceof Error ? e.message : e,
    )
    return { vector: fallbackEmbedding(text), real: false }
  }
}

/** 返回 text 的 embedding 向量。真 endpoint 优先，失败/未配 → 32 维 hash 兜底。 */
export async function embedText(text: string): Promise<number[]> {
  return (await embedTextDetailed(text)).vector
}

let dimCache: { key: string; dim: number } | null = null

/**
 * 真 embedding 的向量维度（探测一次后按 endpoint+model 缓存）。
 * 未配置 / 冷却中 / 失败 → null。用于判断记忆里的旧向量（32 维 hash 或 []）是否需要重嵌入。
 */
export async function getRealEmbeddingDim(): Promise<number | null> {
  const cfg = loadConfig()
  const endpoint = cfg.embedding_endpoint?.trim()
  const model = cfg.embedding_model?.trim()
  if (!endpoint || !model) return null
  const key = `${endpoint}\u0000${model}`
  if (dimCache && dimCache.key === key) return dimCache.dim
  if (isEmbeddingCoolingDown()) return null
  const r = await embedTextDetailed('luvu memory embedding probe')
  if (!r.real) return null
  dimCache = { key, dim: r.vector.length }
  return r.vector.length
}

/** cosine 相似度；长度不一致（真/hash 混用）返回 0，安全降级。 */
export function cosineSim(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let ma = 0
  let mb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!
    ma += a[i]! * a[i]!
    mb += b[i]! * b[i]!
  }
  const denom = Math.sqrt(ma) * Math.sqrt(mb)
  return denom ? dot / denom : 0
}
