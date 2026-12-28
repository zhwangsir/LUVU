/**
 * v0.24: VRM 3D 形象 — 模型库 / 解析 / 文件选择 IPC channels。
 */
import { defineChannel } from '../ipc-channel'
import type {
  VrmImportResultItem,
  VrmModelInfo,
  VrmPickResult,
  VrmResolveResult,
} from '../vrm'

export const vrmList = defineChannel<void, VrmModelInfo[]>('vrm:list')
export const vrmResolve = defineChannel<string, VrmResolveResult>('vrm:resolve')
export const vrmPick = defineChannel<void, VrmPickResult>('vrm:pick')
export const vrmImportPaths = defineChannel<string[], VrmImportResultItem[]>('vrm:import-paths')
export const vrmRevealDir = defineChannel<void, string>('vrm:reveal-dir')
