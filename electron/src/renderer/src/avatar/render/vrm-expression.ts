/**
 * v0.24: VRM 表情 / 口型通道适配（纯函数 + 通道抽象，不依赖 three / DOM，可单测）。
 *
 * 为什么有两套通道：
 * - VRM 1.0：标准是 VRMExpressionManager（preset: happy/angry/sad/relaxed/surprised/aa/ih/ou/ee/oh/blink…）
 * - VRM 0.x：原始文件是 blendShapeMaster（preset: joy/angry/sorrow/fun/surprised/a/i/u/e/o/blink…）
 *   three-vrm v3 加载 0.x 时会把 blendShapeMaster 归一化成 expressionManager（joy→happy、a→aa…），
 *   但旧版 three-vrm / 直接透传的 VRM0 对象仍只有 blendShapeMaster —— 这里两条都支持。
 *
 * 情绪映射沿用 Live2D 的 EmotionId 语义（happy/sad/angry/surprise/shy/tease/sleepy/missing/anxious/neutral），
 * 口型直接吃 wlipsync 的五元音权重 + mouthOpen。
 */

export const VRM_MOUTH_PRESETS = ['aa', 'ih', 'ou', 'ee', 'oh'] as const
export type VrmMouthPreset = (typeof VRM_MOUTH_PRESETS)[number]

export const VRM_EMOTION_PRESETS = ['happy', 'angry', 'sad', 'relaxed', 'surprised'] as const
export type VrmEmotionPreset = (typeof VRM_EMOTION_PRESETS)[number]

export const VRM_BLINK_PRESETS = ['blink', 'blinkLeft', 'blinkRight'] as const
export type VrmBlinkPreset = (typeof VRM_BLINK_PRESETS)[number]

/** 每帧需要平滑/写入的全部通道（口型 + 情绪 + 眨眼） */
export const VRM_TRACKED_EXPRESSIONS: readonly string[] = [
  ...VRM_MOUTH_PRESETS,
  ...VRM_BLINK_PRESETS,
  ...VRM_EMOTION_PRESETS,
]

export interface VowelWeights {
  A: number
  E: number
  I: number
  O: number
  U: number
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** 情绪 → VRM 标准表情权重（未经 intensity 缩放的基础配比） */
const EMOTION_TO_VRM: Record<string, Partial<Record<VrmEmotionPreset, number>>> = {
  happy: { happy: 1.0, relaxed: 0.2 },
  sad: { sad: 0.95 },
  angry: { angry: 1.0 },
  surprise: { surprised: 1.0 },
  surprised: { surprised: 1.0 },
  shy: { happy: 0.4, relaxed: 0.4 },
  tease: { happy: 0.8, relaxed: 0.25 },
  sleepy: { relaxed: 0.65, sad: 0.1 },
  missing: { sad: 0.6, relaxed: 0.15 },
  anxious: { sad: 0.35, surprised: 0.15 },
  relaxed: { relaxed: 1.0 },
  calm: {},
  neutral: {},
}

/**
 * 情绪 + 强度 → VRM 1.0 规范表情权重。
 * - neutral / calm / 未知情绪 → {}（清空情绪表情）
 * - intensity <= 0.1 → {}（避免微调闪烁，与 Live2D intensity>0.3 才换表情的意图一致）
 * - 其余：strength = 0.3 + 0.7 * intensity，保证轻情绪也看得出、强情绪接近满权重
 */
export function emotionToVrmExpressions(
  emotion: string | undefined | null,
  intensity: number | undefined | null,
): Record<string, number> {
  const key = (emotion ?? 'neutral').toLowerCase()
  const base = EMOTION_TO_VRM[key]
  const out: Record<string, number> = {}
  if (!base) return out
  const i = typeof intensity === 'number' && Number.isFinite(intensity) ? clamp01(intensity) : 0.5
  if (i <= 0.1) return out
  const strength = 0.3 + 0.7 * i
  for (const [name, w] of Object.entries(base)) {
    if (typeof w === 'number' && w > 0) out[name] = clamp01(w * strength)
  }
  return out
}

/**
 * wlipsync 五元音 + mouthOpen → VRM 口型通道权重。
 * 以最强元音归一化到 mouthOpen（<=1），保持元音之间的相对比例；
 * 若 lipsync 有值但元音全 0（降级路径）→ 用 aa 兜底张合，保证说话时嘴一定会动。
 */
export function vowelsToVrmMouth(
  vowels: Partial<VowelWeights> | null | undefined,
  mouthOpen: number,
): Record<VrmMouthPreset, number> {
  const out: Record<VrmMouthPreset, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
  const open = clamp01(mouthOpen)
  if (open <= 0.001) return out
  const a = clamp01(vowels?.A ?? 0)
  const e = clamp01(vowels?.E ?? 0)
  const i = clamp01(vowels?.I ?? 0)
  const o = clamp01(vowels?.O ?? 0)
  const u = clamp01(vowels?.U ?? 0)
  const maxV = Math.max(a, e, i, o, u)
  if (maxV <= 0.001) {
    out.aa = open
    return out
  }
  const factor = open / maxV
  out.aa = clamp01(a * factor)
  out.ih = clamp01(i * factor)
  out.ou = clamp01(u * factor)
  out.ee = clamp01(e * factor)
  out.oh = clamp01(o * factor)
  return out
}

/** VRM 1.0 规范名 → VRM 0.x blendShapeMaster 的 presetName */
const VRM0_PRESET_NAMES: Record<string, string> = {
  aa: 'a',
  ih: 'i',
  ou: 'u',
  ee: 'e',
  oh: 'o',
  happy: 'joy',
  angry: 'angry',
  sad: 'sorrow',
  relaxed: 'fun',
  surprised: 'surprised',
  blink: 'blink',
  blinkLeft: 'blink_l',
  blinkRight: 'blink_r',
  lookUp: 'lookup',
  lookDown: 'lookdown',
  lookLeft: 'lookleft',
  lookRight: 'lookright',
  neutral: 'neutral',
}

/** 把规范表情名转为 VRM 0.x blendShapeMaster presetName（已是 0.x 名则原样返回） */
export function toVrm0PresetName(name: string): string {
  return VRM0_PRESET_NAMES[name] ?? name
}

export interface VrmExpressionManagerLike {
  setValue(name: string, weight: number): void
  getValue?(name: string): number | null
}

export interface VrmBlendShapeGroupLike {
  presetName?: string
  setValue?: (weight: number) => void
}

export interface VrmBlendShapeMasterLike {
  blendShapeGroups?: VrmBlendShapeGroupLike[]
  setValue?: (weight: number) => void
}

export interface VrmExpressionSource {
  expressionManager?: VrmExpressionManagerLike | null | undefined
  blendShapeMaster?: VrmBlendShapeMasterLike | null | undefined
}

export interface VrmExpressionChannel {
  readonly flavor: 'expressionManager' | 'blendShapeMaster' | 'none'
  setValue(name: string, weight: number): void
  getValue(name: string): number
}

/**
 * 创建表情写入通道：
 * 1) 有 expressionManager（VRM 1.0 原生 / three-vrm v3 归一化后的 VRM 0.x）→ 直接写规范名
 * 2) 只有 blendShapeMaster（VRM 0.x 原始对象）→ 规范名映射到 0.x presetName 后写 group.setValue
 * 3) 都没有 → no-op 通道（flavor='none'，极简/损坏模型也不崩）
 */
export function createVrmExpressionChannel(source: VrmExpressionSource): VrmExpressionChannel {
  const em = source.expressionManager
  if (em && typeof em.setValue === 'function') {
    return {
      flavor: 'expressionManager',
      setValue(name: string, weight: number): void {
        try {
          em.setValue(name, clamp01(weight))
        } catch {
          /* 未知表情 / 模型缺该 preset → 静默忽略 */
        }
      },
      getValue(name: string): number {
        try {
          const v = em.getValue?.(name)
          return typeof v === 'number' && Number.isFinite(v) ? v : 0
        } catch {
          return 0
        }
      },
    }
  }

  const master = source.blendShapeMaster
  if (master && Array.isArray(master.blendShapeGroups) && master.blendShapeGroups.length > 0) {
    const byPreset = new Map<string, VrmBlendShapeGroupLike>()
    for (const g of master.blendShapeGroups) {
      const n = String(g.presetName ?? '').toLowerCase()
      if (n && !byPreset.has(n)) byPreset.set(n, g)
    }
    const hasSetter = master.blendShapeGroups.some((g) => typeof g.setValue === 'function')
    if (hasSetter) {
      const last = new Map<string, number>()
      return {
        flavor: 'blendShapeMaster',
        setValue(name: string, weight: number): void {
          const w = clamp01(weight)
          last.set(name, w)
          const v0 = toVrm0PresetName(name).toLowerCase()
          const group = byPreset.get(v0) ?? byPreset.get(name.toLowerCase())
          try {
            group?.setValue?.(w)
          } catch {
            /* 忽略单个 group 异常 */
          }
        },
        getValue(name: string): number {
          return last.get(name) ?? 0
        },
      }
    }
  }

  return {
    flavor: 'none',
    setValue(): void {
      /* no-op */
    },
    getValue(): number {
      return 0
    },
  }
}
