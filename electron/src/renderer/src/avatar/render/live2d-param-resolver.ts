/**
 * v0.25: Live2D 口型参数解析（纯函数，不依赖 pixi / DOM，可单测）。
 *
 * 背景：LUVU 之前把嘴型写死成 `ParamMouthOpenY`，但业界模型命名并不统一：
 *   - 桃瀬ひより / Ren / Kei：`ParamMouthOpenY`（model3.json 的 LipSync 组也是它）
 *   - Haru：全大写 `PARAM_MOUTH_OPEN_Y`
 *   - 虹色まお：LipSync 组 Id 是 `ParamA`（不是 ParamMouthOpenY）
 *   - Rice：完全没有嘴部参数（无法驱动说话）
 *
 * 嘴部开合参数解析优先级：
 *   1. model3.json `Groups` 里 Name=LipSync 的组 Id（取第一个在模型里真实存在的）
 *   2. 模型实际参数表里「归一化后等于 parammouthopeny」的参数（兼容 PARAM_MOUTH_OPEN_Y 等大小写/下划线差异）
 *   3. 兜底写 `ParamMouthOpenY`（模型没有该参数时 Cubism 静默忽略，不会崩）
 *
 * 嘴型形状（ParamMouthForm）与 VRoid 风格独立元音参数（ParamMouthA/E/I/O/U）没有 Groups 概念，
 * 统一按「归一化后同名」在参数表里找，找不到就写标准名（Cubism 静默忽略未知参数）。
 */

/** model3.json 的 Groups 条目（Target=Parameter 时 Ids 是参数 Id） */
export interface Live2DParamGroup {
  Target?: string
  Name?: string
  Ids?: string[]
}

export type ParamIdSource = 'lipsync-group' | 'param-scan' | 'fallback'

export interface LipSyncParamResolution {
  /** 嘴部开合参数 Id */
  mouthOpenId: string
  mouthOpenSource: ParamIdSource
  /** 嘴型形状参数 Id */
  mouthFormId: string
  mouthFormSource: ParamIdSource
  /** VRoid 风格独立元音参数 Id（多数 Cubism 4 模型没有 → 写标准名，SDK 静默忽略） */
  vowelIds: { A: string; E: string; I: string; O: string; U: string }
}

export const DEFAULT_MOUTH_OPEN_PARAM = 'ParamMouthOpenY'
export const DEFAULT_MOUTH_FORM_PARAM = 'ParamMouthForm'
export const DEFAULT_VOWEL_PARAMS = {
  A: 'ParamMouthA',
  E: 'ParamMouthE',
  I: 'ParamMouthI',
  O: 'ParamMouthO',
  U: 'ParamMouthU',
} as const

export type VowelKey = keyof typeof DEFAULT_VOWEL_PARAMS

/**
 * 参数名归一化：忽略大小写与下划线等分隔符。
 * `PARAM_MOUTH_OPEN_Y` / `ParamMouthOpenY` / `param-mouth-open-y` → `parammouthopeny`
 */
export function normalizeParamId(id: string | null | undefined): string {
  return String(id ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * 用模型实际参数表建索引：归一化名 → 真实参数 Id（先出现的优先）。
 * 参数表为空（拿不到）时返回空 Map —— 调用方据此走「盲写标准名」路径。
 */
export function buildParamIdIndex(
  parameterIds: ReadonlyArray<string> | null | undefined,
): Map<string, string> {
  const index = new Map<string, string>()
  for (const raw of parameterIds ?? []) {
    const id = String(raw ?? '')
    if (!id) continue
    const key = normalizeParamId(id)
    if (key && !index.has(key)) index.set(key, id)
  }
  return index
}

/** 在索引里按标准名找真实 Id（大小写/下划线不敏感）；索引为空或找不到 → null */
export function lookupParamId(index: Map<string, string>, wanted: string): string | null {
  if (index.size === 0) return null
  return index.get(normalizeParamId(wanted)) ?? null
}

/** 从 model3.json Groups 里取 LipSync 组的 Id 列表（Name 大小写不敏感；Target 缺省视为 Parameter） */
export function readLipSyncGroupIds(
  groups: ReadonlyArray<Live2DParamGroup> | null | undefined,
): string[] {
  const out: string[] = []
  if (!Array.isArray(groups)) return out
  for (const g of groups) {
    if (!g || typeof g !== 'object') continue
    if (!/^lipsync$/i.test(String(g.Name ?? '').trim())) continue
    const target = String(g.Target ?? 'Parameter').trim()
    if (target && !/^parameter$/i.test(target)) continue
    for (const raw of Array.isArray(g.Ids) ? g.Ids : []) {
      const id = String(raw ?? '').trim()
      if (id) out.push(id)
    }
  }
  return out
}

/**
 * 解析口型相关参数 Id。
 * @param groups model3.json 的 Groups（可空）
 * @param parameterIds 模型实际参数 Id 列表（可空；为空时无法校验存在性，退化为「组 Id / 标准名」）
 */
export function resolveLipSyncParams(opts: {
  groups?: ReadonlyArray<Live2DParamGroup> | null | undefined
  parameterIds?: ReadonlyArray<string> | null | undefined
}): LipSyncParamResolution {
  const index = buildParamIdIndex(opts.parameterIds)
  const hasIndex = index.size > 0

  // 1) LipSync 组优先
  let mouthOpenId = ''
  let mouthOpenSource: ParamIdSource = 'fallback'
  for (const id of readLipSyncGroupIds(opts.groups)) {
    if (hasIndex) {
      const actual = lookupParamId(index, id)
      if (!actual) continue // 组里列了但模型实际没有这个参数 → 试下一个
      mouthOpenId = actual
    } else {
      mouthOpenId = id
    }
    mouthOpenSource = 'lipsync-group'
    break
  }

  // 2) 参数表扫描（兼容 PARAM_MOUTH_OPEN_Y）
  if (!mouthOpenId) {
    const scanned = lookupParamId(index, DEFAULT_MOUTH_OPEN_PARAM)
    if (scanned) {
      mouthOpenId = scanned
      mouthOpenSource = 'param-scan'
    }
  }

  // 3) 兜底标准名
  if (!mouthOpenId) mouthOpenId = DEFAULT_MOUTH_OPEN_PARAM

  const scannedForm = lookupParamId(index, DEFAULT_MOUTH_FORM_PARAM)
  const mouthFormId = scannedForm ?? DEFAULT_MOUTH_FORM_PARAM
  const mouthFormSource: ParamIdSource = scannedForm ? 'param-scan' : 'fallback'

  const vowelIds: Record<VowelKey, string> = { ...DEFAULT_VOWEL_PARAMS }
  for (const k of Object.keys(DEFAULT_VOWEL_PARAMS) as VowelKey[]) {
    const scanned = lookupParamId(index, DEFAULT_VOWEL_PARAMS[k])
    if (scanned) vowelIds[k] = scanned
  }

  return { mouthOpenId, mouthOpenSource, mouthFormId, mouthFormSource, vowelIds }
}
