/**
 * v0.24: VRM 3D 舞台的跨进程共享类型（IPC 返回 / 调试状态）。
 */

export interface VrmModelInfo {
  /** 模型文件名（位于 ~/.luvu/vrm-models/ 下时即相对路径） */
  file_name: string
  /** 绝对路径 */
  path: string
  /** 文件大小（KB，四舍五入） */
  size_kb: number
}

export type VrmResolveErrorCode =
  | 'empty'
  | 'invalid_path'
  | 'not_found'
  | 'bad_ext'
  | 'too_large'
  | 'unknown'

export type VrmResolveResult =
  | {
      ok: true
      /** luvu-asset:// URL，renderer 通过 GLTFLoader 加载 */
      file_url: string
      absolute_path: string
      file_name: string
      size_kb: number
    }
  | {
      ok: false
      code: VrmResolveErrorCode
      /** 面向用户的明确中文提示（缺模型不会白屏） */
      reason: string
    }

export type VrmPickResult =
  | {
      ok: true
      file_name: string
      path: string
      size_kb: number
      /** 选中的文件本来就在模型库目录里（未复制） */
      already_in_library: boolean
    }
  | { ok: false; canceled?: boolean; reason?: string }

export interface VrmImportResultItem {
  source_path: string
  ok: boolean
  file_name?: string
  reason?: string
}

/** VRM 调试状态（只读快照）—— 供 DevTools / e2e 核对口型·表情·视线是否真的接到 VRM 通道 */
export interface VrmDebugState {
  loaded: boolean
  /** VRM 规范版本：'0.x'（blendShapeMaster 时代）或 '1.0'（expressionManager 时代） */
  version: '0.x' | '1.0' | 'unknown'
  /** 实际使用的表情通道 */
  expressionChannel: 'expressionManager' | 'blendShapeMaster' | 'none'
  /** 当前平滑后的表情权重（来自通道读回；缺失通道时为最近一次写入值） */
  expressions: Record<string, number>
  /** VRMExpressionManager.getValue 原始读回（仅 expressionManager 通道有） */
  managerExpressions: Record<string, number | null>
  emotion: string
  intensity: number
  lipsync: number
  vowels: { A: number; E: number; I: number; O: number; U: number }
  gaze: {
    targetX: number
    targetY: number
    x: number
    y: number
    yaw: number | null
    pitch: number | null
  }
  gesture: string | null
  animations: string[]
  activeAnimation: string | null
  scaleHint: number
  offset: { x: number; y: number }
  canvas: { width: number; height: number }
  /** 程序化待机（呼吸/眨眼/手势）是否在跑 */
  proceduralPose: boolean
  /** 骨骼可用情况（缺骨骼的极简 VRM 也能退回仅表情+整体呼吸，不崩） */
  hasHeadBone: boolean
  /** v0.25: SpringBone 关节数（vrm.springBoneManager.springBones.size；null = 模型没有 spring bone） */
  springBone: { count: number } | null
}

/** 渲染层挂在 window.__luvuVrm 上的调试句柄（VRMStage 挂载时安装，卸载时移除） */
export interface VrmDebugHandle {
  getState(): VrmDebugState | null
  emit(event: string, payload: unknown): void
  playGesture(name: string): boolean
  playAnimation(name?: string): boolean
}
