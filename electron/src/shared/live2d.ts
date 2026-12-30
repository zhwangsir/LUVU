/**
 * v0.25: Live2D 2D 舞台的跨进程共享类型（调试 / 验收状态）。
 * 与 shared/vrm.ts 的 VrmDebugState / VrmDebugHandle 同构：渲染层只暴露只读快照 + 总线注入。
 */

/** 口型参数解析结果（与 renderer 的 LipSyncParamResolution 结构一致） */
export interface Live2dLipParams {
  mouthOpenId: string
  mouthOpenSource: 'lipsync-group' | 'param-scan' | 'fallback'
  mouthFormId: string
  mouthFormSource: 'lipsync-group' | 'param-scan' | 'fallback'
  vowelIds: { A: string; E: string; I: string; O: string; U: string }
}

export interface Live2dDebugState {
  hasModel: boolean
  /** 是否挂在 SDK 的 beforeModelUpdate 时点写参数（否则退回 ticker 写入口型） */
  hookInstalled: boolean
  /** 已处理帧数（证明每帧都在写） */
  frameCount: number
  lipsync: number
  vowels: { A: number; E: number; I: number; O: number; U: number }
  lipParams: Live2dLipParams
  /** 模型实际参数个数（0 = 拿不到参数表，走标准名盲写） */
  paramCount: number
  emotion: {
    raw: string | null
    key: string | null
    intensity: number
    strength: number
    /** 目标增量（真实参数 Id → 增量） */
    target: Record<string, number>
    /** 平滑后的当前增量（真实参数 Id → 增量） */
    current: Record<string, number>
  }
  /** 最近一帧写入后的参数读数（真实参数 Id → 值；只含模型确实存在的参数） */
  sample: Record<string, number>
  /** 模型自带表情文件（.exp3.json）列表 */
  expressions: string[]
  motionGroups: string[]
  idleGroup: string
  motion: { group: string | null; index: number | null; priority: number | null } | null
  canvas: { width: number; height: number }
  scaleHint: number
  offset: { x: number; y: number }
}

/** 渲染层挂在 window.__luvuLive2d 上的调试句柄（Live2DStage 挂载时安装，卸载时移除） */
export interface Live2dDebugHandle {
  getState(): Live2dDebugState | null
  emit(event: string, payload: unknown): void
  playMotionGroup(group: string): boolean
  setParamEmotion(emotion: string | null, intensity: number): void
  listExpressions(): string[]
  /**
   * v0.26: 监看并读回参数真实值（每帧 hook 时点 = 真正拿去渲染的值）。
   * 用来验收「表情文件 / 参数级情绪是否真的写进了模型」，不参与任何渲染逻辑。
   */
  readParams(ids: string[]): Record<string, number>
}
