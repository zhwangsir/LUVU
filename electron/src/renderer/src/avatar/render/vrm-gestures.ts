/**
 * v0.24: VRM 程序化动作库（纯函数，可单测）。
 *
 * 不依赖外部 .vrma 动画文件：用归一化人形骨骼（VRMHumanoid normalized bones）的
 * 小幅欧拉增量做「点头 / 摇头 / 开心弹跳 / 害羞歪头 / 惊讶跳 / 眨眼歪头 / 挥手 / 困倦摇摆」等，
 * 保证任何 VRM 0.x / 1.0 模型都能播放；模型缺少某根骨骼时渲染层自动跳过该骨骼，不会崩。
 */

export type VrmBoneName =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'upperChest'
  | 'neck'
  | 'head'
  | 'leftShoulder'
  | 'rightShoulder'
  | 'leftUpperArm'
  | 'rightUpperArm'
  | 'leftLowerArm'
  | 'rightLowerArm'

export interface BoneEulerDelta {
  x?: number
  y?: number
  z?: number
}

export interface GestureFrame {
  /** 叠加到归一化骨骼局部旋转上的欧拉增量（弧度） */
  bones: Partial<Record<VrmBoneName, BoneEulerDelta>>
  /** 整体上下位移（世界单位；归一化身高为 1.0），正 = 向上 */
  rootY?: number
  /** 整体绕 Y 轴轻微旋转（弧度） */
  rootRotY?: number
  /** 表情覆盖：眨眼类为直接覆盖（wink），情绪类取 max */
  expressions?: Partial<Record<'blinkLeft' | 'blinkRight', number>>
}

export type VrmGestureName =
  | 'happy_bounce'
  | 'angry_stomp'
  | 'nod'
  | 'shake'
  | 'shy_tilt'
  | 'surprise_jump'
  | 'wink_tilt'
  | 'sleepy_sway'
  | 'wave'
  | 'hover_react'

export interface VrmGestureDef {
  name: VrmGestureName
  durationMs: number
  /** t ∈ [0,1]；返回该时刻叠加姿态 */
  sample(t: number): GestureFrame
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** 淡入淡出包络：两端为 0，中段为 1 */
function envelope(t: number): number {
  return Math.sin(Math.PI * clamp01(t))
}

function make(
  name: VrmGestureName,
  durationMs: number,
  sample: (t: number) => GestureFrame,
): VrmGestureDef {
  return {
    name,
    durationMs,
    sample(t: number): GestureFrame {
      return sample(clamp01(t))
    },
  }
}

export const GESTURES: Record<VrmGestureName, VrmGestureDef> = {
  /** 开心：轻微弹跳 + 小幅度摆身 + 手臂抬一点 */
  happy_bounce: make('happy_bounce', 900, (t) => {
    const env = envelope(t)
    const beat = Math.sin(t * Math.PI * 2)
    return {
      rootY: Math.abs(Math.sin(t * Math.PI * 2)) * 0.035,
      bones: {
        spine: { z: 0.05 * beat * env, x: 0.02 * env },
        head: { z: 0.07 * beat * env },
        leftUpperArm: { z: 0.35 * env },
        rightUpperArm: { z: -0.35 * env },
      },
    }
  }),

  /** 生气：小幅跺脚/气鼓鼓左右晃 + 身体前倾 */
  angry_stomp: make('angry_stomp', 720, (t) => {
    const env = envelope(t)
    const beat = Math.sin(t * Math.PI * 4)
    return {
      rootY: Math.abs(Math.sin(t * Math.PI * 4)) * 0.012 * env,
      rootRotY: beat * 0.035 * env,
      bones: {
        spine: { x: 0.05 * env, z: 0.04 * beat * env },
        head: { x: 0.12 * env, z: 0.05 * beat * env },
        leftUpperArm: { z: 0.22 * env },
        rightUpperArm: { z: -0.22 * env },
      },
    }
  }),

  /** 点头：头 + 颈一个完整低-抬周期 */
  nod: make('nod', 800, (t) => {
    const v = Math.sin(t * Math.PI * 2)
    return {
      bones: {
        head: { x: 0.16 * v },
        neck: { x: 0.05 * v },
      },
    }
  }),

  /** 摇头：头 + 颈左右两个周期 */
  shake: make('shake', 1000, (t) => {
    const v = Math.sin(t * Math.PI * 4) * envelope(t)
    return {
      bones: {
        head: { y: 0.3 * v },
        neck: { y: 0.1 * v },
      },
    }
  }),

  /** 害羞：歪头 + 微低头 + 缩肩 */
  shy_tilt: make('shy_tilt', 1300, (t) => {
    const env = envelope(t)
    return {
      bones: {
        head: { x: 0.12 * env, z: 0.2 * env },
        neck: { z: 0.06 * env },
        spine: { z: -0.04 * env },
        leftShoulder: { z: -0.05 * env },
        rightShoulder: { z: 0.05 * env },
      },
    }
  }),

  /** 惊讶：轻跳 + 抬头 + 手臂微微张开 */
  surprise_jump: make('surprise_jump', 650, (t) => {
    const env = envelope(t)
    return {
      rootY: Math.sin(Math.PI * t) * 0.08,
      bones: {
        head: { x: -0.12 * env },
        spine: { x: -0.04 * env },
        leftUpperArm: { z: 0.3 * env },
        rightUpperArm: { z: -0.3 * env },
      },
    }
  }),

  /** 调皮：单眼 wink + 歪头 */
  wink_tilt: make('wink_tilt', 1100, (t) => {
    const env = envelope(t)
    const wink = t > 0.15 && t < 0.55 ? 1 : 0
    return {
      bones: {
        head: { z: 0.16 * env },
      },
      expressions: {
        blinkRight: wink * env,
        blinkLeft: 0,
      },
    }
  }),

  /** 困倦：慢速点头摇晃 */
  sleepy_sway: make('sleepy_sway', 1800, (t) => {
    const env = envelope(t)
    const sway = Math.sin(t * Math.PI * 2)
    return {
      bones: {
        head: { x: 0.16 * env, z: 0.1 * sway * env },
        spine: { z: 0.04 * sway * env },
      },
    }
  }),

  /** 挥手：右手抬起并左右摆动 + 头微歪 */
  wave: make('wave', 1500, (t) => {
    const env = envelope(t)
    const swing = Math.sin(t * Math.PI * 6)
    return {
      bones: {
        rightUpperArm: { z: -1.45 * env + 0.15 * swing * env },
        rightLowerArm: { z: -0.3 * env + 0.22 * swing * env },
        head: { z: 0.07 * env },
        spine: { z: 0.03 * env },
      },
    }
  }),

  /** 鼠标 hover 立绘时的小反应：轻抬头歪头 */
  hover_react: make('hover_react', 650, (t) => {
    const env = envelope(t)
    return {
      rootY: 0.012 * env,
      bones: {
        head: { x: -0.04 * env, z: 0.1 * env },
      },
    }
  }),
}

/** 按名字取动作定义；未知名字返回 null（调用方返回 false，不抛错） */
export function getGesture(name: string): VrmGestureDef | null {
  if (!name) return null
  return (GESTURES as Record<string, VrmGestureDef | undefined>)[name] ?? null
}

/** 情绪 → 程序化小动作（neutral/calm/sad 等不触发，留给表情通道） */
export function mapEmotionToGesture(emotion: string | undefined | null): VrmGestureName | null {
  switch ((emotion ?? '').toLowerCase()) {
    case 'happy':
      return 'happy_bounce'
    case 'angry':
      return 'angry_stomp'
    case 'surprise':
    case 'surprised':
      return 'surprise_jump'
    case 'shy':
    case 'anxious':
      return 'shy_tilt'
    case 'tease':
      return 'wink_tilt'
    case 'sleepy':
      return 'sleepy_sway'
    default:
      return null
  }
}

/** Live2D 风格 motion group 名 → VRM 程序化动作（plan-executor play_group / playMotionGroup 用） */
export function mapGroupToGesture(group: string | undefined | null): VrmGestureName | null {
  const g = (group ?? '').toLowerCase()
  if (!g) return null
  if (/shake|flick3/.test(g)) return 'shake'
  if (/flickdown|flickleft/.test(g)) return 'shy_tilt'
  // plan-executor 的 EMOTION_GROUP_MAP：surprise 首选 FlickUp → 惊讶跳；happy/tease 首选 Tap → 开心弹跳
  if (/flickup/.test(g)) return 'surprise_jump'
  if (/tapbody|tap|flickright|flick$|happy|joy/.test(g)) return 'happy_bounce'
  if (/wave|greet/.test(g)) return 'wave'
  if (/nod/.test(g)) return 'nod'
  return null
}

/** 动作工坊模板 id → VRM 程序化动作 */
export function mapTemplateToGesture(templateId: string | undefined | null): VrmGestureName | null {
  switch ((templateId ?? '').trim()) {
    case 'greeting_wave':
      return 'wave'
    case 'nod_gentle':
      return 'nod'
    case 'shake_no':
      return 'shake'
    case 'happy_excited':
      return 'happy_bounce'
    case 'shy_avert':
      return 'shy_tilt'
    case 'surprise_quick':
      return 'surprise_jump'
    case 'tease_smile':
      return 'wink_tilt'
    case 'angry_puff':
      return 'angry_stomp'
    case 'sad_lower':
      return 'sleepy_sway'
    case 'look_around':
      return 'shy_tilt'
    default:
      return null
  }
}
