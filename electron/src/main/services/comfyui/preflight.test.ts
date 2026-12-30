/**
 * preflight 单测 — 提交前校验「节点类 / 权重文件是否真的在目标 ComfyUI 端点上」。
 * 不碰网络:objectInfo 用假 client 打桩。
 *
 * 目的:模型名写错 / 节点没装 / 端点换了 → 明确可行动的报错,
 * 绝不静默换模型、更不会回退到云端付费 API。
 */
import { describe, expect, it, vi } from 'vitest'
import { ComfyError, type ComfyClient } from './client'
import {
  assertWorkflowRunnable,
  collectModelRefs,
  describeProblems,
  findWorkflowProblems,
  listModelOptions,
} from './preflight'

vi.mock('../config-store', () => ({
  loadConfig: () => ({ comfyui_endpoint: 'http://mock:8188' }),
}))

/** 反斜杠(Windows 风格子目录)—— 避免在源码里写转义 */
const BS = String.fromCharCode(92)

/** 假 client:objectInfo 返回固定的节点 schema */
function fakeClient(
  infos: Record<string, unknown>,
  endpoint = 'http://mock:8188',
): { client: ComfyClient; objectInfo: ReturnType<typeof vi.fn> } {
  const objectInfo = vi.fn(async () => infos)
  return { client: { endpoint, objectInfo } as unknown as ComfyClient, objectInfo }
}

const INFOS = {
  UNETLoader: {
    input: {
      required: {
        unet_name: [['qwen_image_2.1_int8_convrot.safetensors', 'MiniMax_H3_FL2VA_pruned_nvfp4.safetensors']],
      },
    },
  },
  CLIPLoader: {
    input: {
      required: { clip_name: [['MiniMaxH3/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors']] },
    },
  },
  VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } },
  KSampler: { input: { required: { seed: ['INT', { default: 0 }] } } },
}

describe('collectModelRefs', () => {
  it('抽取 5 类加载节点的权重文件名,跳过非字符串 / 非加载节点', () => {
    const refs = collectModelRefs({
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'u.safetensors' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'c.safetensors' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'v.safetensors' } },
      '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'ck.safetensors' } },
      '5': { class_type: 'LoraLoader', inputs: { lora_name: 'l.safetensors' } },
      '6': { class_type: 'KSampler', inputs: { seed: 1 } },
      '7': { class_type: 'UNETLoader', inputs: { unet_name: ['1', 0] } },
    })
    expect(refs.map((r) => r.file)).toEqual([
      'u.safetensors',
      'c.safetensors',
      'v.safetensors',
      'ck.safetensors',
      'l.safetensors',
    ])
  })
})

describe('listModelOptions', () => {
  it('节点存在 → 返回枚举里的字符串', async () => {
    const { client } = fakeClient(INFOS)
    expect(await listModelOptions(client, 'UNETLoader', 'unet_name')).toEqual([
      'qwen_image_2.1_int8_convrot.safetensors',
      'MiniMax_H3_FL2VA_pruned_nvfp4.safetensors',
    ])
  })

  it('节点不存在 → undefined(端点上没装这个节点)', async () => {
    const { client } = fakeClient(INFOS)
    expect(await listModelOptions(client, 'MiniMaxH3Director', 'timeline_data')).toBeUndefined()
  })

  it('objectInfo 抛错 → undefined(端点不可达也不炸)', async () => {
    const client = {
      endpoint: 'http://x',
      objectInfo: vi.fn(async () => {
        throw new Error('boom')
      }),
    } as unknown as ComfyClient
    expect(await listModelOptions(client, 'UNETLoader', 'unet_name')).toBeUndefined()
  })

  it('非枚举输入(INT)→ 空数组', async () => {
    const { client } = fakeClient(INFOS)
    expect(await listModelOptions(client, 'KSampler', 'seed')).toEqual([])
  })
})

describe('findWorkflowProblems', () => {
  it('节点类 + 权重都在 → 空数组', async () => {
    const { client } = fakeClient(INFOS)
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
      '6': { class_type: 'KSampler', inputs: { seed: 1 } },
    }
    expect(await findWorkflowProblems(client, wf)).toEqual([])
  })

  it('权重文件不存在 → missing-model + 可选清单(截断 12 个)', async () => {
    const many = Array.from({ length: 15 }, (_, i) => 'm' + i + '.safetensors')
    const infos = { UNETLoader: { input: { required: { unet_name: [many] } } } }
    const { client } = fakeClient(infos)
    const wf = { '1': { class_type: 'UNETLoader', inputs: { unet_name: 'ghost.safetensors' } } }
    const problems = await findWorkflowProblems(client, wf)
    expect(problems).toHaveLength(1)
    expect(problems[0]?.kind).toBe('missing-model')
    expect(problems[0]?.file).toBe('ghost.safetensors')
    expect(problems[0]?.available).toHaveLength(12)
  })

  it('节点类不存在 → missing-node(不重复报权重)', async () => {
    const { client } = fakeClient(INFOS)
    const wf = { '5': { class_type: 'MiniMaxH3Director', inputs: { model: ['1', 0] } } }
    const problems = await findWorkflowProblems(client, wf)
    expect(problems).toHaveLength(1)
    expect(problems[0]?.kind).toBe('missing-node')
    expect(problems[0]?.classType).toBe('MiniMaxH3Director')
  })

  it('Windows 风格子目录路径与枚举比对时归一化(MiniMaxH3\\x ↔ MiniMaxH3/x)', async () => {
    const { client } = fakeClient(INFOS)
    const wf = {
      '2': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: 'MiniMaxH3' + BS + 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors' },
      },
    }
    expect(await findWorkflowProblems(client, wf)).toEqual([])
  })

  it('同一节点类只查一次 object_info', async () => {
    const { client, objectInfo } = fakeClient(INFOS)
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
      '2': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
    }
    await findWorkflowProblems(client, wf)
    expect(objectInfo.mock.calls).toHaveLength(1)
  })
})

describe('describeProblems', () => {
  it('文案带端点 + 缺什么 + 可选清单', () => {
    const msg = describeProblems('http://mock:8188', [
      { kind: 'missing-node', nodeId: '5', classType: 'MiniMaxH3Director' },
      {
        kind: 'missing-model',
        nodeId: '1',
        classType: 'UNETLoader',
        input: 'unet_name',
        file: 'ghost.safetensors',
        available: ['a.safetensors'],
      },
    ])
    expect(msg).toContain('http://mock:8188')
    expect(msg).toContain('MiniMaxH3Director')
    expect(msg).toContain('ghost.safetensors')
    expect(msg).toContain('a.safetensors')
  })

  it('没有任何可选文件时明说', () => {
    const msg = describeProblems('http://x', [
      {
        kind: 'missing-model',
        nodeId: '4',
        classType: 'CheckpointLoaderSimple',
        input: 'ckpt_name',
        file: 'c.safetensors',
        available: [],
      },
    ])
    expect(msg).toContain('该输入当前没有任何可选文件')
  })
})

describe('assertWorkflowRunnable', () => {
  it('有问题 → 抛 ComfyError(不静默换模型、不回退云端)', async () => {
    const { client } = fakeClient(INFOS)
    const wf = { '1': { class_type: 'UNETLoader', inputs: { unet_name: 'ghost.safetensors' } } }
    const err = await assertWorkflowRunnable(client, wf).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ComfyError)
    expect((err as Error).message).toContain('预检未通过')
  })

  it('没问题 → 正常通过', async () => {
    const { client } = fakeClient(INFOS)
    const wf = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
    }
    await expect(assertWorkflowRunnable(client, wf)).resolves.toBeUndefined()
  })
})
