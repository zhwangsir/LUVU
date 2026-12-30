/**
 * ComfyUI workflow 模板工厂 — Phase 2「创作工坊」
 *
 * 两种模型形态：
 *   A. 经典单文件 checkpoint（SD1.5 / SDXL 等）→ CheckpointLoaderSimple
 *   B. 分件式（diffusion_models + text_encoders + vae）→ UNETLoader + CLIPLoader + VAELoader
 * buildImageWorkflow / buildI2IWorkflow 按模型名自动选 A / B（预设表见 IMAGE_MODEL_PRESETS）。
 *
 * 视频：
 *   buildVideoT2VWorkflow  本地 MiniMax H3 导演台节点（**不经过任何云端 API 节点**）
 *   buildVideoI2VWorkflow  本地 Wan 节点链（保留，需自备 Wan 权重）
 *
 * 设计原则：
 *   - 默认值来自「模型预设」，显式传参优先
 *   - workflow 节点 ID 用字符串数字，避免 JSON.stringify 时被改成 number key
 *   - 模型 / 节点缺失由 preflight 明确报错，**绝不静默回退到云端付费 API**
 */

// ============ 共享默认 ============

const DEFAULT_NEGATIVE =
  'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, '
  + 'cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, '
  + 'username, blurry, artist name'

function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff)
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'img'
}

/** 分件式模型的 latent 尺寸必须是 16 的倍数（Qwen-Image 系 VAE 下采样 16×），否则采样期报形状错 */
function round16(n: number): number {
  return Math.max(64, Math.round(n / 16) * 16)
}

// ============ 图像模型预设 ============

/** 分件式图像模型预设：模型名 → 文本编码器 / VAE / 推荐采样参数 */
export interface ImageModelPreset {
  /** 对模型文件名做匹配（CheckpointLoaderSimple.ckpt_name 或 UNETLoader.unet_name 的值） */
  match: RegExp
  /** text_encoders 里的文件名 */
  textEncoder: string
  /** CLIPLoader.type */
  textEncoderType: string
  /** vae 里的文件名 */
  vae: string
  /**
   * 文本编码节点：
   *   TextEncodeQwenImage21 — Qwen-Image 2.1 专用节点（一次出正/负向 conditioning）
   *   CLIPTextEncode        — 通用节点（正/负各一个）
   */
  encodeNode: 'TextEncodeQwenImage21' | 'CLIPTextEncode'
  defaults: {
    width: number
    height: number
    steps: number
    cfg: number
    sampler: string
    scheduler: string
  }
}

/**
 * 只登记**本机真机验证过**的模型（2026-12-30 workstation 图像池），且按**精确文件名**匹配：
 * 同族但没验证过的权重（如 chatrlabs\qwen-image-2.1-step90000-…）不进「能跑」列表，
 * 归到 unsupported，由 preflight 明确报错——不把没验证过的模型说成能跑。
 * 未登记的模型名走经典 CheckpointLoaderSimple 路径；两边都没有时由 preflight 明确报错。
 */
export const IMAGE_MODEL_PRESETS: readonly ImageModelPreset[] = [
  {
    // Qwen-Image 2.1 Turbo：少步数蒸馏版（真机 8 步 cfg=1 ≈ 41s）
    match: /^qwen_image_2\.1_turbo_bf16\.safetensors$/i,
    textEncoder: 'qwen3vl_8b_int8_convrot.safetensors',
    textEncoderType: 'qwen_image',
    vae: 'qwen_image_2.1_vae_bf16.safetensors',
    encodeNode: 'TextEncodeQwenImage21',
    defaults: { width: 1024, height: 1024, steps: 8, cfg: 1, sampler: 'euler', scheduler: 'simple' },
  },
  {
    // Qwen-Image 2.1 基座：cfg=1（>1 会过曝发白，真机对比结论）+ 25 步（≈30s）
    match: /^qwen_image_2\.1_int8_convrot\.safetensors$/i,
    textEncoder: 'qwen3vl_8b_int8_convrot.safetensors',
    textEncoderType: 'qwen_image',
    vae: 'qwen_image_2.1_vae_bf16.safetensors',
    encodeNode: 'TextEncodeQwenImage21',
    defaults: { width: 1024, height: 1024, steps: 25, cfg: 1, sampler: 'euler', scheduler: 'simple' },
  },
]

export function resolveImagePreset(model: string): ImageModelPreset | undefined {
  return IMAGE_MODEL_PRESETS.find((p) => p.match.test(model))
}

/**
 * 默认图像模型（分件式，diffusion_models 里的真实文件）。
 * 2026-12-30 真机：1024×1024 / 25 步 / cfg=1 ≈ 30s。
 * 旧默认值 GhostMix鬼混_V2.0.safetensors 在任何 ComfyUI 上都不存在，已废弃。
 */
export const DEFAULT_IMAGE_MODEL = 'qwen_image_2.1_int8_convrot.safetensors'

// ============ 视频模型预设（本地推理） ============

export interface VideoModelPreset {
  /** 对 UNETLoader.unet_name 做匹配 */
  match: RegExp
  textEncoder: string
  textEncoderType: string
  videoVae: string
  audioVae: string
  defaults: {
    fps: number
    steps: number
    cfg: number
    sampler: string
    scheduler: string
  }
}

/**
 * 本地文生视频预设（2026-12-30 workstation 视频池真机验证：49 帧 864×480 ≈ 60-100s）。
 * 权重路径带子目录（MiniMaxH3\ / Minimaxh3\）——集群上「导演台节点 + 权重」同机可用的组合只有这一组，
 * 路径写错时 LB 会诚实 503，preflight 也会提前报出可用清单。
 */
export const VIDEO_MODEL_PRESETS: readonly VideoModelPreset[] = [
  {
    match: /^MiniMax_H3_FL2VA_pruned_nvfp4\.safetensors$/i,
    textEncoder: 'MiniMaxH3\\qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    textEncoderType: 'minimax',
    videoVae: 'Minimaxh3\\minimax_h3_video_vae_fp16.safetensors',
    audioVae: 'minimax_h3_audio_vae_fp32.safetensors',
    defaults: { fps: 24, steps: 25, cfg: 1, sampler: 'res_multistep', scheduler: 'simple' },
  },
]

export function resolveVideoPreset(model: string): VideoModelPreset | undefined {
  return VIDEO_MODEL_PRESETS.find((p) => p.match.test(model))
}

/** 默认本地视频模型 */
export const DEFAULT_VIDEO_MODEL = 'MiniMax_H3_FL2VA_pruned_nvfp4.safetensors'

/** 画面比例 → 实际像素（长边 864，全部 16 的倍数） */
export const VIDEO_RATIOS: Readonly<Record<string, { width: number; height: number }>> = {
  '16:9': { width: 864, height: 480 },
  '9:16': { width: 480, height: 864 },
  '1:1': { width: 768, height: 768 },
  '4:3': { width: 864, height: 640 },
  '3:4': { width: 640, height: 864 },
}

/** 默认时长（秒） */
export const DEFAULT_VIDEO_DURATION_SEC = 4

/**
 * 帧数取 4k+1（49 / 97 / 125 …），范围 17~241。
 * 注：导演台节点自己还会再取整（真机 49 → 实际出 56 帧），所以这里只做粗对齐。
 */
function snapFrames(frames: number): number {
  const snapped = Math.round((frames - 1) / 4) * 4 + 1
  return Math.min(241, Math.max(17, snapped))
}

// ============ 通用参数类型 ============

export interface ImageGenParams {
  prompt: string
  negative?: string
  /** 模型：经典 checkpoint 名 或 分件式 diffusion model 名 */
  checkpoint: string
  width?: number
  height?: number
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  seed?: number
  /** 可选：LoRA 列表 [{name, strength_model, strength_clip}] */
  loras?: Array<{ name: string; strength_model?: number; strength_clip?: number }>
  /** 输出文件名前缀 */
  filenamePrefix?: string
}

export interface I2IGenParams extends ImageGenParams {
  /** 输入图片（已经上传到 ComfyUI 后返回的 filename） */
  inputImage: string
  /** 重绘强度 0~1，越低越像原图 */
  denoise?: number
}

export interface VideoT2VParams {
  prompt: string
  /** 本地视频模型（UNETLoader.unet_name）；缺省 DEFAULT_VIDEO_MODEL */
  model?: string
  /** 画面比例（与 width/height 二选一；两者都传时以像素为准） */
  ratio?: string
  width?: number
  height?: number
  /** 时长秒数（与 frames 二选一；缺省 DEFAULT_VIDEO_DURATION_SEC） */
  duration?: number
  /** 帧数（显式指定时优先于 duration） */
  frames?: number
  fps?: number
  steps?: number
  cfg?: number
  seed?: number
  filenamePrefix?: string
}

export interface VideoI2VParams {
  prompt?: string
  negative?: string
  inputImage: string
  /** 视频帧数（24 fps 下 24=1s, 49=2s, 81=3s 等。WAN 通常 81） */
  length?: number
  width?: number
  height?: number
  /** 走本地 pipeline 时需要的 checkpoint + clip + vae 配置 */
  checkpoint: string
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  seed?: number
  filenamePrefix?: string
}

/** 图生图 / 文生图共用：是否有输入图 */
interface ImageGraphOpts {
  inputImage?: string
  denoise?: number
}

// ============ 1. 文生图 (T2I) / 2. 图生图 (I2I) ============

export function buildImageWorkflow(p: ImageGenParams): Record<string, unknown> {
  return buildImageGraph(p, {})
}

export function buildI2IWorkflow(p: I2IGenParams): Record<string, unknown> {
  return buildImageGraph(p, { inputImage: p.inputImage, denoise: p.denoise ?? 0.55 })
}

function buildImageGraph(p: ImageGenParams, o: ImageGraphOpts): Record<string, unknown> {
  const preset = resolveImagePreset(p.checkpoint)
  return preset ? buildSplitImageGraph(p, preset, o) : buildCheckpointImageGraph(p, o)
}

/**
 * 经典单文件 checkpoint 图：
 *   4=CheckpointLoaderSimple  5=EmptyLatentImage | 10=LoadImage + 11=VAEEncode
 *   6/7=CLIPTextEncode(正/负)  3=KSampler  8=VAEDecode  9=SaveImage
 */
function buildCheckpointImageGraph(p: ImageGenParams, o: ImageGraphOpts): Record<string, unknown> {
  const seed = p.seed ?? randomSeed()
  const negative = p.negative ?? DEFAULT_NEGATIVE
  const prefix = p.filenamePrefix ?? `luvu_t2i_${slug(p.prompt)}`

  // LoRA 链：CheckpointLoader → LoraLoader(链式) → 后续节点
  let modelRef: [string, number] = ['4', 0]
  let clipRef: [string, number] = ['4', 1]
  const wf: Record<string, unknown> = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.checkpoint } },
  }
  let nextId = 100
  for (const lora of p.loras ?? []) {
    const id = String(nextId++)
    wf[id] = {
      class_type: 'LoraLoader',
      inputs: {
        lora_name: lora.name,
        strength_model: lora.strength_model ?? 1.0,
        strength_clip: lora.strength_clip ?? 1.0,
        model: modelRef,
        clip: clipRef,
      },
    }
    modelRef = [id, 0]
    clipRef = [id, 1]
  }

  let latentRef: [string, number]
  if (o.inputImage) {
    wf['10'] = { class_type: 'LoadImage', inputs: { image: o.inputImage } }
    wf['11'] = { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['4', 2] } }
    latentRef = ['11', 0]
  } else {
    wf['5'] = {
      class_type: 'EmptyLatentImage',
      inputs: { width: p.width ?? 512, height: p.height ?? 512, batch_size: 1 },
    }
    latentRef = ['5', 0]
  }

  Object.assign(wf, {
    '6': { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: clipRef } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: clipRef } },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: p.steps ?? 24,
        cfg: p.cfg ?? 7.5,
        sampler_name: p.sampler ?? 'euler_ancestral',
        scheduler: p.scheduler ?? 'normal',
        denoise: o.denoise ?? 1.0,
        model: modelRef,
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: latentRef,
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['8', 0] } },
  })
  return wf
}

/**
 * 分件式图（Qwen-Image 2.1 等）：
 *   1=UNETLoader  2=CLIPLoader  12=VAELoader
 *   6=文本编码（Qwen 专用节点一次出正/负；通用节点 6/7 各一个）
 *   5=EmptyLatentImage | 10=LoadImage + 11=VAEEncode
 *   3=KSampler  8=VAEDecode  9=SaveImage
 */
function buildSplitImageGraph(
  p: ImageGenParams,
  preset: ImageModelPreset,
  o: ImageGraphOpts,
): Record<string, unknown> {
  const seed = p.seed ?? randomSeed()
  const negative = p.negative ?? DEFAULT_NEGATIVE
  const prefix = p.filenamePrefix ?? `luvu_t2i_${slug(p.prompt)}`
  const width = round16(p.width ?? preset.defaults.width)
  const height = round16(p.height ?? preset.defaults.height)

  let modelRef: [string, number] = ['1', 0]
  let clipRef: [string, number] = ['2', 0]
  const wf: Record<string, unknown> = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: p.checkpoint, weight_dtype: 'default' } },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: preset.textEncoder, type: preset.textEncoderType, device: 'default' },
    },
    '12': { class_type: 'VAELoader', inputs: { vae_name: preset.vae } },
  }
  let nextId = 100
  for (const lora of p.loras ?? []) {
    const id = String(nextId++)
    wf[id] = {
      class_type: 'LoraLoader',
      inputs: {
        lora_name: lora.name,
        strength_model: lora.strength_model ?? 1.0,
        strength_clip: lora.strength_clip ?? 1.0,
        model: modelRef,
        clip: clipRef,
      },
    }
    modelRef = [id, 0]
    clipRef = [id, 1]
  }

  let positiveRef: [string, number]
  let negativeRef: [string, number]
  if (preset.encodeNode === 'TextEncodeQwenImage21') {
    wf['6'] = {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: clipRef,
        prompt: p.prompt,
        negative_prompt: negative,
        resolution: Math.max(width, height),
        vae: ['12', 0],
      },
    }
    positiveRef = ['6', 0]
    negativeRef = ['6', 1]
  } else {
    wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: clipRef } }
    wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: clipRef } }
    positiveRef = ['6', 0]
    negativeRef = ['7', 0]
  }

  let latentRef: [string, number]
  if (o.inputImage) {
    wf['10'] = { class_type: 'LoadImage', inputs: { image: o.inputImage } }
    wf['11'] = { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['12', 0] } }
    latentRef = ['11', 0]
  } else {
    wf['5'] = { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } }
    latentRef = ['5', 0]
  }

  Object.assign(wf, {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: p.steps ?? preset.defaults.steps,
        cfg: p.cfg ?? preset.defaults.cfg,
        sampler_name: p.sampler ?? preset.defaults.sampler,
        scheduler: p.scheduler ?? preset.defaults.scheduler,
        denoise: o.denoise ?? 1.0,
        model: modelRef,
        positive: positiveRef,
        negative: negativeRef,
        latent_image: latentRef,
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['12', 0] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['8', 0] } },
  })
  return wf
}

// ============ 3. 文生视频 (T2V) — 本地 MiniMax H3 ============

/** MiniMaxH3Director 的 task_type 枚举值（t2v） */
const H3_TASK_T2V = 't2v — 文生视频(Text to Video)'

/**
 * MiniMaxH3Director 的 timeline_data（v5）。
 *
 * ⚠️ 两个真机踩坑（2026-12-30）：
 *   1. timeline_data 传空串 → 节点用自带默认提示词，global_prompt 传了也不生效；
 *   2. v4 的 global.prompt 同样被忽略——当前节点版本只读 **v5 + editMode=segment 的 segments[].prompt**。
 *      （节点自己的 report 输出会打印「#1 [0:56] 56f — t2v — <实际用的提示词>」，用它核对最可靠。）
 */
export function buildH3Timeline(opts: {
  prompt: string
  frames: number
  fps: number
  width: number
  height: number
  refMaxSize: number
  taskType?: string
}): Record<string, unknown> {
  const taskType = opts.taskType ?? H3_TASK_T2V
  const durationSec = Math.round((opts.frames / opts.fps) * 100) / 100
  const ratioLabel =
    Object.entries(VIDEO_RATIOS).find(
      ([, v]) => v.width === opts.width && v.height === opts.height,
    )?.[0] ?? '16:9'
  return {
    version: 5,
    editMode: 'segment',
    timelineMode: 'gen_blank',
    totalFrames: opts.frames,
    frameRate: opts.fps,
    width: opts.width,
    height: opts.height,
    refMaxSize: opts.refMaxSize,
    output: {
      mode: 'fixed',
      aspectRatio: ratioLabel,
      megapixels: Math.round((opts.width * opts.height) / 1e5) / 10,
      multiple: 16,
      longEdge: Math.max(opts.width, opts.height),
      width: opts.width,
      height: opts.height,
      maxExportFrames: 0,
      exportMode: 'all',
      audioMode: 'generate',
      continuityEnabled: false,
      continuityOverlapFrames: 9,
    },
    videoClips: [],
    video: {
      fileName: '',
      videoFile: '',
      subfolder: '',
      type: 'input',
      frames: [],
      frameMap: [],
      sourceFrameCount: opts.frames,
      deletedSourceRanges: [],
    },
    global: {
      taskType,
      prompt: opts.prompt,
      refs: [],
      referenceVideo: { videoFile: '', fileName: '', type: 'input', subfolder: '' },
      continuousReference: false,
      genImage: { imageFile: '' },
      refAudios: [],
    },
    segments: [
      {
        id: 'shot0',
        start: 0,
        length: opts.frames,
        frameCount: opts.frames,
        durationSec,
        prompt: opts.prompt,
        negativePrompt: '',
        isStartFrame: false,
        isEndFrame: false,
        genImage: { imageFile: '', width: 0, height: 0 },
        endImage: null,
        taskType: '',
        refs: [],
      },
    ],
    shots: [
      { id: 'shot0', durationSec, prompt: opts.prompt, negativePrompt: '', startImage: null, endImage: null },
    ],
    keyframes: [],
    runSelectEnabled: false,
    runSelection: [],
    gen: { defaultFrameCount: opts.frames },
    liveTaePreview: false,
    durationSec,
  }
}

/**
 * 本地文生视频：UNET + CLIP(minimax) + 视频/音频 VAE → MiniMaxH3Director → CreateVideo → SaveVideo(mp4/h264)
 *
 * 不使用任何 *Api 节点（云端付费）；模型 / 节点缺失时由 preflight 明确报错。
 */
export function buildVideoT2VWorkflow(p: VideoT2VParams): Record<string, unknown> {
  const model = p.model ?? DEFAULT_VIDEO_MODEL
  const preset = resolveVideoPreset(model)
  if (!preset) {
    throw new Error(
      `未支持的本地视频模型：${model}（已登记：${VIDEO_MODEL_PRESETS.map((v) => v.match.source).join(' / ')}）`,
    )
  }
  const ratio = p.ratio ?? '16:9'
  const base = VIDEO_RATIOS[ratio]
  if (!base) {
    throw new Error(`未知的画面比例：${ratio}（可选：${Object.keys(VIDEO_RATIOS).join(' / ')}）`)
  }
  const width = round16(p.width ?? base.width)
  const height = round16(p.height ?? base.height)
  const fps = p.fps ?? preset.defaults.fps
  const frames = snapFrames(
    p.frames ?? Math.round((p.duration ?? DEFAULT_VIDEO_DURATION_SEC) * fps),
  )
  // seed 是 INT32(0..2147483647)；randomSeed()/用户 seed 可能超界 → 真机 400 value_bigger_than_max
  const raw = p.seed != null && p.seed >= 0 ? p.seed : randomSeed()
  const seed = raw % 2147483648
  const prefix = p.filenamePrefix ?? `video/luvu_t2v_${slug(p.prompt)}`
  const timeline = buildH3Timeline({
    prompt: p.prompt,
    frames,
    fps,
    width,
    height,
    refMaxSize: Math.max(width, height),
  })

  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: preset.textEncoder, type: preset.textEncoderType, device: 'default' },
    },
    '3': { class_type: 'VAELoader', inputs: { vae_name: preset.videoVae } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: preset.audioVae } },
    '5': {
      class_type: 'MiniMaxH3Director',
      inputs: {
        model: ['1', 0],
        video_vae: ['3', 0],
        audio_vae: ['4', 0],
        clip: ['2', 0],
        task_type: H3_TASK_T2V,
        global_prompt: p.prompt,
        // bd_grp_* 是导演台节点的分组占位输入，节点 schema 里算 required，必须给值（真机 400 required_input_missing）
        bd_grp_sample: '采样设置',
        cfg: p.cfg ?? preset.defaults.cfg,
        seed,
        frame_rate: fps,
        width,
        height,
        ref_max_size: Math.max(width, height),
        total_frames: frames,
        timeline_data: JSON.stringify(timeline),
        bd_grp_advanced: '高级采样',
        steps: p.steps ?? preset.defaults.steps,
        // 采样器 / 调度器固定用预设：视频预设只登记了真机验证过的那一组，不开放覆盖
        sampler: preset.defaults.sampler,
        scheduler: preset.defaults.scheduler,
        shift_video: 12,
        shift_audio: 3,
        bd_grp_perf: '性能',
        clear_vram_between_segments: true,
        export_source_images: false,
      },
    },
    '6': {
      class_type: 'CreateVideo',
      inputs: { images: ['5', 0], fps: ['5', 2], audio: ['5', 1], bit_depth: 8 },
    },
    '7': {
      class_type: 'SaveVideo',
      inputs: { video: ['6', 0], filename_prefix: prefix, format: 'mp4', codec: 'h264' },
    },
  }
}

// ============ 4. 图生视频 (I2V) — WanImageToVideo 本地推理 ============

export function buildVideoI2VWorkflow(p: VideoI2VParams): Record<string, unknown> {
  const seed = p.seed ?? randomSeed()
  const negative = p.negative ?? DEFAULT_NEGATIVE
  const prompt = p.prompt ?? 'cinematic, smooth animation, natural motion'
  const prefix = p.filenamePrefix ?? `luvu_i2v_${Date.now()}`

  return {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: p.checkpoint } },
    '10': { class_type: 'LoadImage', inputs: { image: p.inputImage } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['4', 1] } },
    '20': {
      class_type: 'WanImageToVideo',
      inputs: {
        positive: ['6', 0],
        negative: ['7', 0],
        vae: ['4', 2],
        width: p.width ?? 768,
        height: p.height ?? 432,
        length: p.length ?? 81,
        batch_size: 1,
        start_image: ['10', 0],
      },
    },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: p.steps ?? 30,
        cfg: p.cfg ?? 6.0,
        // 默认 euler_ancestral(与 UI 表单默认一致):2026-10-09 workstation 真机实证,
        // Blackwell(sm_120)+ 新 torch 栈上 uni_pc 走 cusolver 必崩(CUSOLVER_STATUS_INTERNAL_ERROR,
        // 显存充足仍崩),euler_ancestral 同参数端到端出片
        sampler_name: p.sampler ?? 'euler_ancestral',
        scheduler: p.scheduler ?? 'simple',
        denoise: 1.0,
        model: ['4', 0],
        positive: ['20', 0],
        negative: ['20', 1],
        latent_image: ['20', 2],
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': {
      class_type: 'SaveAnimatedWEBP',
      inputs: {
        images: ['8', 0],
        filename_prefix: prefix,
        fps: 16,
        lossless: false,
        quality: 80,
        method: 'default',
      },
    },
  }
}

// ============ 5+6. 保留旧 Phase 1 sticker / background ============

export interface StickerParams {
  emotion: 'happy' | 'sad' | 'angry' | 'shy' | 'surprise' | 'tease' | 'sleepy' | 'neutral'
  extraPrompt?: string
  checkpoint?: string
  seed?: number
  steps?: number
  cfg?: number
}

export interface BackgroundParams {
  theme: string
  checkpoint?: string
  seed?: number
  steps?: number
  cfg?: number
  width?: number
  height?: number
}

const EMOTION_PROMPT_MAP: Record<StickerParams['emotion'], string> = {
  happy:    'cute anime girl, big smile, sparkly eyes, hands near face, peace sign, sticker style',
  sad:      'cute anime girl, teary eyes, drooping ears, hugging knees, soft pastel, sticker style',
  angry:    'cute anime chibi, pouting cheeks, angry mark, raised fist, sticker style',
  shy:      'cute anime girl, blushing cheeks, hands covering face, sticker style',
  surprise: 'cute anime girl, wide eyes, open mouth O, hands up surprised, sticker style',
  tease:    'cute anime girl, tongue out, wink, playful pose, sticker style',
  sleepy:   'cute anime girl, half-closed eyes, yawning, holding pillow, sticker style',
  neutral:  'cute anime girl, calm expression, gentle smile, sticker style',
}

export function buildStickerWorkflow(p: StickerParams): Record<string, unknown> {
  const positive = [
    EMOTION_PROMPT_MAP[p.emotion],
    'masterpiece, best quality, official art, white background, isolated character',
    p.extraPrompt ?? '',
  ].filter(Boolean).join(', ')

  return buildImageWorkflow({
    prompt: positive,
    checkpoint: p.checkpoint ?? DEFAULT_IMAGE_MODEL,
    ...(p.seed != null ? { seed: p.seed } : {}),
    // steps / cfg 不再硬编码 SD1.5 值（24 / 6.5 对 Qwen-Image 2.1 会过曝发白）——交给模型预设
    ...(p.steps != null ? { steps: p.steps } : {}),
    ...(p.cfg != null ? { cfg: p.cfg } : {}),
    filenamePrefix: `luvu_sticker_${p.emotion}`,
  })
}

export function buildBackgroundWorkflow(p: BackgroundParams): Record<string, unknown> {
  const positive = [
    p.theme,
    'masterpiece, best quality, wide shot, no humans, scenery, soft lighting, anime background',
  ].join(', ')

  return buildImageWorkflow({
    prompt: positive,
    negative: DEFAULT_NEGATIVE + ', humans, characters, people, faces',
    checkpoint: p.checkpoint ?? DEFAULT_IMAGE_MODEL,
    ...(p.seed != null ? { seed: p.seed } : {}),
    ...(p.steps != null ? { steps: p.steps } : {}),
    ...(p.cfg != null ? { cfg: p.cfg } : {}),
    // 宽屏背景：默认 1280×720（16 的倍数；旧默认 1920×1080 的 1080 不是 16 的倍数，分件式模型会形状报错）
    width: p.width ?? 1280,
    height: p.height ?? 720,
    filenamePrefix: `luvu_bg_${slug(p.theme)}`,
  })
}
