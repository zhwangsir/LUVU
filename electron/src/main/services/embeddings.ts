/**
 * 文本 embedding —— 真调 embedding 服务；未配 endpoint 或失败 → hash 兜底。
 *
 * v0.23（记忆与 RAG 真落地）：
 * - embedTextDetailed 返回 { vector, real }，让调用方知道拿到的是真语义向量还是 32 维 hash 兜底
 * - 真 endpoint 失败后进入 30s 冷却（cooldown），避免每轮对话/每条迁移都重复打挂掉的 endpoint
 * - getRealEmbeddingDim 按 provider+endpoint+model 缓存维度，供记忆重嵌入迁移判断「旧向量是否过期」
 * - fallbackEmbedding 从 memory-extractor 挪到这里，消除 memory-extractor ↔ embeddings 循环依赖
 *
 * v0.24（本机模型栈接通）：
 * - 新增 embedding_provider='f16le'：适配自定义 POST /embed 协议
 *   请求 {"texts":[...],"query":bool} → 响应 {"dim":512,"format":"f16le","vectors":[base64]}
 *   （workstation:8388 的 bge-small-zh-v1.5 即此协议）
 * - provider / endpoint 都来自 RuntimeConfig（embedding_provider / embedding_endpoint），不写死地址；
 *   默认 provider 仍是 openai_compat（标准 /v1/embeddings），旧配置无需迁移
 */
import type { EmbeddingProvider } from '@shared/types'
import { loadConfig } from './config-store'

const FAILURE_COOLDOWN_MS = 30_000
/** 与 v0.23 对齐：超长文本截断，避免一次性把整篇文档塞进向量服务 */
const MAX_EMBED_CHARS = 8000

function resolveProvider(raw: string | undefined): EmbeddingProvider {
  return raw === 'f16le' ? 'f16le' : 'openai_compat'
}

/** 是否已配置到「可发起真向量请求」的程度 */
function isConfigured(provider: EmbeddingProvider, endpoint: string, model: string): boolean {
  if (!endpoint) return false
  // f16le 自定义协议请求体不带 model；embedding_model 仅作备注，可留空
  return provider === 'f16le' ? true : Boolean(model)
}

function embeddingsUrl(provider: EmbeddingProvider, endpoint: string): string {
  const base = endpoint.replace(/\/+$/, '')
  if (provider === 'f16le') {
    // 允许 endpoint 填 http://host:8388 或 http://host:8388/embed
    return /\/embed$/.test(base) ? base : `${base}/embed`
  }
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

/**
 * IEEE 754 binary16 小端（f16le）base64 → number[]。
 * 手写解码，避免依赖 Electron 33（Node 20）没有的 DataView.getFloat16 / Float16Array。
 */
export function decodeF16leVector(base64: string, expectedDim?: number): number[] {
  const buf = Buffer.from(base64, 'base64')
  if (buf.length === 0 || buf.length % 2 !== 0) {
    throw new Error(`f16le 向量字节长度非法: ${buf.length}`)
  }
  const dim = buf.length / 2
  if (expectedDim !== undefined && dim !== expectedDim) {
    throw new Error(`f16le 向量维度不匹配: 声明 dim=${expectedDim}，实际 ${dim}`)
  }
  const out = new Array<number>(dim)
  for (let i = 0; i < dim; i++) {
    const h = buf.readUInt16LE(i * 2)
    const sign = h & 0x8000 ? -1 : 1
    const exp = (h >> 10) & 0x1f
    const frac = h & 0x3ff
    if (exp === 0) {
      // subnormal（含 ±0）：frac * 2^-24
      out[i] = frac === 0 ? 0 : sign * frac * 2 ** -24
    } else if (exp === 0x1f) {
      out[i] = frac === 0 ? sign * Infinity : NaN
    } else {
      out[i] = sign * (1 + frac / 1024) * 2 ** (exp - 15)
    }
  }
  return out
}

let cooldownUntil = 0

/** 真 endpoint 刚失败过 → 冷却期内直接走 hash，不再发请求 */
export function isEmbeddingCoolingDown(): boolean {
  return Date.now() < cooldownUntil
}

/** 是否配置了真 embedding 服务（f16le 只需 endpoint；openai_compat 需 endpoint + model） */
export function hasRealEmbedding(): boolean {
  const cfg = loadConfig()
  const provider = resolveProvider(cfg.embedding_provider)
  const endpoint = cfg.embedding_endpoint?.trim() ?? ''
  const model = cfg.embedding_model?.trim() ?? ''
  return isConfigured(provider, endpoint, model)
}

export interface EmbedResult {
  vector: number[]
  /** true = 来自远端/本地 embedding 服务；false = 32 维 hash 兜底 */
  real: boolean
}

export interface EmbedTextOptions {
  /**
   * true = 检索 query；false/省略 = 待入库的文档/记忆。
   * 仅 f16le 协议会放进请求体 query 字段（bge 系列 query 侧可能带检索指令），OpenAI 兼容协议忽略。
   */
  query?: boolean
}

interface F16leEmbedResponse {
  dim?: number
  format?: string
  vectors?: string[]
}

async function requestEmbedding(
  provider: EmbeddingProvider,
  endpoint: string,
  model: string,
  text: string,
  opts: EmbedTextOptions,
): Promise<number[]> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  const clipped = text.slice(0, MAX_EMBED_CHARS)
  try {
    if (provider === 'f16le') {
      const res = await fetch(embeddingsUrl('f16le', endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: [clipped], query: opts.query === true }),
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as F16leEmbedResponse
      if (json.format !== 'f16le') {
        throw new Error(`不支持的向量格式: ${String(json.format)}`)
      }
      const b64 = Array.isArray(json.vectors) ? json.vectors[0] : undefined
      if (typeof b64 !== 'string' || b64.length === 0) throw new Error('响应无 vector')
      const dim = typeof json.dim === 'number' && json.dim > 0 ? json.dim : undefined
      const vec = decodeF16leVector(b64, dim)
      if (vec.length === 0) throw new Error('响应无 embedding')
      return vec
    }

    const res = await fetch(embeddingsUrl('openai_compat', endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: clipped }),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> }
    const vec = json.data?.[0]?.embedding
    if (Array.isArray(vec) && vec.length > 0) return vec
    throw new Error('响应无 embedding')
  } finally {
    clearTimeout(timer)
  }
}

/** 调真 embedding 服务；任何失败都回退 hash 且不抛错 */
export async function embedTextDetailed(
  text: string,
  opts: EmbedTextOptions = {},
): Promise<EmbedResult> {
  const cfg = loadConfig()
  const provider = resolveProvider(cfg.embedding_provider)
  const endpoint = cfg.embedding_endpoint?.trim() ?? ''
  const model = cfg.embedding_model?.trim() ?? ''
  if (!isConfigured(provider, endpoint, model)) {
    return { vector: fallbackEmbedding(text), real: false }
  }
  if (isEmbeddingCoolingDown()) return { vector: fallbackEmbedding(text), real: false }
  try {
    const vec = await requestEmbedding(provider, endpoint, model, text, opts)
    return { vector: vec, real: true }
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
export async function embedText(text: string, opts: EmbedTextOptions = {}): Promise<number[]> {
  return (await embedTextDetailed(text, opts)).vector
}

let dimCache: { key: string; dim: number } | null = null

/**
 * 真 embedding 的向量维度（探测一次后按 provider+endpoint+model 缓存）。
 * 未配置 / 冷却中 / 失败 → null。用于判断记忆里的旧向量（32 维 hash 或 []）是否需要重嵌入。
 */
export async function getRealEmbeddingDim(): Promise<number | null> {
  const cfg = loadConfig()
  const provider = resolveProvider(cfg.embedding_provider)
  const endpoint = cfg.embedding_endpoint?.trim() ?? ''
  const model = cfg.embedding_model?.trim() ?? ''
  if (!isConfigured(provider, endpoint, model)) return null
  const key = `${provider}\u0000${endpoint}\u0000${model}`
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
