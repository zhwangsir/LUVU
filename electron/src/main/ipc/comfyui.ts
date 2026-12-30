/**
 * ComfyUI IPC handlers — type-safe channels (Phase 1 G).
 *
 * Renderer 可调能力：
 *   - comfyui:status / list-* / upload-image / generate-* / list-recent / cancel
 *
 * 进度事件：webContents.send('comfyui:progress', {kind, state, ...})
 *
 * v0.26：
 *   - 出图走图像端点、出片走视频端点（comfyui_video_endpoint，未配则回落图像端点）
 *   - 提交前 preflight：节点类 / 权重文件不存在就明确报错，不静默换模型、不回退云端
 *   - 取消只打断自己的 prompt（共用实例上不做无条件 interrupt）
 */
import type { BrowserWindow } from 'electron'
import { copyFile } from 'node:fs/promises'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import {
  comfyuiCancel,
  comfyuiGenerateBackground,
  comfyuiGenerateI2I,
  comfyuiGenerateImage,
  comfyuiGenerateSticker,
  comfyuiGenerateVideoI2V,
  comfyuiGenerateVideoT2V,
  comfyuiListCheckpoints,
  comfyuiListLoras,
  comfyuiListRecent,
  comfyuiListSamplers,
  comfyuiListVideoModels,
  comfyuiStatus,
  comfyuiUploadImage,
  type ComfyStatusOutput,
} from '@shared/channels/comfyui'
import {
  ComfyClient,
  ComfyError,
  getSharedComfyClient,
  type ComfyEndpointKind,
  type ComfyOutputImage,
} from '../services/comfyui/client'
import { assertWorkflowRunnable, listModelOptions } from '../services/comfyui/preflight'
import {
  buildBackgroundWorkflow,
  buildI2IWorkflow,
  buildImageWorkflow,
  buildStickerWorkflow,
  buildVideoI2VWorkflow,
  buildVideoT2VWorkflow,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VIDEO_MODEL,
  resolveImagePreset,
  resolveVideoPreset,
} from '../services/comfyui/workflows'
import { ensureDir, getPaths } from '../services/paths'
import { handleInvoke } from './channel-helpers'

// v0.21:用 services/comfyui/client.ts 的 getSharedComfyClient 替代本地 activeClient 缓存
// 跟 tools/builtin.ts 共享同一份单例,endpoint 切换时同步失效
const getClient = (kind: ComfyEndpointKind = 'image'): ComfyClient => getSharedComfyClient(kind)
const stickersDir = (): string => ensureDir(join(getPaths().userDataDir, 'stickers'))
const backgroundsDir = (): string => ensureDir(join(getPaths().userDataDir, 'backgrounds'))
const imagesDir = (): string => ensureDir(join(getPaths().userDataDir, 'images'))
const videosDir = (): string => ensureDir(join(getPaths().userDataDir, 'videos'))
const uploadsDir = (): string => ensureDir(join(getPaths().userDataDir, 'uploads'))

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 模型名留空 → 用 main 侧默认（UI 允许「用默认模型」）。
 * 只兜空值，绝不把用户选的模型静默换成别的。
 */
function resolveModel(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : fallback
}

/**
 * 把生成结果（图/视频）下载到本地目录。
 * 全部下载失败 → 抛错（不返回「成功但 0 个文件」这种看不出原因的结果）。
 */
async function downloadAll(
  client: ComfyClient,
  images: ComfyOutputImage[],
  destDir: string,
  prefix: string,
): Promise<string[]> {
  const saved: string[] = []
  const failed: string[] = []
  for (const img of images) {
    const fname = `${prefix}_${Date.now()}_${basename(img.filename)}`
    const dest = join(destDir, fname)
    try {
      await client.downloadImage(img.filename, img.subfolder, img.type, dest)
      saved.push(dest)
    } catch (e) {
      console.warn('[comfyui] download failed', img.filename, e)
      failed.push(`${img.filename}: ${errMsg(e)}`)
    }
  }
  if (saved.length === 0) {
    throw new ComfyError(
      `生成成功但产物下载失败（${failed.join('；') || '没有输出文件'}）`,
    )
  }
  return saved
}

function progressEmitter(
  getWindow: () => BrowserWindow | null,
  kind: string,
  extra: Record<string, unknown> = {},
) {
  return (state: 'queued' | 'running' | 'done'): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('comfyui:progress', { kind, state, ...extra })
    }
  }
}

/** 看起来像视频模型的文件名（用于在视频下拉里提示「端点上有、但 LUVU 没登记预设」） */
const VIDEO_MODEL_HINT = /h3|ltx|wan|hunyuan|mochi|cosmos|kandinsky|video/i

export function registerComfyuiIpc(getWindow: () => BrowserWindow | null): void {
  // ============ 基础 ============

  handleInvoke(comfyuiStatus, async () => {
    const out: ComfyStatusOutput = {
      ok: false,
      defaults: { imageModel: DEFAULT_IMAGE_MODEL, videoModel: DEFAULT_VIDEO_MODEL },
    }
    try {
      const client = getClient('image')
      const r = await client.status()
      out.ok = r.ok
      out.endpoint = client.endpoint
      out.detail = r.detail
      if (r.error !== undefined) out.error = r.error
    } catch (e) {
      out.error = errMsg(e)
    }
    try {
      const vclient = getClient('video')
      const vr = await vclient.status()
      out.video_endpoint = vclient.endpoint
      out.video_ok = vr.ok
      if (vr.error !== undefined) out.video_error = vr.error
    } catch (e) {
      out.video_error = errMsg(e)
    }
    return out
  })

  // ============ 动态列资源 ============

  /**
   * 可用于出图的模型 = 经典 checkpoint + 已登记预设的分件式 diffusion model。
   * 端点上其余 diffusion model 放进 unsupported（UI 提示，选了会在预检时明确报错）。
   */
  handleInvoke(comfyuiListCheckpoints, async () => {
    try {
      const client = getClient('image')
      const classic = (await listModelOptions(client, 'CheckpointLoaderSimple', 'ckpt_name')) ?? []
      const diffusion = (await listModelOptions(client, 'UNETLoader', 'unet_name')) ?? []
      const runnable = [...classic]
      const unsupported: string[] = []
      for (const m of diffusion) {
        if (resolveImagePreset(m)) {
          if (!runnable.includes(m)) runnable.push(m)
        } else {
          unsupported.push(m)
        }
      }
      // 默认模型排最前 —— UI 不做选择时就是它
      const items = [
        ...runnable.filter((m) => m === DEFAULT_IMAGE_MODEL),
        ...runnable.filter((m) => m !== DEFAULT_IMAGE_MODEL),
      ]
      return { ok: true, items, unsupported }
    } catch (e) {
      return { ok: false, items: [], error: errMsg(e) }
    }
  })

  handleInvoke(comfyuiListLoras, async () => {
    try {
      const options = await listModelOptions(getClient('image'), 'LoraLoader', 'lora_name')
      if (!options) return { ok: false, items: [], error: '端点上没有 LoraLoader 节点' }
      return { ok: true, items: options }
    } catch (e) {
      return { ok: false, items: [], error: errMsg(e) }
    }
  })

  handleInvoke(comfyuiListSamplers, async () => {
    try {
      const info = (await getClient('image').objectInfo('KSampler')) as Record<
        string,
        { input?: { required?: Record<string, unknown> } }
      >
      const samplers = (info.KSampler?.input?.required?.sampler_name as unknown[])?.[0] as
        | string[]
        | undefined
      const schedulers = (info.KSampler?.input?.required?.scheduler as unknown[])?.[0] as
        | string[]
        | undefined
      return { ok: true, samplers: samplers ?? [], schedulers: schedulers ?? [] }
    } catch (e) {
      return {
        ok: false,
        samplers: [],
        schedulers: [],
        error: errMsg(e),
      }
    }
  })

  /** 本地视频模型（只列已登记预设的；云端 API 节点模型不再出现在这里） */
  handleInvoke(comfyuiListVideoModels, async () => {
    try {
      const client = getClient('video')
      const diffusion = (await listModelOptions(client, 'UNETLoader', 'unet_name')) ?? []
      const items = diffusion.filter((m) => resolveVideoPreset(m))
      const unsupported = diffusion.filter(
        (m) => !resolveVideoPreset(m) && VIDEO_MODEL_HINT.test(m),
      )
      const ordered = [
        ...items.filter((m) => m === DEFAULT_VIDEO_MODEL),
        ...items.filter((m) => m !== DEFAULT_VIDEO_MODEL),
      ]
      return { ok: true, items: ordered, unsupported }
    } catch (e) {
      return { ok: false, items: [], error: errMsg(e) }
    }
  })

  // ============ 图片上传 ============

  handleInvoke(comfyuiUploadImage, async (payload) => {
    try {
      // 1) 复制到 ~/.luvu/uploads/<ts>_<basename>
      const src = payload.srcPath
      if (!existsSync(src)) throw new Error(`源文件不存在: ${src}`)
      const dest = join(uploadsDir(), `${Date.now()}_${basename(src)}`)
      await copyFile(src, dest)
      // 2) 上传到 ComfyUI 的 input/
      const client = getClient('image')
      const r = await client.uploadImage({ path: dest })
      console.log(`[comfyui] upload-image: ${basename(src)} → ${r.name} (uploads cache: ${dest})`)
      return {
        ok: true,
        localCachePath: dest,
        comfyName: r.name,
        subfolder: r.subfolder,
        type: r.type,
      }
    } catch (e) {
      console.error('[comfyui] upload-image failed', e)
      return { ok: false, error: errMsg(e) }
    }
  })

  // ============ 生成 endpoints ============

  handleInvoke(comfyuiGenerateImage, async (payload) => {
    const progress = progressEmitter(getWindow, 'image', { prompt: payload.prompt.slice(0, 60) })
    try {
      const client = getClient('image')
      const checkpoint = resolveModel(payload.checkpoint, DEFAULT_IMAGE_MODEL)
      const wf = buildImageWorkflow({ ...payload, checkpoint })
      await assertWorkflowRunnable(client, wf)
      console.log(
        `[comfyui] generate-image model=${checkpoint} endpoint=${client.endpoint} prompt="${payload.prompt.slice(0, 80)}"`,
      )
      const r = await client.generate(wf, { onProgress: progress })
      const files = await downloadAll(client, r.images, imagesDir(), 'image')
      return { ok: true, prompt_id: r.promptId, files }
    } catch (e) {
      console.error('[comfyui] generate-image failed', e)
      return { ok: false, error: errMsg(e) }
    }
  })

  handleInvoke(comfyuiGenerateI2I, async (payload) => {
    const progress = progressEmitter(getWindow, 'i2i', { prompt: payload.prompt.slice(0, 60) })
    try {
      const client = getClient('image')
      const checkpoint = resolveModel(payload.checkpoint, DEFAULT_IMAGE_MODEL)
      const wf = buildI2IWorkflow({ ...payload, checkpoint })
      await assertWorkflowRunnable(client, wf)
      console.log(
        `[comfyui] generate-i2i model=${checkpoint} input=${payload.inputImage} denoise=${payload.denoise ?? 0.55}`,
      )
      const r = await client.generate(wf, { onProgress: progress })
      const files = await downloadAll(client, r.images, imagesDir(), 'i2i')
      return { ok: true, prompt_id: r.promptId, files }
    } catch (e) {
      console.error('[comfyui] generate-i2i failed', e)
      return { ok: false, error: errMsg(e) }
    }
  })

  handleInvoke(comfyuiGenerateVideoT2V, async (payload) => {
    const model = payload.model ?? DEFAULT_VIDEO_MODEL
    const progress = progressEmitter(getWindow, 'video-t2v', {
      prompt: payload.prompt.slice(0, 60),
      model,
    })
    try {
      const client = getClient('video')
      const wf = buildVideoT2VWorkflow({ ...payload, model })
      await assertWorkflowRunnable(client, wf)
      console.log(`[comfyui] generate-video-t2v model=${model} endpoint=${client.endpoint}`)
      const r = await client.generate(wf, { onProgress: progress, maxWaitMs: 30 * 60_000 })
      const files = await downloadAll(client, r.images, videosDir(), 't2v')
      return { ok: true, prompt_id: r.promptId, files }
    } catch (e) {
      console.error('[comfyui] generate-video-t2v failed', e)
      return { ok: false, error: errMsg(e) }
    }
  })

  handleInvoke(comfyuiGenerateVideoI2V, async (payload) => {
    const progress = progressEmitter(getWindow, 'video-i2v', { input: payload.inputImage })
    try {
      const client = getClient('video')
      const wf = buildVideoI2VWorkflow(payload)
      await assertWorkflowRunnable(client, wf)
      console.log(
        `[comfyui] generate-video-i2v input=${payload.inputImage} length=${payload.length ?? 81}`,
      )
      const r = await client.generate(wf, { onProgress: progress, maxWaitMs: 30 * 60_000 })
      const files = await downloadAll(client, r.images, videosDir(), 'i2v')
      return { ok: true, prompt_id: r.promptId, files }
    } catch (e) {
      console.error('[comfyui] generate-video-i2v failed', e)
      return { ok: false, error: errMsg(e) }
    }
  })

  // ============ 旧 Phase 1（保留兼容） ============

  handleInvoke(comfyuiGenerateSticker, async (payload) => {
    const progress = progressEmitter(getWindow, 'sticker', { emotion: payload.emotion })
    try {
      const client = getClient('image')
      const wf = buildStickerWorkflow(payload)
      await assertWorkflowRunnable(client, wf)
      const r = await client.generate(wf, { onProgress: progress })
      const files = await downloadAll(client, r.images, stickersDir(), `sticker_${payload.emotion}`)
      return { ok: true, prompt_id: r.promptId, files }
    } catch (e) {
      return { ok: false, error: errMsg(e) }
    }
  })

  handleInvoke(comfyuiGenerateBackground, async (payload) => {
    const progress = progressEmitter(getWindow, 'background', { theme: payload.theme })
    try {
      const client = getClient('image')
      const wf = buildBackgroundWorkflow(payload)
      await assertWorkflowRunnable(client, wf)
      const r = await client.generate(wf, { onProgress: progress, maxWaitMs: 10 * 60_000 })
      const files = await downloadAll(client, r.images, backgroundsDir(), 'bg')
      return { ok: true, prompt_id: r.promptId, files }
    } catch (e) {
      return { ok: false, error: errMsg(e) }
    }
  })

  // ============ 历史 + 中断 ============

  handleInvoke(comfyuiListRecent, (kind) => {
    const k = kind ?? 'all'
    const out: Array<{ kind: string; path: string; mtime: number; size: number }> = []
    const dirs: Array<[string, string]> = []
    if (k === 'all' || k === 'sticker') dirs.push(['sticker', stickersDir()])
    if (k === 'all' || k === 'background') dirs.push(['background', backgroundsDir()])
    if (k === 'all' || k === 'image') dirs.push(['image', imagesDir()])
    if (k === 'all' || k === 'video') dirs.push(['video', videosDir()])
    for (const [tag, d] of dirs) {
      if (!existsSync(d)) continue
      for (const name of readdirSync(d)) {
        if (!/\.(png|jpg|jpeg|webp|gif|mp4|mov|webm)$/i.test(name)) continue
        const p = join(d, name)
        try {
          const st = statSync(p)
          out.push({ kind: tag, path: p, mtime: st.mtimeMs, size: st.size })
        } catch {
          /* ignore */
        }
      }
    }
    out.sort((a, b) => b.mtime - a.mtime)
    return out.slice(0, 80)
  })

  /**
   * 取消：图像 / 视频两个端点各试一次，只打断 LUVU 自己提交的 prompt。
   * 查不到自己的任务就什么都不发（端点可能和别的项目共用）。
   */
  handleInvoke(comfyuiCancel, async () => {
    const reasons: string[] = []
    for (const kind of ['image', 'video'] as const) {
      try {
        const r = await getClient(kind).cancelPrompt()
        if (r.ok) return { ok: true }
        reasons.push(`${kind}: ${r.reason ?? r.state}`)
      } catch (e) {
        reasons.push(`${kind}: ${errMsg(e)}`)
      }
    }
    return { ok: false, error: reasons.join('；') }
  })
}
