/**
 * ComfyUI workflow 模板工厂单测。
 *
 * 2026-12-30 起：
 *   - 图像默认模型改为分件式 Qwen-Image 2.1（UNETLoader + CLIPLoader + VAELoader）；
 *     旧默认 checkpoint「GhostMix鬼混_V2.0」在任何 ComfyUI 上都不存在，已废弃
 *   - t2v 走**本地** MiniMax H3 导演台节点（不再有 Wan2TextToVideoApi 云端付费节点）
 *
 * 断言对应 workstation 图像池 / 视频池真机结论：
 *   - Qwen-Image 2.1：cfg=1 / 25 步 / euler / simple（cfg>1 真机过曝发白）
 *   - H3 t2v：timeline_data 必须是 v5 + editMode=segment + segments[0].prompt，
 *     空串 / v4 的 global.prompt 都会被节点忽略（出片与提示词无关）
 *   - H3 seed 是 INT32(0..2147483647)，超界真机 400 value_bigger_than_max
 *   - SaveVideo 输出经 PreviewVideo 落 history 的 images 键
 */
import { describe, expect, it } from 'vitest'
import {
  buildBackgroundWorkflow,
  buildH3Timeline,
  buildI2IWorkflow,
  buildImageWorkflow,
  buildStickerWorkflow,
  buildVideoI2VWorkflow,
  buildVideoT2VWorkflow,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VIDEO_MODEL,
  resolveImagePreset,
  resolveVideoPreset,
  VIDEO_RATIOS,
} from './workflows'

/** 类型化取 workflow 节点(Record<string, unknown> 直接 .class_type 过不了 tsc 严格模式) */
function node(wf: Record<string, unknown>, id: string): { class_type: string; inputs: Record<string, unknown> } {
  return wf[id] as { class_type: string; inputs: Record<string, unknown> }
}

/** 收集 workflow 里所有节点类名 */
function classTypes(wf: Record<string, unknown>): string[] {
  return Object.values(wf).map((n) => (n as { class_type: string }).class_type)
}

/** 反斜杠（Windows 风格子目录）—— 避免在源码里写转义 */
const BS = String.fromCharCode(92)
const H3_CLIP = 'MiniMaxH3' + BS + 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'
const H3_VIDEO_VAE = 'Minimaxh3' + BS + 'minimax_h3_video_vae_fp16.safetensors'

describe('默认模型预设', () => {
  it('默认图像模型有预设，且不是任何 ComfyUI 都没有的 GhostMix', () => {
    expect(DEFAULT_IMAGE_MODEL).toBe('qwen_image_2.1_int8_convrot.safetensors')
    expect(resolveImagePreset(DEFAULT_IMAGE_MODEL)).toBeDefined()
    expect(DEFAULT_IMAGE_MODEL).not.toMatch(/ghost/i)
  })

  it('默认视频模型有预设', () => {
    expect(resolveVideoPreset(DEFAULT_VIDEO_MODEL)).toBeDefined()
  })

  it('Qwen-Image 2.1：基座 25 步 / Turbo 8 步，cfg 都是 1', () => {
    expect(resolveImagePreset(DEFAULT_IMAGE_MODEL)?.defaults.steps).toBe(25)
    expect(resolveImagePreset(DEFAULT_IMAGE_MODEL)?.defaults.cfg).toBe(1)
    expect(resolveImagePreset('qwen_image_2.1_turbo_bf16.safetensors')?.defaults.steps).toBe(8)
  })

  it('未登记的模型名 → 无预设（走经典 checkpoint 路径 / 由 preflight 明确报错）', () => {
    expect(resolveImagePreset('some_random_sd15.safetensors')).toBeUndefined()
    expect(resolveVideoPreset('ltx-2.5-dev.safetensors')).toBeUndefined()
  })

  it('同族但没真机验证过的权重不算「能跑」（精确文件名匹配，不按家族泛化）', () => {
    const BS_ = String.fromCharCode(92)
    const unverified =
      'chatrlabs' + BS_ + 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors'
    expect(resolveImagePreset(unverified)).toBeUndefined()
    // 已验证的两个文件仍然命中
    expect(resolveImagePreset(DEFAULT_IMAGE_MODEL)).toBeDefined()
    expect(resolveImagePreset('qwen_image_2.1_turbo_bf16.safetensors')).toBeDefined()
  })

  it('VIDEO_RATIOS 全部是 16 的倍数（分件式 VAE 下采样 16×）', () => {
    for (const v of Object.values(VIDEO_RATIOS)) {
      expect(v.width % 16).toBe(0)
      expect(v.height % 16).toBe(0)
    }
  })
})

describe('buildImageWorkflow — 分件式（Qwen-Image 2.1）', () => {
  const wf = buildImageWorkflow({ prompt: 'a cat', checkpoint: DEFAULT_IMAGE_MODEL, seed: 5 })

  it('走 UNETLoader + CLIPLoader + VAELoader，不用 CheckpointLoaderSimple', () => {
    expect(node(wf, '1').class_type).toBe('UNETLoader')
    expect(node(wf, '1').inputs.unet_name).toBe(DEFAULT_IMAGE_MODEL)
    expect(node(wf, '2').class_type).toBe('CLIPLoader')
    expect(node(wf, '2').inputs.type).toBe('qwen_image')
    expect(node(wf, '12').class_type).toBe('VAELoader')
    expect(classTypes(wf)).not.toContain('CheckpointLoaderSimple')
  })

  it('文本编码用 TextEncodeQwenImage21（一次出正/负向 conditioning）', () => {
    expect(node(wf, '6').class_type).toBe('TextEncodeQwenImage21')
    expect(node(wf, '6').inputs.prompt).toBe('a cat')
    expect(node(wf, '6').inputs.negative_prompt).toContain('lowres')
    expect(node(wf, '6').inputs.vae).toEqual(['12', 0])
  })

  it('KSampler 默认用预设：cfg=1 / 25 步 / euler / simple', () => {
    const ks = node(wf, '3').inputs
    expect(ks.cfg).toBe(1)
    expect(ks.steps).toBe(25)
    expect(ks.sampler_name).toBe('euler')
    expect(ks.scheduler).toBe('simple')
    expect(ks.seed).toBe(5)
    expect(ks.positive).toEqual(['6', 0])
    expect(ks.negative).toEqual(['6', 1])
  })

  it('显式传参优先于预设', () => {
    const w2 = buildImageWorkflow({
      prompt: 'p',
      checkpoint: DEFAULT_IMAGE_MODEL,
      steps: 8,
      cfg: 3,
      sampler: 'dpmpp_2m',
      scheduler: 'karras',
      width: 1280,
      height: 720,
    })
    const ks = node(w2, '3').inputs
    expect(ks.steps).toBe(8)
    expect(ks.cfg).toBe(3)
    expect(ks.sampler_name).toBe('dpmpp_2m')
    expect(ks.scheduler).toBe('karras')
    expect(node(w2, '5').inputs.width).toBe(1280)
    expect(node(w2, '5').inputs.height).toBe(720)
  })

  it('尺寸对齐 16 的倍数（否则采样期形状报错）', () => {
    const w3 = buildImageWorkflow({ prompt: 'p', checkpoint: DEFAULT_IMAGE_MODEL, width: 1000, height: 1080 })
    expect(node(w3, '5').inputs.width).toBe(1008)
    expect(node(w3, '5').inputs.height).toBe(1088)
  })

  it('i2i：LoadImage → VAEEncode 接分件式 VAE，denoise 默认 0.55', () => {
    const w4 = buildI2IWorkflow({ prompt: 'p', checkpoint: DEFAULT_IMAGE_MODEL, inputImage: 'in.png' })
    expect(node(w4, '10').class_type).toBe('LoadImage')
    expect(node(w4, '11').class_type).toBe('VAEEncode')
    expect(node(w4, '11').inputs.pixels).toEqual(['10', 0])
    expect(node(w4, '11').inputs.vae).toEqual(['12', 0])
    expect(node(w4, '3').inputs.denoise).toBe(0.55)
    expect(node(w4, '3').inputs.latent_image).toEqual(['11', 0])
  })
})

describe('buildImageWorkflow — 经典 checkpoint（兼容旧模型）', () => {
  it('未登记预设 → CheckpointLoaderSimple + 双 CLIPTextEncode + 确定性 seed', () => {
    const wf = buildImageWorkflow({ prompt: 'p', checkpoint: 'sd15.safetensors', seed: 5 })
    expect(node(wf, '4').class_type).toBe('CheckpointLoaderSimple')
    expect(node(wf, '4').inputs.ckpt_name).toBe('sd15.safetensors')
    expect(node(wf, '6').class_type).toBe('CLIPTextEncode')
    expect(node(wf, '7').class_type).toBe('CLIPTextEncode')
    expect(node(wf, '3').inputs.seed).toBe(5)
    expect(node(wf, '9').class_type).toBe('SaveImage')
  })

  it('i2i：VAEEncode 接 LoadImage，denoise 默认 0.55', () => {
    const wf = buildI2IWorkflow({ prompt: 'p', checkpoint: 'sd15.safetensors', inputImage: 'in.png' })
    expect(node(wf, '11').class_type).toBe('VAEEncode')
    expect(node(wf, '11').inputs.pixels).toEqual(['10', 0])
    expect(node(wf, '3').inputs.denoise).toBe(0.55)
  })
})

describe('buildVideoT2VWorkflow — 本地 MiniMax H3', () => {
  it('不含任何 *Api 云端付费节点', () => {
    const wf = buildVideoT2VWorkflow({ prompt: '一只猫', seed: 42 })
    for (const ct of classTypes(wf)) {
      expect(ct).not.toMatch(/Api$/)
    }
    expect(classTypes(wf)).toEqual(
      expect.arrayContaining(['UNETLoader', 'CLIPLoader', 'VAELoader', 'MiniMaxH3Director', 'CreateVideo', 'SaveVideo']),
    )
  })

  it('默认模型 + 权重路径带子目录（LB 能力路由要求，写错会 503）', () => {
    const wf = buildVideoT2VWorkflow({ prompt: 'x' })
    expect(node(wf, '1').inputs.unet_name).toBe(DEFAULT_VIDEO_MODEL)
    expect(node(wf, '2').inputs.clip_name).toBe(H3_CLIP)
    expect(node(wf, '2').inputs.type).toBe('minimax')
    expect(node(wf, '3').inputs.vae_name).toBe(H3_VIDEO_VAE)
    expect(node(wf, '4').inputs.vae_name).toBe('minimax_h3_audio_vae_fp32.safetensors')
  })

  it('导演台节点：bd_grp_* 必填占位 + 采样参数来自预设', () => {
    const d = node(buildVideoT2VWorkflow({ prompt: 'x' }), '5').inputs
    expect(d.bd_grp_sample).toBeTruthy()
    expect(d.bd_grp_advanced).toBeTruthy()
    expect(d.bd_grp_perf).toBeTruthy()
    expect(d.cfg).toBe(1)
    expect(d.steps).toBe(25)
    expect(d.sampler).toBe('res_multistep')
    expect(d.scheduler).toBe('simple')
    expect(d.frame_rate).toBe(24)
    expect(String(d.task_type)).toContain('t2v')
  })

  it('timeline_data 是 v5 + editMode=segment + segments[0].prompt（v4 / 空串会被节点忽略）', () => {
    const wf = buildVideoT2VWorkflow({ prompt: '红色跑车在海滩', seed: 1 })
    const raw = node(wf, '5').inputs.timeline_data as string
    const tl = JSON.parse(raw) as {
      version: number
      editMode: string
      segments: Array<{ prompt: string }>
      global: { prompt: string }
    }
    expect(tl.version).toBe(5)
    expect(tl.editMode).toBe('segment')
    expect(tl.segments[0]?.prompt).toBe('红色跑车在海滩')
    expect(tl.global.prompt).toBe('红色跑车在海滩')
    expect(node(wf, '5').inputs.global_prompt).toBe('红色跑车在海滩')
  })

  it('比例 → 像素（长边 864）；时长 → 4k+1 帧，上限 241', () => {
    const w169 = buildVideoT2VWorkflow({ prompt: 'x', ratio: '16:9', duration: 2 })
    expect(node(w169, '5').inputs.width).toBe(864)
    expect(node(w169, '5').inputs.height).toBe(480)
    expect(node(w169, '5').inputs.total_frames).toBe(49)

    const w916 = buildVideoT2VWorkflow({ prompt: 'x', ratio: '9:16' })
    expect(node(w916, '5').inputs.width).toBe(480)
    expect(node(w916, '5').inputs.height).toBe(864)
    expect(node(w916, '5').inputs.total_frames).toBe(97)

    const wLong = buildVideoT2VWorkflow({ prompt: 'x', duration: 30 })
    expect(node(wLong, '5').inputs.total_frames).toBe(241)
  })

  it('seed 钳制到 INT32（导演台节点 max 2147483647，真机 400 教训）', () => {
    const wf = buildVideoT2VWorkflow({ prompt: 'x', seed: 3_235_019_584 })
    const seed = node(wf, '5').inputs.seed as number
    expect(seed).toBeGreaterThanOrEqual(0)
    expect(seed).toBeLessThanOrEqual(2147483647)
  })

  it('随机 seed 也始终落在 INT32 范围', () => {
    for (let i = 0; i < 20; i++) {
      const wf = buildVideoT2VWorkflow({ prompt: 'x' })
      const seed = node(wf, '5').inputs.seed as number
      expect(seed).toBeGreaterThanOrEqual(0)
      expect(seed).toBeLessThanOrEqual(2147483647)
    }
  })

  it('未知比例 → 明确报错（不静默用默认）', () => {
    expect(() => buildVideoT2VWorkflow({ prompt: 'x', ratio: '21:9' })).toThrow(/未知的画面比例/)
  })

  it('未登记预设的视频模型 → 明确报错（绝不回退云端付费 API）', () => {
    expect(() => buildVideoT2VWorkflow({ prompt: 'x', model: 'ltx-2.5-dev.safetensors' })).toThrow(
      /未支持的本地视频模型/,
    )
  })

  it('SaveVideo 节点 mp4/h264，消费 CreateVideo 输出', () => {
    const wf = buildVideoT2VWorkflow({ prompt: 'x', seed: 1 })
    expect(node(wf, '6').class_type).toBe('CreateVideo')
    expect(node(wf, '6').inputs.images).toEqual(['5', 0])
    expect(node(wf, '6').inputs.audio).toEqual(['5', 1])
    expect(node(wf, '6').inputs.fps).toEqual(['5', 2])
    expect(node(wf, '7').class_type).toBe('SaveVideo')
    expect(node(wf, '7').inputs.format).toBe('mp4')
    expect(node(wf, '7').inputs.codec).toBe('h264')
    expect(node(wf, '7').inputs.video).toEqual(['6', 0])
  })
})

describe('buildH3Timeline', () => {
  it('分段长度 / 时长 / 输出尺寸自洽', () => {
    const tl = buildH3Timeline({
      prompt: 'p',
      frames: 49,
      fps: 24,
      width: 864,
      height: 480,
      refMaxSize: 864,
    }) as {
      totalFrames: number
      segments: Array<{ length: number; durationSec: number; prompt: string }>
      shots: Array<{ prompt: string }>
      output: { aspectRatio: string; multiple: number }
    }
    expect(tl.totalFrames).toBe(49)
    expect(tl.segments[0]?.length).toBe(49)
    expect(tl.segments[0]?.durationSec).toBe(2.04)
    expect(tl.segments[0]?.prompt).toBe('p')
    expect(tl.shots[0]?.prompt).toBe('p')
    expect(tl.output.aspectRatio).toBe('16:9')
    expect(tl.output.multiple).toBe(16)
  })
})

describe('buildVideoI2VWorkflow', () => {
  it('图生视频链:LoadImage → WanImageToVideo(start_image) → KSampler → SaveAnimatedWEBP', () => {
    const wf = buildVideoI2VWorkflow({ inputImage: 'in.png', checkpoint: 'aio.safetensors' })
    expect(node(wf, '4').class_type).toBe('CheckpointLoaderSimple')
    expect(node(wf, '10').class_type).toBe('LoadImage')
    expect(node(wf, '20').class_type).toBe('WanImageToVideo')
    expect(node(wf, '20').inputs.start_image).toEqual(['10', 0])
    const ks = node(wf, '3').inputs
    expect(ks.latent_image).toEqual(['20', 2])
    expect(ks.model).toEqual(['4', 0])
    // 默认采样器必须 euler_ancestral:uni_pc 在 Blackwell+新 torch 栈真机必崩 cusolver(批 B 真机实证)
    expect(ks.sampler_name).toBe('euler_ancestral')
    expect(node(wf, '9').class_type).toBe('SaveAnimatedWEBP')
  })

  it('确定性 seed 透传到 KSampler,默认参数合理(length 81 = 3s@24fps 口径)', () => {
    const wf = buildVideoI2VWorkflow({ inputImage: 'in.png', checkpoint: 'aio.safetensors', seed: 7 })
    expect(node(wf, '3').inputs.seed).toBe(7)
    expect(node(wf, '20').inputs.length).toBe(81)
  })
})

describe('sticker / background（Phase 1 保留）', () => {
  it('sticker 用默认图像模型，且不再硬编码 SD1.5 的 steps/cfg', () => {
    const wf = buildStickerWorkflow({ emotion: 'happy' })
    expect(node(wf, '9').class_type).toBe('SaveImage')
    expect(node(wf, '1').inputs.unet_name).toBe(DEFAULT_IMAGE_MODEL)
    const ks = node(wf, '3').inputs
    expect(ks.cfg).toBe(1) // 预设值，不是旧硬编码 6.5
    expect(ks.steps).toBe(25) // 预设值，不是旧硬编码 24
  })

  it('sticker 显式传 steps/cfg 时透传', () => {
    const wf = buildStickerWorkflow({ emotion: 'sad', steps: 12, cfg: 2 })
    expect(node(wf, '3').inputs.steps).toBe(12)
    expect(node(wf, '3').inputs.cfg).toBe(2)
  })

  it('background 默认 1280×720（16 的倍数；旧默认 1080 不是）', () => {
    const wf = buildBackgroundWorkflow({ theme: 'rain' })
    expect(node(wf, '9').class_type).toBe('SaveImage')
    expect(node(wf, '5').inputs.width).toBe(1280)
    expect(node(wf, '5').inputs.height).toBe(720)
  })
})
