/**
 * v0.25: 参数级情绪表情（纯函数，不依赖 pixi / DOM，可单测）。
 *
 * 为什么需要：LUVU 的情绪切换原本只认模型自带的 `.exp3.json` 表情文件。
 * 桃瀬ひより / Haru / Rice / Kei 这些官方模型 **0 个表情文件** → 情绪不会出现在脸上。
 * 这里给「没有对应表情文件」的模型补一套 **参数级** 情绪：
 *   情绪 → 一组 Cubism 标准参数的增量（Add 叠加），不改角色设计、不改模型文件。
 *
 * 与表情文件的分工（见 Live2DInstance）：
 *   - 模型有匹配的表情文件 → 仍走表情文件（表情文件优先，不叠加参数）
 *   - 没有 → 走这里的参数增量
 *
 * 参数增量在 SDK 的 `beforeModelUpdate` 时点叠加（motion / 表情 / 眨眼 / 物理 / 姿势 之后、
 * 顶点计算之前），SDK 随后 `loadParameters()` 还原基线 → 不会跨帧累积。
 */

/** 一条参数增量（value 为「加在当前值上」的增量，不是绝对值） */
export interface ParamEmotionDelta {
  param: string
  value: number
}

export const PARAM_EMOTION_KEYS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprise',
  'shy',
  'tease',
  'sleepy',
  'anxious',
  'missing',
  'calm',
] as const

export type ParamEmotionKey = (typeof PARAM_EMOTION_KEYS)[number]

/**
 * 情绪名 → 预设 key。
 * 与 expression-matcher 的别名表保持一致（含本轮补的 anger / smug / crying），
 * 保证「表情文件匹配」和「参数级情绪」对同一个情绪名的理解相同。
 */
const PARAM_EMOTION_ALIASES: Record<string, ParamEmotionKey> = {
  happy: 'happy',
  joy: 'happy',
  glad: 'happy',
  smile: 'happy',
  sad: 'sad',
  sorrow: 'sad',
  cry: 'sad',
  crying: 'sad',
  angry: 'angry',
  anger: 'angry',
  mad: 'angry',
  rage: 'angry',
  surprise: 'surprise',
  surprised: 'surprise',
  shock: 'surprise',
  wow: 'surprise',
  shy: 'shy',
  blush: 'shy',
  embarrassed: 'shy',
  tease: 'tease',
  smug: 'tease',
  wink: 'tease',
  mischief: 'tease',
  sleepy: 'sleepy',
  sleep: 'sleepy',
  yawn: 'sleepy',
  anxious: 'anxious',
  nervous: 'anxious',
  worry: 'anxious',
  missing: 'missing',
  lonely: 'missing',
  longing: 'missing',
  calm: 'calm',
  neutral: 'neutral',
}

/**
 * 情绪预设（Cubism 标准参数名；全部在模型参数范围内，只做表情/头部微调，不改角色设计）。
 *
 * 取值沿用仓库既有约定（见 main/services/expression-pack.ts 的 8 标准表情）：
 *   - 眉角度：angry = 左 + / 右 −；sad = 左 − / 右 +
 *   - 嘴型：正值 = 微笑，负值 = 撇嘴
 *   - 眼开合 / 眼球 / 头部角度：正负按 Cubism 标准方向
 */
const PRESETS: Record<ParamEmotionKey, ParamEmotionDelta[]> = {
  neutral: [],
  calm: [{ param: 'ParamMouthForm', value: 0.12 }],
  happy: [
    { param: 'ParamMouthForm', value: 0.8 },
    { param: 'ParamMouthOpenY', value: 0.1 },
    { param: 'ParamEyeLSmile', value: 0.9 },
    { param: 'ParamEyeRSmile', value: 0.9 },
    { param: 'ParamCheek', value: 0.5 },
    { param: 'ParamBrowLY', value: 0.25 },
    { param: 'ParamBrowRY', value: 0.25 },
  ],
  sad: [
    { param: 'ParamMouthForm', value: -0.5 },
    { param: 'ParamBrowLY', value: -0.5 },
    { param: 'ParamBrowRY', value: -0.5 },
    { param: 'ParamBrowLAngle', value: -0.5 },
    { param: 'ParamBrowRAngle', value: 0.5 },
    { param: 'ParamEyeLOpen', value: -0.2 },
    { param: 'ParamEyeROpen', value: -0.2 },
    { param: 'ParamEyeBallY', value: -0.25 },
    { param: 'ParamAngleY', value: -5 },
  ],
  angry: [
    { param: 'ParamMouthForm', value: -0.7 },
    { param: 'ParamBrowLY', value: -1.0 },
    { param: 'ParamBrowRY', value: -1.0 },
    { param: 'ParamBrowLAngle', value: 1.0 },
    { param: 'ParamBrowRAngle', value: -1.0 },
    { param: 'ParamEyeLOpen', value: -0.12 },
    { param: 'ParamEyeROpen', value: -0.12 },
  ],
  surprise: [
    { param: 'ParamMouthOpenY', value: 0.6 },
    { param: 'ParamEyeLOpen', value: 0.3 },
    { param: 'ParamEyeROpen', value: 0.3 },
    { param: 'ParamBrowLY', value: 0.7 },
    { param: 'ParamBrowRY', value: 0.7 },
  ],
  shy: [
    { param: 'ParamCheek', value: 1.0 },
    { param: 'ParamMouthForm', value: 0.3 },
    { param: 'ParamEyeLOpen', value: -0.3 },
    { param: 'ParamEyeROpen', value: -0.3 },
    { param: 'ParamEyeBallX', value: -0.35 },
    { param: 'ParamEyeBallY', value: -0.3 },
    { param: 'ParamAngleY', value: -8 },
    { param: 'ParamAngleZ', value: 6 },
  ],
  tease: [
    { param: 'ParamMouthForm', value: 0.6 },
    { param: 'ParamCheek', value: 0.3 },
    { param: 'ParamBrowLY', value: 0.3 },
    { param: 'ParamBrowRY', value: 0.3 },
    { param: 'ParamEyeLOpen', value: -0.1 },
    { param: 'ParamEyeROpen', value: -0.55 },
    { param: 'ParamAngleZ', value: 8 },
  ],
  sleepy: [
    { param: 'ParamEyeLOpen', value: -0.7 },
    { param: 'ParamEyeROpen', value: -0.7 },
    { param: 'ParamMouthOpenY', value: 0.15 },
    { param: 'ParamBrowLY', value: -0.3 },
    { param: 'ParamBrowRY', value: -0.3 },
    { param: 'ParamAngleZ', value: 10 },
  ],
  anxious: [
    { param: 'ParamBrowLY', value: -0.25 },
    { param: 'ParamBrowRY', value: -0.25 },
    { param: 'ParamBrowLAngle', value: -0.4 },
    { param: 'ParamBrowRAngle', value: 0.4 },
    { param: 'ParamMouthForm', value: -0.35 },
    { param: 'ParamShoulder', value: 0.6 },
    { param: 'ParamEyeLOpen', value: 0.1 },
    { param: 'ParamEyeROpen', value: 0.1 },
  ],
  missing: [
    { param: 'ParamMouthForm', value: -0.3 },
    { param: 'ParamBrowLY', value: -0.3 },
    { param: 'ParamBrowRY', value: -0.3 },
    { param: 'ParamBrowLAngle', value: -0.35 },
    { param: 'ParamBrowRAngle', value: 0.35 },
    { param: 'ParamEyeBallY', value: 0.2 },
    { param: 'ParamAngleZ', value: -5 },
  ],
}

/** 全部预设（只读副本） */
export const PARAM_EMOTION_PRESETS: Readonly<Record<ParamEmotionKey, ParamEmotionDelta[]>> = PRESETS

/**
 * 情绪名 → 预设。
 * - 未知 / 空情绪 → null（调用方按「清空」处理）
 * - neutral / calm → key 有效但 deltas 为空（用于淡出）
 */
export function resolveParamEmotion(
  emotion: string | null | undefined,
): { key: ParamEmotionKey; deltas: ParamEmotionDelta[] } | null {
  const raw = String(emotion ?? '').trim().toLowerCase()
  if (!raw) return null
  const key = PARAM_EMOTION_ALIASES[raw]
  if (!key) return null
  return { key, deltas: PRESETS[key].map((d) => ({ ...d })) }
}

/**
 * 情绪强度 → 缩放系数。
 * 与 VRM 舞台一致：strength = 0.3 + 0.7 × intensity（轻情绪也看得出、强情绪接近满权重）；
 * intensity ≤ 0.1 视为「不触发」（避免微调闪烁）。
 */
export function emotionStrength(intensity: number | null | undefined): number {
  const i = typeof intensity === 'number' && Number.isFinite(intensity) ? intensity : 0.5
  if (i <= 0.1) return 0
  const clamped = i > 1 ? 1 : i
  return 0.3 + 0.7 * clamped
}

/** 按强度缩放增量（strength=0 → 空数组） */
export function scaleParamEmotion(
  deltas: ReadonlyArray<ParamEmotionDelta>,
  strength: number,
): ParamEmotionDelta[] {
  if (!Number.isFinite(strength) || strength <= 0) return []
  return deltas.map((d) => ({ param: d.param, value: d.value * strength }))
}
