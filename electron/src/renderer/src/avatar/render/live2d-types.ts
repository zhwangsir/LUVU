/**
 * pixi-live2d-display 没有在公开类型中暴露 internalModel 的字段。
 * 这里通过 intersection 补充我们实际访问到的字段，消除 as any 强转。
 */
import type { Live2DModel } from 'pixi-live2d-display/cubism4'

export interface Live2DCoreModel {
  getPartCount?: () => number
  getPartId?: (i: number) => string
  setPartOpacityByIndex?: (i: number, opacity: number) => void
  setPartOpacity?: (id: string, opacity: number) => void
  setParameterValueById?: (id: string, value: number, weight?: number) => void
  /** Add 叠加（v0.25 参数级情绪用；SDK 每帧 loadParameters() 还原基线，不跨帧累积） */
  addParameterValueById?: (id: string, value: number, weight?: number) => void
  getParameterValueById?: (id: string) => number
  getParameterCount?: () => number
  /** 原生 core model（Live2DCubismCore.Model）：parameters.ids 是真实参数名（string[]） */
  getModel?: () => { parameters?: { ids?: unknown[]; count?: number } } | null | undefined
  /** 框架内部缓存的参数 Id（CubismId[]）—— getModel 拿不到时兜底 */
  _parameterIds?: unknown[]
}

export interface Live2DEyeBlink {
  setBlinkingInterval?: (ms: number) => void
}

export interface Live2DExpressionRef {
  Name?: string
  name?: string
  File?: string
  file?: string
}

/** model3.json 的 Groups 条目（Target=Parameter 时 Ids 是参数 Id） */
export interface Live2DParamGroup {
  Target?: string
  Name?: string
  Ids?: string[]
}

export interface Live2DMotionState {
  currentGroup?: string
  currentIndex?: number
  currentPriority?: number
}

export interface Live2DInternalModel {
  coreModel?: Live2DCoreModel
  eyeBlink?: Live2DEyeBlink
  originalWidth?: number
  originalHeight?: number
  settings?: {
    motions?: Record<string, unknown[]>
    expressions?: Array<string | Live2DExpressionRef>
    json?: {
      FileReferences?: {
        Motions?: Record<string, unknown[]>
        Expressions?: Array<string | Live2DExpressionRef>
      }
      /** v0.25: 读 LipSync 组用（口型参数不再写死） */
      Groups?: Live2DParamGroup[]
    }
  }
  motionManager?: {
    state?: Live2DMotionState
    expressionManager?: {
      setExpression?: (idOrName: string) => unknown
      /** 清掉当前 exp3 表情（改用参数级情绪时调用，避免两套叠加） */
      resetExpression?: () => void
      /**
       * v0.26: 当前表情 / 默认表情对象。
       * resetExpression() 只把默认表情放进队列、不改 currentExpression；
       * 而 setExpression() 判定「请求的表情就是 currentExpression」时直接 return false，
       * 所以 reset 时要把 currentExpression 一起清掉，否则之后再切回同一个表情会 no-op。
       */
      currentExpression?: unknown
      defaultExpression?: unknown
    }
  }
  /**
   * pixi-live2d-display 的 InternalModel extends EventEmitter。
   * v0.25: 订阅 beforeModelUpdate —— motion / 表情 / 眨眼 / 物理 / 姿势 之后、顶点计算之前，
   * 是写口型与参数级情绪的正确时点（同帧生效 + SDK 随后 loadParameters() 不累积）。
   */
  on?: (event: string, handler: (...args: unknown[]) => void) => unknown
  off?: (event: string, handler: (...args: unknown[]) => void) => unknown
}

export interface Live2DModelInternal {
  internalModel?: Live2DInternalModel
  motion?: (group: string, index?: number, priority?: number) => void
  /** pixi-live2d-display 暴露的 expression setter — 接受 expression name/index */
  expression?: (idx: string | number) => boolean | Promise<boolean>
}

/** Live2DModel 附带 internalModel 字段的扩展类型。 */
export type ExtLive2DModel = Live2DModel & Live2DModelInternal
