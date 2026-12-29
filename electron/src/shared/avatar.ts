/**
 * v0.24: 形象类型（2D Live2D / 3D VRM）—— 灵魂档案 `avatar.type` 的真源与规范化。
 *
 * 纯函数，无 Electron / DOM 依赖，主进程与渲染进程共用。
 * 兼容旧灵魂：没有 `type` 字段（或写错）一律按 'live2d' 处理，现有 Live2D 行为不变。
 */

export type AvatarType = 'live2d' | 'vrm'

/** 把任意输入规范成合法形象类型；只有明确写 'vrm' 才走 3D，其余全部回退 live2d */
export function normalizeAvatarType(value: unknown): AvatarType {
  return value === 'vrm' ? 'vrm' : 'live2d'
}

/** 从灵魂 avatar 片段读取形象类型（缺省 = live2d） */
export function soulAvatarType(avatar: { type?: unknown } | null | undefined): AvatarType {
  return normalizeAvatarType(avatar?.type)
}

/** 规范化 VRM 模型路径：只接受字符串并去除首尾空白 */
export function normalizeVrmModelPath(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 是否为 3D 形象且已配置 VRM 模型路径 */
export function isVrmConfigured(avatar: { type?: unknown; vrm_model_path?: unknown } | null | undefined): boolean {
  return soulAvatarType(avatar) === 'vrm' && normalizeVrmModelPath(avatar?.vrm_model_path).length > 0
}
