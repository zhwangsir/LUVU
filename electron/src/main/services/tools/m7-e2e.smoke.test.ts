/**
 * M7 创造能力 — 真实端到端 smoke test（**默认配置** + LUVU 自己的代码路径）
 *
 *   SMOKE_TEST=1 pnpm -F luvu-electron test --run m7-e2e.smoke
 *
 * 默认 skip。开启时:
 *   - 用 loadConfig() 的**默认端点**(不要求 ~/.luvu/config.json 里配过 comfyui_endpoint)
 *   - 走 LUVU 自己的 getSharedComfyClient + workflows + preflight(不 mock ComfyClient)
 *   - 真出图 / 真出片 + 真下载落盘 + 文件头校验
 *
 * 可选 env:
 *   SMOKE_OUT_DIR          产物落盘目录(默认 os.tmpdir()/luvu-smoke-<ts>)
 *   SMOKE_ENDPOINT         覆盖图像端点
 *   SMOKE_VIDEO_ENDPOINT   覆盖视频端点
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// paths.ts 顶层 import { app } from 'electron' —— vitest node 环境给个最小 stub
// (本 smoke 不落 ~/.luvu,只读默认配置 + 真调 ComfyUI)
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0-smoke' },
}))

const SHOULD_RUN = process.env.SMOKE_TEST === '1'
const OUT_DIR = process.env.SMOKE_OUT_DIR?.trim() || join(tmpdir(), 'luvu-smoke-' + Date.now())

function isPng(buf: Buffer): boolean {
  return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
}

/** mp4 文件头:bytes 4..7 === 'ftyp' */
function isMp4(buf: Buffer): boolean {
  return buf.subarray(4, 8).toString('latin1') === 'ftyp'
}

describe.skipIf(!SHOULD_RUN)('M7 真出图 / 真出片 e2e smoke（默认配置）', () => {
  it('默认图像端点 + 默认模型:真出一张图(preflight → submit → 下载 → PNG 头校验)', async () => {
    const { loadConfig } = await import('../config-store')
    const { getSharedComfyClient, resolveComfyEndpoint } = await import('../comfyui/client')
    const { assertWorkflowRunnable } = await import('../comfyui/preflight')
    const { buildImageWorkflow, DEFAULT_IMAGE_MODEL } = await import('../comfyui/workflows')

    const cfg = loadConfig()
    const endpoint = process.env.SMOKE_ENDPOINT?.trim() || resolveComfyEndpoint(cfg, 'image')
    const client = getSharedComfyClient('image')
    expect(client.endpoint).toBe(endpoint)

    const stat = await client.status()
    expect(stat.ok).toBe(true)

    const wf = buildImageWorkflow({
      prompt: 'a red sports car on a sunny beach, aerial view, cinematic',
      checkpoint: DEFAULT_IMAGE_MODEL,
      seed: 20261230,
      filenamePrefix: 'luvu_smoke_t2i',
    })
    await assertWorkflowRunnable(client, wf)

    const t0 = Date.now()
    const result = await client.generate(wf, {
      maxWaitMs: 10 * 60_000,
      onProgress: (state) => console.log('[m7-e2e][t2i] state=' + state),
    })
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1)
    expect(result.images.length).toBeGreaterThanOrEqual(1)
    const first = result.images[0]!
    expect(first.filename).toMatch(/\.(png|jpg|webp)$/i)

    mkdirSync(OUT_DIR, { recursive: true })
    const dest = join(OUT_DIR, 'smoke_t2i_' + Date.now() + '_' + first.filename)
    await client.downloadImage(first.filename, first.subfolder, first.type, dest)

    expect(existsSync(dest)).toBe(true)
    const fileStat = statSync(dest)
    expect(fileStat.size).toBeGreaterThan(1024)
    expect(isPng(readFileSync(dest))).toBe(true)

    console.log(
      '[m7-e2e][t2i] OK endpoint=' +
        endpoint +
        ' model=' +
        DEFAULT_IMAGE_MODEL +
        ' prompt_id=' +
        result.promptId +
        ' ' +
        elapsed +
        's -> ' +
        dest +
        ' (' +
        (fileStat.size / 1024).toFixed(1) +
        ' KB)',
    )
  }, 900_000)

  it('默认图像端点:sticker 工具同款 workflow 真出图(builtin creative_generate_sticker 路径)', async () => {
    const { loadConfig } = await import('../config-store')
    const { getSharedComfyClient, resolveComfyEndpoint } = await import('../comfyui/client')
    const { assertWorkflowRunnable } = await import('../comfyui/preflight')
    const { buildStickerWorkflow } = await import('../comfyui/workflows')

    const cfg = loadConfig()
    const endpoint = process.env.SMOKE_ENDPOINT?.trim() || resolveComfyEndpoint(cfg, 'image')
    const client = getSharedComfyClient('image')

    const wf = buildStickerWorkflow({ emotion: 'happy', extraPrompt: 'm7 smoke test', seed: 20261231 })
    await assertWorkflowRunnable(client, wf)

    const t0 = Date.now()
    const result = await client.generate(wf, { maxWaitMs: 10 * 60_000 })
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1)
    const first = result.images[0]!
    mkdirSync(OUT_DIR, { recursive: true })
    const dest = join(OUT_DIR, 'smoke_sticker_' + Date.now() + '_' + first.filename)
    await client.downloadImage(first.filename, first.subfolder, first.type, dest)

    expect(isPng(readFileSync(dest))).toBe(true)
    console.log(
      '[m7-e2e][sticker] OK endpoint=' +
        endpoint +
        ' prompt_id=' +
        result.promptId +
        ' ' +
        elapsed +
        's -> ' +
        dest,
    )
  }, 900_000)

  it('默认视频端点 + 默认本地模型:真出一段片(无任何 *Api 云端付费节点)', async () => {
    const { loadConfig } = await import('../config-store')
    const { getSharedComfyClient, resolveComfyEndpoint } = await import('../comfyui/client')
    const { assertWorkflowRunnable } = await import('../comfyui/preflight')
    const { buildVideoT2VWorkflow, DEFAULT_VIDEO_MODEL } = await import('../comfyui/workflows')

    const cfg = loadConfig()
    const endpoint = process.env.SMOKE_VIDEO_ENDPOINT?.trim() || resolveComfyEndpoint(cfg, 'video')
    const client = getSharedComfyClient('video')
    expect(client.endpoint).toBe(endpoint)

    const stat = await client.status()
    expect(stat.ok).toBe(true)

    const wf = buildVideoT2VWorkflow({
      prompt: 'a red sports car driving along a sunny beach, aerial view, cinematic',
      model: DEFAULT_VIDEO_MODEL,
      ratio: '16:9',
      duration: 2,
      seed: 7,
      filenamePrefix: 'video/luvu_smoke_t2v',
    })
    // 出片链路不允许出现任何云端 API 节点
    for (const n of Object.values(wf)) {
      expect((n as { class_type: string }).class_type).not.toMatch(/Api$/)
    }
    await assertWorkflowRunnable(client, wf)

    const t0 = Date.now()
    const result = await client.generate(wf, {
      maxWaitMs: 30 * 60_000,
      onProgress: (state) => console.log('[m7-e2e][t2v] state=' + state),
    })
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1)
    expect(result.images.length).toBeGreaterThanOrEqual(1)
    const first = result.images[0]!
    expect(first.filename).toMatch(/\.(mp4|webm|mov)$/i)

    mkdirSync(OUT_DIR, { recursive: true })
    const dest = join(OUT_DIR, 'smoke_t2v_' + Date.now() + '_' + first.filename)
    await client.downloadImage(first.filename, first.subfolder, first.type, dest)

    expect(existsSync(dest)).toBe(true)
    const fileStat = statSync(dest)
    expect(fileStat.size).toBeGreaterThan(1024)
    expect(isMp4(readFileSync(dest))).toBe(true)

    console.log(
      '[m7-e2e][t2v] OK endpoint=' +
        endpoint +
        ' model=' +
        DEFAULT_VIDEO_MODEL +
        ' prompt_id=' +
        result.promptId +
        ' ' +
        elapsed +
        's -> ' +
        dest +
        ' (' +
        (fileStat.size / 1024 / 1024).toFixed(2) +
        ' MB)',
    )
  }, 2_400_000)
})
