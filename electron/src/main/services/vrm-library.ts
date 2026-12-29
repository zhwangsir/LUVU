/**
 * v0.24: VRM 3D 模型库（~/.luvu/vrm-models/）—— 列目录 / 解析路径 / 导入文件。
 *
 * 设计：
 * - 用户模型统一复制进 ~/.luvu/vrm-models/（在 ~/.luvu 白名单根内，luvu-asset:// 可直接读）
 * - 灵魂档案里也允许写绝对路径：只对显式解析成功的 .vrm 所在目录 allowAssetRoot，保留白名单校验
 * - 缺文件 / 非 .vrm / 过大 → 返回明确中文 reason + 机器可读 code（渲染层据此显示提示卡片而不是白屏）
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type {
  VrmImportResultItem,
  VrmModelInfo,
  VrmPickResult,
  VrmResolveErrorCode,
  VrmResolveResult,
} from '@shared/vrm'
import { getPaths } from './paths'
import { allowAssetRoot, toAssetUrl } from './asset-protocol'

/** 单个 VRM 文件大小上限（500MB —— 覆盖常见高精度角色模型，同时防止误选超大文件卡死渲染） */
export const VRM_MAX_BYTES = 500 * 1024 * 1024
const VRM_EXT = '.vrm'

/** ~/.luvu/vrm-models/（不存在则创建） */
export function vrmModelsDir(): string {
  const dir = join(getPaths().userDataDir, 'vrm-models')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** 纯函数：列出目录下所有 .vrm 文件（按文件名排序） */
export function listVrmModelsInDir(dir: string): VrmModelInfo[] {
  if (!existsSync(dir)) return []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const out: VrmModelInfo[] = []
  for (const name of names) {
    if (!name.toLowerCase().endsWith(VRM_EXT)) continue
    const p = join(dir, name)
    try {
      const st = statSync(p)
      if (!st.isFile()) continue
      out.push({ file_name: name, path: p, size_kb: Math.round(st.size / 1024) })
    } catch {
      /* 坏文件/权限不足 → 跳过 */
    }
  }
  out.sort((a, b) => a.file_name.localeCompare(b.file_name))
  return out
}

export type ResolvedVrmPath =
  | { ok: true; absolute_path: string; file_name: string; size_kb: number }
  | { ok: false; code: Exclude<VrmResolveErrorCode, 'unknown'>; reason: string }

/**
 * 纯函数：解析灵魂档案里的 vrm_model_path。
 * - 绝对路径 → 原样使用（不限制目录，但后面只放行该文件所在目录）
 * - 相对路径 → 相对 libraryDir，且禁止跳出 libraryDir（防路径穿越）
 */
export function resolveVrmPathInDir(modelPath: string, libraryDir: string): ResolvedVrmPath {
  const raw = (modelPath ?? '').trim()
  if (!raw) return { ok: false, code: 'empty', reason: '尚未配置 VRM 模型路径' }
  let abs: string
  if (isAbsolute(raw)) {
    abs = resolve(raw)
  } else {
    const root = resolve(libraryDir)
    abs = resolve(root, raw)
    if (abs !== root && !abs.startsWith(root + sep)) {
      return {
        ok: false,
        code: 'invalid_path',
        reason: `VRM 模型路径非法（不允许跳出模型库目录）：${raw}`,
      }
    }
  }
  if (!existsSync(abs)) {
    return { ok: false, code: 'not_found', reason: `VRM 模型文件不存在：${raw}` }
  }
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(abs)
  } catch {
    return { ok: false, code: 'not_found', reason: `VRM 模型文件不存在：${raw}` }
  }
  if (!st.isFile()) {
    return { ok: false, code: 'not_found', reason: `VRM 模型路径不是文件：${raw}` }
  }
  if (!abs.toLowerCase().endsWith(VRM_EXT)) {
    return { ok: false, code: 'bad_ext', reason: `不是 .vrm 文件：${raw}` }
  }
  if (st.size > VRM_MAX_BYTES) {
    return {
      ok: false,
      code: 'too_large',
      reason: `VRM 模型超过 ${Math.round(VRM_MAX_BYTES / 1024 / 1024)}MB 上限`,
    }
  }
  return { ok: true, absolute_path: abs, file_name: basename(abs), size_kb: Math.round(st.size / 1024) }
}

/** 解析当前用户 VRM 模型（默认模型库目录）→ luvu-asset URL + 放行目录 */
export function resolveVrmModel(modelPath: string): VrmResolveResult {
  const r = resolveVrmPathInDir(modelPath, vrmModelsDir())
  if (!r.ok) return { ok: false, code: r.code, reason: r.reason }
  // 用户在灵魂档案里写了模型库之外的绝对路径 → 仅放行该模型所在目录
  allowAssetRoot(dirname(r.absolute_path))
  return {
    ok: true,
    file_url: toAssetUrl(r.absolute_path),
    absolute_path: r.absolute_path,
    file_name: r.file_name,
    size_kb: r.size_kb,
  }
}

export function listVrmModels(): VrmModelInfo[] {
  return listVrmModelsInDir(vrmModelsDir())
}

function uniqueDestPath(libraryDir: string, fileName: string): string {
  const first = join(libraryDir, fileName)
  if (!existsSync(first)) return first
  const hasExt = fileName.toLowerCase().endsWith(VRM_EXT)
  const stem = hasExt ? fileName.slice(0, fileName.length - VRM_EXT.length) : fileName
  const ext = hasExt ? fileName.slice(fileName.length - VRM_EXT.length) : ''
  for (let i = 2; i < 1000; i++) {
    const cand = join(libraryDir, `${stem}-${i}${ext}`)
    if (!existsSync(cand)) return cand
  }
  return join(libraryDir, `${stem}-${Date.now()}${ext}`)
}

/**
 * 导入一个 .vrm 文件到模型库（已在库内则不复制）。
 * 校验：扩展名 .vrm / 存在 / 是文件 / 大小在 (12B, 500MB]。
 */
export function importVrmFile(sourcePath: string, libraryDir: string = vrmModelsDir()): VrmPickResult {
  const raw = (sourcePath ?? '').trim()
  if (!raw) return { ok: false, reason: '未选择文件' }
  const src = resolve(raw)
  if (!src.toLowerCase().endsWith(VRM_EXT)) {
    return { ok: false, reason: `不是 .vrm 文件：${basename(src)}` }
  }
  if (!existsSync(src)) return { ok: false, reason: `文件不存在：${src}` }
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(src)
  } catch (e) {
    return { ok: false, reason: `无法读取文件：${String(e).slice(0, 120)}` }
  }
  if (!st.isFile()) return { ok: false, reason: '选择的不是文件' }
  if (st.size > VRM_MAX_BYTES) {
    return { ok: false, reason: `VRM 模型超过 ${Math.round(VRM_MAX_BYTES / 1024 / 1024)}MB 上限` }
  }
  if (st.size < 12) return { ok: false, reason: '文件为空或不是有效的 VRM 模型' }
  if (!existsSync(libraryDir)) mkdirSync(libraryDir, { recursive: true })
  // 已经在模型库目录内 → 不复制
  if (resolve(dirname(src)) === resolve(libraryDir)) {
    return {
      ok: true,
      file_name: basename(src),
      path: src,
      size_kb: Math.round(st.size / 1024),
      already_in_library: true,
    }
  }
  const dest = uniqueDestPath(libraryDir, basename(src))
  try {
    copyFileSync(src, dest)
  } catch (e) {
    return { ok: false, reason: `复制模型失败：${String(e).slice(0, 120)}` }
  }
  let sizeKb = Math.round(st.size / 1024)
  try {
    sizeKb = Math.round(statSync(dest).size / 1024)
  } catch {
    /* 用源文件大小 */
  }
  return { ok: true, file_name: basename(dest), path: dest, size_kb: sizeKb, already_in_library: false }
}

export function importVrmPaths(paths: string[]): VrmImportResultItem[] {
  const dir = vrmModelsDir()
  const out: VrmImportResultItem[] = []
  for (const p of paths.slice(0, 32)) {
    const r = importVrmFile(p, dir)
    if (r.ok) out.push({ source_path: p, ok: true, file_name: r.file_name })
    else out.push({ source_path: p, ok: false, reason: r.reason ?? '导入失败' })
  }
  return out
}
