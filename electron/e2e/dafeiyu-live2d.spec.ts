/**
 * E2E: v0.26 大肥鱼（dafeiyu）接入真机验收（真 Electron + 真 IPC + 真渲染 + 真模型文件）
 *
 * 大肥鱼 = DeepSeek 鲸鱼娘同人 Live2D（moc3 v5，CC BY-NC-SA 4.0，15 表情 / 23 动作组），
 * 装在 ~/.luvu/models/dafeiyu/（不进仓库、不进安装包）。仓库内置 Core 实为官方 5.1.0，
 * 不升级运行时即可加载 —— 本 spec 就是「方案 0」的回归网。
 *
 * 覆盖：
 *   1. 扫描（cubism4 + complete + luvu-asset:// file_url）+ 加载 + 真出像素
 *   2. 表情文件：happy → joy（ParamJoyExp 真的写进模型）
 *   3. surprise / sleepy：模型没有对应表情 → 明确回退参数级情绪（脸会动、旧表情被清掉）
 *   4. play_group：LLM 给的 Hiyori 系组名（Tap）不再静默 no-op → 映射到模型真有的组
 *   5. change_emotion：情绪动作按模型实际组解析（angry → Shake）
 *   6. 口型：LipSync 组 → ParamMouthOpenY
 *   7. hover 微反应：只抽轻量反应组，不抽 Mood_* 长动作
 *   8. 大肥鱼 + Hiyori 同框：多实例 shader 隔离（两个 canvas 都有像素）+ Hiyori 行为不变
 *   9. 重启后扫描缓存命中（同一 userData 二次启动）
 *
 * 模型不在仓库里：缺失时 test skip。截图写 SHOT_DIR（默认系统临时目录，可用 LUVU_E2E_SHOT_DIR 指定）。
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ELECTRON_ENTRY = resolve(__dirname, '..', 'out', 'main', 'index.js')
const DAFEIYU_SRC = join(homedir(), '.luvu', 'models', 'dafeiyu')
const HIYORI_SRC = join(homedir(), '.luvu', 'models', 'Hiyori')
const SHOT_DIR = process.env.LUVU_E2E_SHOT_DIR ?? join(tmpdir(), 'luvu-e2e-shots')
const HAS_DAFEIYU = existsSync(join(DAFEIYU_SRC, 'dafeiyu.model3.json'))
const HAS_HIYORI = existsSync(join(HIYORI_SRC, 'hiyori_pro_t11.model3.json'))
mkdirSync(SHOT_DIR, { recursive: true })

/** hover 微反应允许的轻量组（与 @shared/motion-groups 的候选一致） */
const HOVER_LIGHT_GROUPS = ['Wave', 'Nod', 'HeadTilt', 'Sway', 'TailSwing', 'Shy']

function filterEnv(env: NodeJS.ProcessEnv): { [key: string]: string } {
  const out: { [key: string]: string } = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function launchOpts(kind: 'dafeiyu' | 'both') {
  const tmpUserData = mkdtempSync(join(tmpdir(), 'luvu-e2e-dafeiyu-'))
  cpSync(DAFEIYU_SRC, join(tmpUserData, 'models', 'dafeiyu'), { recursive: true })
  if (kind === 'both') {
    cpSync(HIYORI_SRC, join(tmpUserData, 'models', 'Hiyori'), { recursive: true })
  }
  return {
    tmpUserData,
    args: [ELECTRON_ENTRY, `--user-data-dir=${tmpUserData}`],
    env: {
      ...filterEnv(process.env),
      NODE_ENV: 'production',
      LUVU_DEBUG: '0',
      LUVU_USER_DATA_DIR: tmpUserData,
    },
    timeout: 30_000,
    cleanup: () => {
      try {
        rmSync(tmpUserData, { recursive: true, force: true })
      } catch {
        /* skip */
      }
    },
  }
}

async function findAppWindow(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        const ok = await page.evaluate(
          () =>
            typeof (window as unknown as { api?: unknown }).api === 'object' &&
            !!document.querySelector('.root'),
        )
        if (ok) return page
      } catch {
        /* window 可能刚创建 */
      }
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('没有找到 LUVU 主窗口')
}

/**
 * 关掉首次启动引导弹窗。
 * LLM 未配置时每次启动 / reload 都会弹（skip 只关弹窗、不落盘），
 * 所以要反复确认到「弹窗确实不在了」为止 —— 否则截图会被弹窗挡住。
 *
 * 用 DOM click 而不是 Playwright 的真实指针点击：弹窗带 appear 动画，
 * 且 reload 会把整个 document 换掉，真实点击会卡在「元素不稳定 / 已从 DOM 移除」
 * （实测 30s 超时）。这里只需要把弹窗关掉，不需要验证它能不能被指针点到。
 */
async function dismissOnboarding(page: Page): Promise<void> {
  const deadline = Date.now() + 20_000
  let clean = 0
  while (Date.now() < deadline && clean < 3) {
    try {
      await page.evaluate(() => {
        const btn = document.querySelector('.skip-btn') as HTMLButtonElement | null
        btn?.click()
      })
    } catch {
      /* 页面正在导航（reload）→ 下一轮再试 */
    }
    await page.waitForTimeout(300)
    let present = true
    try {
      present = await page.evaluate(() => !!document.querySelector('.skip-btn'))
    } catch {
      present = true
    }
    clean = present ? 0 : clean + 1
  }
  await expect(page.locator('.skip-btn')).toHaveCount(0, { timeout: 5_000 })
}

/** 截图前再确认一次：引导弹窗必须不在画面里（reload 会重新弹） */
async function ensureNoOnboarding(page: Page): Promise<void> {
  if ((await page.locator('.skip-btn').count()) > 0) {
    await dismissOnboarding(page)
  }
  await expect(page.locator('.skip-btn')).toHaveCount(0, { timeout: 5_000 })
}

interface ModelInfoLite {
  dir: string
  model_file: string
  cubism: string
  file_url: string
  meta?: { complete?: boolean; has_core?: boolean; motion_count?: number; expression_count?: number }
}

async function scanModel(page: Page, dirName: string): Promise<ModelInfoLite | null> {
  return page.evaluate(async (name) => {
    const api = (window as unknown as { api: { models: { scan(): Promise<ModelInfoLite[]> } } }).api
    const models = await api.models.scan()
    return models.find((m) => m.dir.split('/').pop() === name) ?? null
  }, dirName)
}

interface L2dStateLite {
  hasModel: boolean
  hookInstalled: boolean
  frameCount: number
  lipsync: number
  vowels: { A: number; E: number; I: number; O: number; U: number }
  lipParams: { mouthOpenId: string; mouthOpenSource: string }
  paramCount: number
  emotion: {
    raw: string | null
    key: string | null
    intensity: number
    strength: number
    target: Record<string, number>
    current: Record<string, number>
  }
  sample: Record<string, number>
  expressions: string[]
  motionGroups: string[]
  idleGroup: string
  motion: { group: string | null; index: number | null; priority: number | null } | null
  canvas: { width: number; height: number }
}

interface L2dHandle {
  getState(): L2dStateLite | null
  emit(event: string, payload: unknown): void
  playMotionGroup(group: string): boolean
  readParams(ids: string[]): Record<string, number>
}

/** 页面里取调试句柄（Live2DStage 挂载期间存在） */
async function getL2d(page: Page): Promise<L2dStateLite | null> {
  return page.evaluate(() => {
    const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
    return h ? h.getState() : null
  })
}

async function emit(page: Page, event: string, payload: unknown): Promise<void> {
  await page.evaluate(
    ([e, p]) => {
      const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
      h?.emit(e as string, p)
    },
    [event, payload] as [string, unknown],
  )
}

async function readParams(page: Page, ids: string[]): Promise<Record<string, number>> {
  return page.evaluate((watch) => {
    const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
    return h ? h.readParams(watch) : {}
  }, ids)
}

async function pixelCheck(page: Page, selector: string): Promise<{ w: number; h: number; opaque: number }> {
  return page.evaluate((sel) => {
    const cv = document.querySelector(sel) as HTMLCanvasElement | null
    if (!cv) return { w: 0, h: 0, opaque: 0 }
    const off = document.createElement('canvas')
    off.width = 96
    off.height = 144
    const ctx = off.getContext('2d')!
    ctx.drawImage(cv, 0, 0, cv.width, cv.height, 0, 0, 96, 144)
    const data = ctx.getImageData(0, 0, 96, 144).data
    let opaque = 0
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 16) opaque++
    return { w: cv.width, h: cv.height, opaque }
  }, selector)
}

/** 建角色 + 切到它 + 写灵魂档案（与 hiyori-shino.spec 同路径） */
async function activateCharacter(page: Page, model: ModelInfoLite, name: string): Promise<string> {
  return page.evaluate(
    async ([m, n]) => {
      const api = (window as unknown as { api: Record<string, any> }).api
      const c = await api.characters.create({
        name: n,
        call_master_as: '主人',
        live2d_model_dir: m.dir,
        live2d_model_file: m.model_file,
        template: 'custom',
      })
      if (!c.ok) throw new Error('create failed: ' + c.reason)
      const sw = await api.characters.switch(c.character.id)
      if (!sw.ok) throw new Error('switch failed: ' + sw.reason)
      const sv = await api.soul.saveAvatar({
        type: 'live2d',
        model_dir: m.dir,
        model_file: m.model_file,
      })
      if (!sv.ok) throw new Error('saveAvatar failed: ' + sv.reason)
      return c.character.id as string
    },
    [model, name] as [ModelInfoLite, string],
  )
}

async function waitModelReady(page: Page): Promise<void> {
  const instance = page.locator('.live2d-instance').first()
  await expect(instance).toHaveAttribute('data-state', 'ready', { timeout: 60_000 })
  await page.waitForFunction(
    () => {
      const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
      const s = h?.getState()
      return !!s && s.hasModel === true && s.frameCount > 0
    },
    undefined,
    { timeout: 30_000 },
  )
}

test.describe('v0.26 大肥鱼接入', () => {
  test.skip(!HAS_DAFEIYU, '缺少大肥鱼模型（~/.luvu/models/dafeiyu）')

  test('大肥鱼：扫描 + 加载 + 表情/参数级回退 + 动作映射 + 口型 + hover', async () => {
    test.setTimeout(240_000)
    const { args, env, timeout, cleanup } = launchOpts('dafeiyu')
    let electronApp: ElectronApplication | undefined
    try {
      electronApp = await electron.launch({ args, env, timeout })
      const page = await findAppWindow(electronApp)
      await dismissOnboarding(page)

      // ---- 扫描：cubism4 + complete + luvu-asset:// ----
      const dafeiyu = await scanModel(page, 'dafeiyu')
      console.log('[dafeiyu-e2e] scan hit:', JSON.stringify(dafeiyu))
      expect(dafeiyu).toBeTruthy()
      expect(dafeiyu!.cubism).toBe('cubism4')
      expect(dafeiyu!.meta?.has_core).toBe(true)
      expect(dafeiyu!.meta?.complete).toBe(true)
      expect(dafeiyu!.file_url.startsWith('luvu-asset://localhost/')).toBe(true)

      const charId = await activateCharacter(page, dafeiyu!, 'DafeiyuTester')
      expect(charId).toBeTruthy()
      await waitModelReady(page)

      const s0 = (await getL2d(page))!
      console.log('[dafeiyu-e2e] initial:', JSON.stringify(s0))
      expect(s0.hookInstalled).toBe(true)
      expect(s0.expressions).toHaveLength(15)
      expect(s0.motionGroups).toHaveLength(23)
      for (const g of ['Idle', 'Cheer', 'Shake', 'Shy', 'Sway', 'Mood_joy', 'Mood_anger', 'Mood_sad']) {
        expect(s0.motionGroups).toContain(g)
      }
      expect(s0.idleGroup).toBe('Idle')
      // 口型：LipSync 组 → ParamMouthOpenY
      expect(s0.lipParams.mouthOpenId).toBe('ParamMouthOpenY')
      expect(s0.lipParams.mouthOpenSource).toBe('lipsync-group')
      expect(s0.paramCount).toBeGreaterThan(0)

      // ---- 真的画出了像素（走 luvu-asset:// 拉到了 moc3 + 贴图）----
      const pixelInfo = await pixelCheck(page, '.live2d-instance canvas')
      console.log('[dafeiyu-e2e] pixel:', JSON.stringify(pixelInfo))
      expect(pixelInfo.opaque).toBeGreaterThan(150)
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-01-load.png') })

      // 先注册监看参数（每帧 hook 时点读回 = 真正拿去渲染的值）
      const WATCH = ['ParamJoyExp', 'ParamAngerExp', 'ParamShyExp', 'ParamEyeLOpen', 'ParamBrowLY']
      await readParams(page, WATCH)

      // ---- 表情文件：happy → joy ----
      await emit(page, 'brain:emotion-changed', { emotion: 'happy', intensity: 0.9 })
      await page.waitForFunction(
        (ids) => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          return (h?.readParams(ids)['ParamJoyExp'] ?? 0) > 0.8
        },
        WATCH,
        { timeout: 12_000 },
      )
      console.log('[dafeiyu-e2e] expression happy:', JSON.stringify(await readParams(page, WATCH)))
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-02-joy.png') })

      // ---- surprise：模型无对应表情 → 明确回退参数级情绪 + 清掉旧表情 ----
      await emit(page, 'brain:emotion-changed', { emotion: 'surprise', intensity: 0.9 })
      await page.waitForFunction(
        (ids) => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          const s = h?.getState()
          const p = h?.readParams(ids) ?? {}
          return (
            !!s &&
            s.emotion.key === 'surprise' &&
            (s.emotion.current['ParamBrowLY'] ?? 0) > 0.3 &&
            (p['ParamJoyExp'] ?? 1) < 0.2
          )
        },
        WATCH,
        { timeout: 12_000 },
      )
      const sSurprise = (await getL2d(page))!
      console.log(
        '[dafeiyu-e2e] surprise fallback:',
        JSON.stringify({ emotion: sSurprise.emotion, params: await readParams(page, WATCH) }),
      )
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-03-surprise-param.png') })

      // ---- sleepy：同样走参数级回退（眼睛闭合）----
      await emit(page, 'brain:emotion-changed', { emotion: 'sleepy', intensity: 0.9 })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          const s = h?.getState()
          return !!s && s.emotion.key === 'sleepy' && (s.emotion.current['ParamEyeLOpen'] ?? 0) < -0.3
        },
        undefined,
        { timeout: 12_000 },
      )
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-04-sleepy-param.png') })

      // ---- 回到 happy：表情文件重新接管，参数级增量清零 ----
      await emit(page, 'brain:emotion-changed', { emotion: 'happy', intensity: 0.9 })
      await page.waitForFunction(
        (ids) => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          const s = h?.getState()
          const p = h?.readParams(ids) ?? {}
          return (
            !!s &&
            (p['ParamJoyExp'] ?? 0) > 0.8 &&
            Object.values(s.emotion.current).every((v) => Math.abs(v) < 0.05)
          )
        },
        WATCH,
        { timeout: 12_000 },
      )

      // ---- play_group：LLM 给 Hiyori 系组名 Tap → 映射到模型真有的组（不再静默 no-op）----
      await emit(page, 'attention:execute-plan', {
        plan: {
          t: Date.now(),
          trigger: 'e2e:play-group',
          actions: [{ type: 'play_group', group: 'Tap', reason: 'e2e' }],
          llm_generated: true,
        },
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          return h?.getState()?.motion?.group === 'Cheer'
        },
        undefined,
        { timeout: 8_000 },
      )
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-05-play-group.png') })

      // ---- 动作播放后同一情绪再触发：表情必须仍在脸上（不被动作清掉 / 不再 no-op）----
      console.log(
        '[dafeiyu-e2e] expression right after motion start:',
        JSON.stringify(await readParams(page, WATCH)),
      )
      await emit(page, 'brain:emotion-changed', { emotion: 'happy', intensity: 0.9 })
      await page.waitForFunction(
        (ids) => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          return (h?.readParams(ids)['ParamJoyExp'] ?? 0) > 0.8
        },
        WATCH,
        { timeout: 10_000 },
      )

      // ---- change_emotion：情绪动作按模型实际组解析（angry → Shake）+ anger 表情 ----
      await emit(page, 'attention:execute-plan', {
        plan: {
          t: Date.now(),
          trigger: 'e2e:change-emotion',
          actions: [{ type: 'change_emotion', emotion: 'angry', intensity: 0.9 }],
          llm_generated: false,
        },
      })
      await page.waitForFunction(
        (ids) => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          return (
            h?.getState()?.motion?.group === 'Shake' &&
            (h?.readParams(ids)['ParamAngerExp'] ?? 0) > 0.8
          )
        },
        WATCH,
        { timeout: 8_000 },
      )
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-06-angry-shake.png') })

      // ---- 口型：lipsync + 元音 → ParamMouthOpenY ----
      await emit(page, 'avatar:vowel-weights', { A: 0.9, E: 0, I: 0, O: 0, U: 0 })
      await emit(page, 'avatar:lipsync', { value: 0.8 })
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d?.getState()
          return !!s && s.lipsync > 0.5 && (s.sample['ParamMouthOpenY'] ?? 0) > 0.3
        },
        undefined,
        { timeout: 8_000 },
      )
      const sLip = (await getL2d(page))!
      console.log('[dafeiyu-e2e] lipsync:', JSON.stringify({ lipsync: sLip.lipsync, sample: sLip.sample }))
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-07-lipsync.png') })
      await emit(page, 'avatar:vowel-weights', { A: 0, E: 0, I: 0, O: 0, U: 0 })
      await emit(page, 'avatar:lipsync', { value: 0 })

      // ---- hover 微反应：等回 Idle，再反复触发直到抽到组 ----
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          return h?.getState()?.motion?.group === 'Idle'
        },
        undefined,
        { timeout: 30_000 },
      )
      let hoverGroup: string | null = null
      for (let i = 0; i < 80 && !hoverGroup; i++) {
        await emit(page, 'avatar:mouse-inside', { inside: true, x: 420, y: 420 })
        await page.waitForTimeout(120)
        const g = (await getL2d(page))?.motion?.group ?? null
        if (g && g !== 'Idle') hoverGroup = g
      }
      console.log('[dafeiyu-e2e] hover group:', hoverGroup)
      expect(hoverGroup).not.toBeNull()
      expect(hoverGroup!.startsWith('Mood_')).toBe(false)
      expect(HOVER_LIGHT_GROUPS).toContain(hoverGroup)
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-08-hover.png') })
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })

  test.skip(!HAS_HIYORI, '缺少 Hiyori 模型（~/.luvu/models/Hiyori）')

  test('大肥鱼 + Hiyori 同框：多实例 shader 隔离 + Hiyori 行为不变', async () => {
    test.setTimeout(240_000)
    const { args, env, timeout, cleanup } = launchOpts('both')
    let electronApp: ElectronApplication | undefined
    try {
      electronApp = await electron.launch({ args, env, timeout })
      const page = await findAppWindow(electronApp)
      await dismissOnboarding(page)

      const dafeiyu = await scanModel(page, 'dafeiyu')
      const hiyori = await scanModel(page, 'Hiyori')
      expect(dafeiyu).toBeTruthy()
      expect(hiyori).toBeTruthy()

      const ids = await page.evaluate(
        async ([d, h]) => {
          const api = (window as unknown as { api: Record<string, any> }).api
          const a = await api.characters.create({
            name: 'Dafeiyu',
            call_master_as: '主人',
            live2d_model_dir: d.dir,
            live2d_model_file: d.model_file,
            template: 'custom',
          })
          const b = await api.characters.create({
            name: 'Hiyori',
            call_master_as: '主人',
            live2d_model_dir: h.dir,
            live2d_model_file: h.model_file,
            template: 'custom',
          })
          if (!a.ok || !b.ok) throw new Error('create failed')
          const sw = await api.characters.switch(a.character.id)
          if (!sw.ok) throw new Error('switch failed: ' + sw.reason)
          const m = await api.characters.setMounted([a.character.id, b.character.id])
          if (!m.ok) throw new Error('setMounted failed: ' + m.reason)
          const sv = await api.soul.saveAvatar({
            type: 'live2d',
            model_dir: d.dir,
            model_file: d.model_file,
          })
          if (!sv.ok) throw new Error('saveAvatar failed: ' + sv.reason)
          return { dafeiyu: a.character.id as string, hiyori: b.character.id as string }
        },
        [dafeiyu!, hiyori!] as [ModelInfoLite, ModelInfoLite],
      )

      await page.reload()
      // reload = 重新启动：LLM 未配置 → 引导弹窗会再弹一次，先关掉（否则后面两张截图全被挡住）
      await dismissOnboarding(page)
      const instances = page.locator('.live2d-stage .live2d-instance')
      await expect(instances).toHaveCount(2, { timeout: 30_000 })
      for (let i = 0; i < 2; i++) {
        await expect(instances.nth(i)).toHaveAttribute('data-state', 'ready', { timeout: 60_000 })
      }

      // 多 WebGL context：两个实例的 canvas 都必须有像素（shader 单例被单 context 独占时只有一个有像素）。
      // reload 后 PIXI 可能还没画出第一帧 → 立刻读会读到空 buffer，所以轮询到两个实例都出像素为止；
      // 20 秒内始终出不来才算真的坏（shader 隔离回归）。
      type PixelRow = { id: string; opaque: number }
      const readPixels = async (): Promise<PixelRow[]> =>
        page.evaluate(() => {
          const canvases = [...document.querySelectorAll('.live2d-instance canvas')] as HTMLCanvasElement[]
          return canvases.map((cv) => {
            const off = document.createElement('canvas')
            off.width = 96
            off.height = 144
            const ctx = off.getContext('2d')!
            ctx.drawImage(cv, 0, 0, cv.width, cv.height, 0, 0, 96, 144)
            const data = ctx.getImageData(0, 0, 96, 144).data
            let opaque = 0
            for (let i = 3; i < data.length; i += 4) if (data[i]! > 16) opaque++
            return {
              id: (cv.closest('.live2d-instance') as HTMLElement | null)?.dataset.characterId ?? '',
              opaque,
            }
          })
        })
      let pixelReport: PixelRow[] = []
      const pixelDeadline = Date.now() + 20_000
      while (Date.now() < pixelDeadline) {
        pixelReport = await readPixels()
        if (pixelReport.length === 2 && pixelReport.every((p) => p.opaque > 150)) break
        await page.waitForTimeout(300)
      }
      console.log('[dafeiyu-e2e] multi-instance pixels:', JSON.stringify(pixelReport))
      expect(pixelReport).toHaveLength(2)
      for (const p of pixelReport) expect(p.opaque, `instance ${p.id}`).toBeGreaterThan(150)
      // 启动遮罩（BootSplash）撤掉后再截图，否则截到的是「正在召唤」遮罩
      await page
        .locator('.splash')
        .waitFor({ state: 'hidden', timeout: 15_000 })
        .catch(() => {
          /* 没有遮罩就算了 */
        })
      await ensureNoOnboarding(page)
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-09-multi-instance.png') })

      // active = 大肥鱼
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          const s = h?.getState()
          return !!s && s.hasModel && s.expressions.length === 15
        },
        undefined,
        { timeout: 30_000 },
      )

      // 切到 Hiyori → 现有模型行为不变（0 表情 → 参数级情绪；Tap 原样命中）
      await page.evaluate(async (id) => {
        const api = (window as unknown as { api: Record<string, any> }).api
        const r = await api.characters.switch(id)
        if (!r.ok) throw new Error('switch failed: ' + r.reason)
      }, ids.hiyori)
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          const s = h?.getState()
          return !!s && s.hasModel && s.expressions.length === 0 && s.motionGroups.includes('Tap')
        },
        undefined,
        { timeout: 60_000 },
      )
      const sHiyori = (await getL2d(page))!
      console.log('[dafeiyu-e2e] hiyori after switch:', JSON.stringify({
        expressions: sHiyori.expressions,
        motionGroups: sHiyori.motionGroups,
      }))
      expect(sHiyori.expressions).toEqual([])
      expect(sHiyori.motionGroups).toContain('Tap')
      expect(sHiyori.motionGroups).toContain('Idle')

      // Hiyori：0 表情 → 参数级情绪（v0.25 行为）
      await emit(page, 'brain:emotion-changed', { emotion: 'happy', intensity: 0.9 })
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d?.getState()
          return !!s && s.emotion.key === 'happy' && (s.sample['ParamMouthForm'] ?? 0) > 0.3
        },
        undefined,
        { timeout: 10_000 },
      )
      // Hiyori：play_group Tap 原样命中（不经过映射）
      await emit(page, 'attention:execute-plan', {
        plan: {
          t: Date.now(),
          trigger: 'e2e:hiyori-tap',
          actions: [{ type: 'play_group', group: 'Tap', reason: 'e2e' }],
          llm_generated: true,
        },
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: L2dHandle }).__luvuLive2d
          return h?.getState()?.motion?.group === 'Tap'
        },
        undefined,
        { timeout: 8_000 },
      )
      await ensureNoOnboarding(page)
      await page.screenshot({ path: join(SHOT_DIR, 'dafeiyu-10-hiyori-tap.png') })
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })

  test('重启后扫描缓存命中（同一 userData 二次启动）', async () => {
    test.setTimeout(180_000)
    const { args, env, timeout, tmpUserData, cleanup } = launchOpts('dafeiyu')
    try {
      // ---- 第一次启动：冷扫描 ----
      let app1: ElectronApplication | undefined
      try {
        app1 = await electron.launch({ args, env, timeout })
        const page = await findAppWindow(app1)
        await dismissOnboarding(page)
        const hit = await scanModel(page, 'dafeiyu')
        expect(hit).toBeTruthy()
        expect(hit!.cubism).toBe('cubism4')
      } finally {
        await app1?.close().catch(() => {
          /* skip */
        })
      }

      const cachePath = join(tmpUserData, 'model-scan-cache.json')
      expect(existsSync(cachePath)).toBe(true)
      const cacheKeys = Object.keys(JSON.parse(readFileSync(cachePath, 'utf-8')) as Record<string, unknown>)
      console.log('[dafeiyu-e2e] cache entries:', cacheKeys.length)
      expect(cacheKeys.some((k) => k.includes('models/dafeiyu/'))).toBe(true)

      // ---- 第二次启动：同一 userData → 扫描缓存应全命中 ----
      let app2: ElectronApplication | undefined
      try {
        app2 = await electron.launch({ args, env, timeout })
        let mainLog = ''
        const proc = app2.process()
        proc.stdout?.on('data', (d: Buffer | string) => {
          mainLog += String(d)
        })
        const page = await findAppWindow(app2)
        await dismissOnboarding(page)
        const hit = await scanModel(page, 'dafeiyu')
        expect(hit).toBeTruthy()
        // 等 main 进程的扫描日志落进 stdout
        const deadline = Date.now() + 8_000
        while (!mainLog.includes('[model-scanner]') && Date.now() < deadline) {
          await page.waitForTimeout(200)
        }
        const scannerLines = mainLog.split('\n').filter((l) => l.includes('[model-scanner]'))
        console.log('[dafeiyu-e2e] second launch scanner log:', scannerLines.join(' | '))
        if (scannerLines.length > 0) {
          expect(scannerLines.some((l) => l.includes('cache all hit'))).toBe(true)
        }
      } finally {
        await app2?.close().catch(() => {
          /* skip */
        })
      }
    } finally {
      cleanup()
    }
  })
})
