/**
 * v0.26: motion group 语义解析（纯函数，主进程 planner + 渲染层 plan-executor / hover 共用）。
 *
 * 背景：LUVU 过去把 Hiyori 系组名（Tap / Flick* / Shake）硬编码在三处
 *   - plan-executor 的 EMOTION_GROUP_MAP（情绪 → 动作组）
 *   - planner 的 motionGroupForEmotion + prompt 里的组名示例
 *   - Live2DInstance 的 HOVER_REACT_PREFERRED（hover 微反应）
 * 模型没有同名组时 playMotionGroup 直接返回 false → 情绪动作 / LLM play_group 静默 no-op。
 * 大肥鱼（dafeiyu）只有 `Shake` 命中，其余全废；hover 还会从全部组里随机抽到长动作。
 *
 * 这里统一成「按模型实际拥有的组解析」：
 *   1. 先按旧硬编码顺序试（保证 Hiyori 等现有模型行为逐字不变）；
 *   2. 再试扩展候选（语义表情 / 通用动作名，覆盖大肥鱼这类命名不同的模型）；
 *   3. 仍没有 → 只对「以前就有候选的情绪」做通用兜底（任意非待机动作组）；
 *      neutral / sleepy / calm 这类以前就不出动作的情绪保持不出动作（不改变现有模型）。
 *
 * 纯函数、无 IO、可单测。主进程用 model3.json 读出的组名列表，渲染层用 renderer.listMotionGroups()。
 */

/** 归一化组名：小写 + 去掉非字母数字（Tap@Body → tapbody，Mood_joy → moodjoy） */
export function normalizeGroupName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

/**
 * 旧硬编码表（顺序即优先级；与 v0.25 plan-executor EMOTION_GROUP_MAP 逐字一致）。
 * 现有模型（Hiyori 等）在这张表上全部命中 → 解析结果与改动前一致。
 */
export const LEGACY_EMOTION_GROUPS: Readonly<Record<string, readonly string[]>> = {
  happy: ['Tap', 'FlickUp', 'Flick'],
  tease: ['Tap', 'FlickRight', 'Flick'],
  surprise: ['FlickUp', 'Shake', 'Flick3'],
  shy: ['FlickDown', 'FlickLeft', 'Flick'],
  sad: ['FlickDown'],
  angry: ['Shake', 'Flick3'],
  sleepy: [],
  neutral: [],
}

/**
 * 扩展候选（v0.26）。顺序即优先级；命名取自大肥鱼自带组与其语义表情组。
 * 只在旧表全不命中时才试 → 现有模型不会走到这里。
 */
export const EXTENDED_EMOTION_GROUPS: Readonly<Record<string, readonly string[]>> = {
  happy: ['Cheer', 'Mood_joy', 'Sway', 'Wave', 'Nod'],
  tease: ['Mood_smug', 'Wave', 'Sway', 'HeadTilt', 'TailSwing'],
  surprise: ['Nod', 'HeadTilt', 'Wave', 'Cheer'],
  shy: ['Shy', 'Mood_shy', 'HeadTilt', 'Sway'],
  sad: ['Mood_sad', 'Mood_crying', 'HeadTilt', 'Sway'],
  angry: ['Mood_anger', 'Mood_disgust', 'HeadTilt'],
  // sleepy / anxious / calm / missing 旧表为空 → 只认显式候选，不做通用兜底（不改变现有模型）
  sleepy: ['Sway', 'TailSwing', 'HeadTilt'],
  anxious: ['Mood_anxious', 'HeadTilt', 'Sway'],
  calm: ['Sway', 'TailSwing', 'HeadTilt'],
  missing: ['Mood_sad', 'Mood_crying', 'HeadTilt'],
}

/** 情绪名近义归一（与 expression-matcher / param-emotion 的理解保持一致） */
const EMOTION_KEY_ALIASES: Readonly<Record<string, string>> = {
  joy: 'happy',
  glad: 'happy',
  smile: 'happy',
  anger: 'angry',
  mad: 'angry',
  rage: 'angry',
  smug: 'tease',
  wink: 'tease',
  mischief: 'tease',
  cry: 'sad',
  crying: 'sad',
  sorrow: 'sad',
  surprised: 'surprise',
  shock: 'surprise',
  wow: 'surprise',
  blush: 'shy',
  embarrassed: 'shy',
  sleep: 'sleepy',
  yawn: 'sleepy',
  nervous: 'anxious',
  worry: 'anxious',
  lonely: 'missing',
  longing: 'missing',
}

/** 情绪名 → 规范 key（未知情绪原样返回，调用方按「没有候选」处理） */
export function normalizeEmotionKey(emotion: string | null | undefined): string {
  const raw = String(emotion ?? '').trim().toLowerCase()
  return EMOTION_KEY_ALIASES[raw] ?? raw
}

/** 解析命中方式 */
export type MotionGroupVia =
  /** 组名原样命中 */
  | 'exact'
  /** 大小写 / 分隔符归一后命中 */
  | 'normalized'
  /** 语义别名候选命中（扩展候选或请求名别名表） */
  | 'alias'
  /** 请求名本身是情绪名 → 按情绪解析 */
  | 'emotion'
  /** 通用兜底（任意非待机组） */
  | 'generic'
  /** 模型没有任何可用组 */
  | 'none'

export interface MotionGroupResolution {
  /** 解析出的组名（模型真实拥有的名字）；null = 模型没有任何可用组 */
  group: string | null
  via: MotionGroupVia
}

const NONE: MotionGroupResolution = { group: null, via: 'none' }

/** 不适合当「情绪反应」的动作组（归一化后）：待机循环 / 眨眼 */
const NON_REACTIVE = new Set(['idle', 'blink'])

function isNonReactive(group: string): boolean {
  return NON_REACTIVE.has(normalizeGroupName(group))
}

/** 在模型组列表里找 wanted：原样 → 忽略大小写 → 归一化 */
function findGroup(
  available: readonly string[],
  wanted: string,
): { group: string; via: 'exact' | 'normalized' } | null {
  const exact = available.find((g) => g === wanted)
  if (exact !== undefined) return { group: exact, via: 'exact' }
  const lower = wanted.toLowerCase()
  const ci = available.find((g) => g.toLowerCase() === lower)
  if (ci !== undefined) return { group: ci, via: 'normalized' }
  const norm = normalizeGroupName(wanted)
  if (!norm) return null
  const n = available.find((g) => normalizeGroupName(g) === norm)
  return n !== undefined ? { group: n, via: 'normalized' } : null
}

/** 通用兜底优先试的「轻量反应」组名（跨模型常见命名） */
const GENERIC_REACTIVE_CANDIDATES: readonly string[] = [
  'Tap',
  'Flick',
  'FlickUp',
  'FlickDown',
  'FlickLeft',
  'FlickRight',
  'Flick3',
  'TapBody',
  'Wave',
  'Nod',
  'Shake',
  'Cheer',
  'Sway',
  'HeadTilt',
  'TailSwing',
  'Shy',
]

/** 通用兜底：优先常见轻量反应组，否则第一个非待机组（按模型自身顺序，deterministic） */
function pickGenericReactiveGroup(available: readonly string[]): string | null {
  for (const candidate of GENERIC_REACTIVE_CANDIDATES) {
    const hit = findGroup(available, candidate)
    if (hit) return hit.group
  }
  return available.find((g) => !isNonReactive(g)) ?? null
}

/**
 * 情绪 → 动作组（按模型实际拥有的组解析）。
 *
 * @param emotion   情绪名（happy / shy / …；近义名会先归一）
 * @param available 模型实际拥有的 motion group 名列表（renderer.listMotionGroups() 或 model3.json）
 */
export function resolveEmotionGroup(
  emotion: string | null | undefined,
  available: readonly string[],
): MotionGroupResolution {
  if (available.length === 0) return NONE
  const key = normalizeEmotionKey(emotion)
  const legacy = LEGACY_EMOTION_GROUPS[key] ?? []
  for (const candidate of legacy) {
    const hit = findGroup(available, candidate)
    if (hit) return { group: hit.group, via: hit.via }
  }
  const extended = EXTENDED_EMOTION_GROUPS[key] ?? []
  for (const candidate of extended) {
    const hit = findGroup(available, candidate)
    if (hit) return { group: hit.group, via: 'alias' }
  }
  // 只有「以前就有候选」的情绪才通用兜底 —— neutral / sleepy / calm 等保持不出动作
  if (legacy.length > 0) {
    const generic = pickGenericReactiveGroup(available)
    if (generic) return { group: generic, via: 'generic' }
  }
  return NONE
}

/**
 * LLM / rules 请求的组名别名（归一化 key → 语义相近的候选，按优先级）。
 * 覆盖 Hiyori 系组名（Tap / Flick* / Shake / Idle）与 TapBody 这类变体。
 */
const REQUEST_ALIASES: Readonly<Record<string, readonly string[]>> = {
  tap: ['Tap', 'Cheer', 'Mood_joy', 'Wave', 'Sway', 'Nod'],
  tapbody: ['Tap@Body', 'Tap', 'Cheer', 'Wave', 'Sway'],
  flick: ['Flick', 'Sway', 'TailSwing', 'Wave', 'HeadTilt'],
  flickup: ['FlickUp', 'Nod', 'Cheer', 'Mood_joy', 'Wave'],
  flickdown: ['FlickDown', 'Shy', 'Mood_shy', 'Mood_sad', 'HeadTilt'],
  flickleft: ['FlickLeft', 'HeadTilt', 'Sway', 'TailSwing', 'Shy'],
  flickright: ['FlickRight', 'HeadTilt', 'Sway', 'TailSwing', 'Shy'],
  flick3: ['Flick3', 'Shake', 'Cheer', 'Mood_anger'],
  shake: ['Shake', 'Mood_anger', 'HeadTilt'],
  idle: ['Idle'],
}

/**
 * play_group 请求 → 模型实际拥有的组。
 *
 * 模型没有请求的组时不再静默 no-op：
 *   1. 原样 / 忽略大小写 / 归一化命中；
 *   2. 已知组名别名（Hiyori 系 → 语义相近的组）；
 *   3. 请求名其实是情绪名（LLM 把 group 写成 "happy"）→ 按情绪解析；
 *   4. 模糊包含（长度 ≥ 3，避免短串乱命中）；
 *   5. 通用兜底（任意非待机组）。
 */
export function resolveRequestedGroup(
  requested: string | null | undefined,
  available: readonly string[],
): MotionGroupResolution {
  if (available.length === 0) return NONE
  const raw = String(requested ?? '').trim()
  if (!raw) return NONE

  const direct = findGroup(available, raw)
  if (direct) return { group: direct.group, via: direct.via }

  const norm = normalizeGroupName(raw)
  const alias = REQUEST_ALIASES[norm]
  if (alias) {
    for (const candidate of alias) {
      const hit = findGroup(available, candidate)
      if (hit) return { group: hit.group, via: 'alias' }
    }
  }

  const emotionKey = normalizeEmotionKey(raw)
  if (
    LEGACY_EMOTION_GROUPS[emotionKey] !== undefined ||
    EXTENDED_EMOTION_GROUPS[emotionKey] !== undefined
  ) {
    const byEmotion = resolveEmotionGroup(emotionKey, available)
    if (byEmotion.group) return { group: byEmotion.group, via: 'emotion' }
  }

  if (norm.length >= 3) {
    const fuzzy = available.find((g) => {
      const gn = normalizeGroupName(g)
      if (gn.length < 3) return false
      return gn.includes(norm) || norm.includes(gn)
    })
    if (fuzzy !== undefined) return { group: fuzzy, via: 'alias' }
  }

  const generic = pickGenericReactiveGroup(available)
  return generic ? { group: generic, via: 'generic' } : NONE
}

/** hover 微反应：旧表没命中时的「轻量反应」候选（不抽 Mood_* 长动作） */
export const HOVER_REACT_FALLBACK_CANDIDATES: readonly string[] = [
  'Wave',
  'Nod',
  'HeadTilt',
  'Sway',
  'TailSwing',
  'Shy',
]

function isMoodGroup(group: string): boolean {
  return normalizeGroupName(group).startsWith('mood')
}

/**
 * hover 微反应选组。
 *
 * 1. preferred（调用方传入的旧硬编码列表）**原样**匹配模型组 —— 与改动前逐字一致；
 * 2. 旧表全不命中 → 轻量反应候选；
 * 3. 仍没有 → 任意非待机、非 Mood_* 组（避免抽到长情绪动作）；
 * 4. 仍没有 → 任意非待机组 → 全部组。
 *
 * @param rand 随机源（单测可注入）
 */
export function pickHoverReactGroup(
  available: readonly string[],
  preferred: readonly string[],
  rand: () => number = Math.random,
): string | null {
  if (available.length === 0) return null
  const pools: string[][] = [
    preferred.filter((g) => available.includes(g)),
    HOVER_REACT_FALLBACK_CANDIDATES.map((c) => findGroup(available, c)?.group).filter(
      (g): g is string => g !== undefined,
    ),
    available.filter((g) => !isNonReactive(g) && !isMoodGroup(g)),
    available.filter((g) => !isNonReactive(g)),
    [...available],
  ]
  for (const pool of pools) {
    if (pool.length === 0) continue
    const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rand() * pool.length)))
    const picked = pool[idx]
    if (picked !== undefined) return picked
  }
  return null
}

/** 组名 → prompt 用的中文语义提示（归一化 key 索引；未知组名不给提示） */
const GROUP_HINTS: Readonly<Record<string, string>> = {
  idle: '静态待机（不必显式调，已自动循环）',
  tap: '轻快/开心/俏皮 → happy / tease',
  tapbody: '身体被点 → 轻快反应',
  flick: '一般晃动 → surprise / neutral',
  flickup: '抬头/惊喜 → surprise / happy',
  flickdown: '低头/委屈 → sad / shy',
  flickleft: '歪头/犹豫 → shy / tease',
  flickright: '歪头/犹豫 → shy / tease',
  flick3: '大幅度三连晃 → 高强度情绪（intensity > 0.7）',
  shake: '摇头/否认/激动 → angry / surprise',
  blink: '眨眼（不要单独调）',
  cheer: '欢呼/开心 → happy',
  sway: '轻摇身体 → calm / happy',
  wave: '挥手 → happy / tease',
  nod: '点头 → 认同 / surprise',
  headtilt: '歪头 → shy / tease',
  tailswing: '摆尾 → happy / tease',
  shy: '害羞 → shy',
  moodjoy: '开心 → happy',
  moodanger: '生气 → angry',
  moodsad: '难过 → sad',
  moodanxious: '焦虑 → anxious',
  moodshy: '害羞 → shy',
  mooddisgust: '嫌弃 → angry',
  moodlove: '喜欢 → happy',
  moodcrying: '哭 → sad',
  moodsmug: '得意 → tease',
  moodsinging: '唱歌 → happy',
  moodeating: '吃东西 → happy',
  moodcrashed: '宕机/崩溃（慎用）',
  mooddrooling: '流口水（慎用）',
}

/** 组名语义提示（未知组名返回空串） */
export function motionGroupHint(group: string): string {
  return GROUP_HINTS[normalizeGroupName(group)] ?? ''
}

/**
 * 给 planner prompt 用的组名清单：`- "Name"  语义提示`。
 * available 为空（读不到模型）时返回空串，调用方回退到通用说明。
 */
export function describeMotionGroups(available: readonly string[]): string {
  if (available.length === 0) return ''
  return available
    .map((g) => {
      const hint = motionGroupHint(g)
      return hint ? `- "${g}"  ${hint}` : `- "${g}"`
    })
    .join('\n')
}
