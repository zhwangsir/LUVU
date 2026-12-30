/**
 * workflow 提交前的本地校验：节点类 / 权重文件是否真的存在于目标 ComfyUI 端点。
 *
 * 目的：把「模型名写错 / 节点没装 / 端点换了」从 ComfyUI 的 400、LB 的 503
 * 变成**可行动的明确报错**（缺什么、当前端点有哪些可选），
 * 并且绝不静默换成别的模型、更不会回退到云端付费 API。
 */
import { ComfyError, type ComfyClient } from './client'

/** 常见权重加载节点 → 承载文件名的输入名 */
const MODEL_INPUT: Readonly<Record<string, string>> = {
  UNETLoader: 'unet_name',
  CheckpointLoaderSimple: 'ckpt_name',
  CLIPLoader: 'clip_name',
  VAELoader: 'vae_name',
  LoraLoader: 'lora_name',
}

export interface ModelRef {
  nodeId: string
  classType: string
  input: string
  file: string
}

export interface PreflightProblem {
  kind: 'missing-node' | 'missing-model'
  nodeId: string
  classType: string
  /** missing-model 才有 */
  input?: string
  file?: string
  /** 该输入当前可选值（截断到前 12 个，避免报错信息过长） */
  available?: string[]
}

interface NodeLike {
  class_type?: unknown
  inputs?: Record<string, unknown>
}

/** Windows 风格子目录（MiniMaxH3\xxx.safetensors）与枚举比对时统一分隔符 */
function normPath(s: string): string {
  return s.replace(/\\/g, '/')
}

/** 抽取 workflow 里所有「权重文件名」引用 */
export function collectModelRefs(wf: Record<string, unknown>): ModelRef[] {
  const refs: ModelRef[] = []
  for (const [nodeId, raw] of Object.entries(wf)) {
    const node = raw as NodeLike
    const classType = typeof node?.class_type === 'string' ? node.class_type : undefined
    if (!classType) continue
    const input = MODEL_INPUT[classType]
    if (!input) continue
    const file = node.inputs?.[input]
    if (typeof file === 'string' && file.length > 0) {
      refs.push({ nodeId, classType, input, file })
    }
  }
  return refs
}

/** 读取某个加载节点输入的枚举（可选模型清单）；节点不存在时返回 undefined */
export async function listModelOptions(
  client: ComfyClient,
  classType: string,
  input: string,
): Promise<string[] | undefined> {
  const info = (await client.objectInfo(classType).catch(() => ({}))) as Record<
    string,
    { input?: { required?: Record<string, unknown> } }
  >
  const node = info[classType]
  if (!node) return undefined
  const spec = node.input?.required?.[input]
  const enumList = Array.isArray(spec) ? spec[0] : undefined
  return Array.isArray(enumList) ? enumList.filter((v): v is string => typeof v === 'string') : []
}

/**
 * 校验 workflow 用到的节点类与权重文件在端点上是否都存在。
 * 不抛错，返回问题清单（空数组 = 可以提交）。
 */
export async function findWorkflowProblems(
  client: ComfyClient,
  wf: Record<string, unknown>,
): Promise<PreflightProblem[]> {
  const classTypes = new Map<string, string>()
  for (const [nodeId, raw] of Object.entries(wf)) {
    const node = raw as NodeLike
    if (typeof node?.class_type === 'string' && !classTypes.has(node.class_type)) {
      classTypes.set(node.class_type, nodeId)
    }
  }

  const infos = new Map<string, Record<string, unknown>>()
  await Promise.all(
    [...classTypes.keys()].map(async (classType) => {
      const info = (await client.objectInfo(classType).catch(() => ({}))) as Record<string, unknown>
      infos.set(classType, info)
    }),
  )

  const problems: PreflightProblem[] = []
  for (const [classType, nodeId] of classTypes) {
    const info = infos.get(classType) ?? {}
    if (!info[classType]) {
      problems.push({ kind: 'missing-node', nodeId, classType })
    }
  }

  for (const ref of collectModelRefs(wf)) {
    const info = infos.get(ref.classType) ?? {}
    const node = info[ref.classType] as
      | { input?: { required?: Record<string, unknown> } }
      | undefined
    if (!node) continue // 已在 missing-node 里报过
    const spec = node.input?.required?.[ref.input]
    const enumList = Array.isArray(spec) ? spec[0] : undefined
    const options = Array.isArray(enumList)
      ? enumList.filter((v): v is string => typeof v === 'string')
      : []
    const found = options.some((o) => normPath(o) === normPath(ref.file))
    if (!found) {
      problems.push({
        kind: 'missing-model',
        nodeId: ref.nodeId,
        classType: ref.classType,
        input: ref.input,
        file: ref.file,
        available: options.slice(0, 12),
      })
    }
  }
  return problems
}

/** 把问题清单拼成一行可行动的中文报错 */
export function describeProblems(endpoint: string, problems: PreflightProblem[]): string {
  const parts = problems.map((p) => {
    if (p.kind === 'missing-node') {
      return `节点类 ${p.classType}（节点 #${p.nodeId}）在该端点不存在——需要安装对应节点包`
    }
    const avail = p.available && p.available.length > 0 ? `；可选：${p.available.join(' / ')}` : '；该输入当前没有任何可选文件'
    return `权重文件 ${p.classType}.${p.input}="${p.file}" 不存在${avail}`
  })
  return `ComfyUI 预检未通过（${endpoint}）：${parts.join('；')}`
}

/** 预检不通过 → 抛 ComfyError（明确报错，不静默回退） */
export async function assertWorkflowRunnable(
  client: ComfyClient,
  wf: Record<string, unknown>,
): Promise<void> {
  const problems = await findWorkflowProblems(client, wf)
  if (problems.length > 0) {
    throw new ComfyError(describeProblems(client.endpoint, problems))
  }
}
