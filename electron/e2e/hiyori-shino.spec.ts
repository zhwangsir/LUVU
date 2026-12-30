/**
 * E2E: v0.25 人物模型接入真机验收（真 Electron + 真 IPC + 真渲染）
 *
 * Hiyori（Live2D 官方样例桃瀬ひより，0 个表情文件）：
 *   1. 加载（v0.25 补回的 ~/.luvu/models 搜索路径 → <userData>/models/Hiyori）
 *   2. 待机 motion 自动播放 + Tap 点击动作（playMotionGroup，priority NORMAL）
 *   3. 口型：LipSync 组 → ParamMouthOpenY（lipsync-group 解析）+ 元音权重写入
 *   4. 参数级情绪：0 表情文件 → happy 写 ParamMouthForm/ParamEyeLSmile 等增量；neutral 淡出归零
 *
 * Shino（Sendagaya Shino，VRM 0.x，VRoid Studio 导出，CC0）：
 *   1. VRM 0.x 加载（version '0.x'；three-vrm v3 把 blendShapeMaster 归一化成 expressionManager）
 *   2. A/I/U/E/O 口型 → aa/ih/ou/ee/oh
 *   3. Joy/Angry/Sorrow/Fun 表情（0.x preset → 规范名 happy/angry/sad/relaxed）
 *   4. 视线跟随（鼠标 → LookAt yaw/pitch，反向符号翻转）
 *   5. SpringBone（springBoneManager.springBones 数量 > 0，vrm.update 每帧更新）
 *
 * 模型不在仓库里：缺失时对应 test skip。截图写 SHOT_DIR（默认系统临时目录，可用环境变量 LUVU_E2E_SHOT_DIR 指定）。
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ELECTRON_ENTRY = resolve(__dirname, '..', 'out', 'main', 'index.js')
const HIYORI_SRC = join(homedir(), '.luvu', 'models', 'Hiyori')
const SHINO_SRC = join(homedir(), '.luvu', 'vrm-models', 'Sendagaya_Shino.vrm')
// 截图目录：默认系统临时目录；需要留存证据时用环境变量 LUVU_E2E_SHOT_DIR 指定（不写死本机路径）
const SHOT_DIR = process.env.LUVU_E2E_SHOT_DIR ?? join(tmpdir(), 'luvu-e2e-shots')
const HAS_HIYORI = existsSync(join(HIYORI_SRC, 'hiyori_pro_t11.model3.json'))
const HAS_SHINO = existsSync(SHINO_SRC)
mkdirSync(SHOT_DIR, { recursive: true })

function filterEnv(env: NodeJS.ProcessEnv): { [key: string]: string } {
  const out: { [key: string]: string } = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function launchOpts(kind: 'live2d' | 'vrm') {
  const tmpUserData = mkdtempSync(join(tmpdir(), 'luvu-e2e-models-'))
  if (kind === 'live2d') {
    // v0.25 补回的搜索路径：<userDataDir>/models —— 把官方样例装进去模拟用户安装
    cpSync(HIYORI_SRC, join(tmpUserData, 'models', 'Hiyori'), { recursive: true })
  } else {
    const vrmDir = join(tmpUserData, 'vrm-models')
    mkdirSync(vrmDir, { recursive: true })
    cpSync(SHINO_SRC, join(vrmDir, 'Sendagaya_Shino.vrm'))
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
          () => typeof (window as unknown as { api?: unknown }).api === 'object' && !!document.querySelector('.root'),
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

async function dismissOnboarding(page: Page): Promise<void> {
  await page.waitForTimeout(600)
  const skip = page.locator('.skip-btn')
  if ((await skip.count()) > 0) {
    await skip.first().click()
    await page.waitForTimeout(200)
  }
}

interface ModelInfoLite {
  dir: string
  model_file: string
  cubism: string
}

async function findHiyori(page: Page): Promise<ModelInfoLite | null> {
  return page.evaluate(async () => {
    const api = (window as unknown as { api: { models: { scan(): Promise<ModelInfoLite[]> } } }).api
    const models = await api.models.scan()
    return models.find((m) => m.dir.split('/').pop() === 'Hiyori') ?? null
  })
}

interface L2dStateLite {
  hasModel: boolean
  hookInstalled: boolean
  frameCount: number
  lipsync: number
  vowels: { A: number; E: number; I: number; O: number; U: number }
  lipParams: {
    mouthOpenId: string
    mouthOpenSource: string
    mouthFormId: string
    mouthFormSource: string
    vowelIds: Record<string, string>
  }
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

async function getL2d(page: Page): Promise<L2dStateLite | null> {
  return page.evaluate(() => {
    const h = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d
    return h ? h.getState() : null
  })
}

interface VrmStateLite {
  loaded: boolean
  version: string
  expressionChannel: string
  expressions: Record<string, number>
  emotion: string
  intensity: number
  lipsync: number
  gaze: { targetX: number; targetY: number; x: number; y: number; yaw: number | null; pitch: number | null }
  springBone: { count: number } | null
  proceduralPose: boolean
  hasHeadBone: boolean
  canvas: { width: number; height: number }
}

async function getVrm(page: Page): Promise<VrmStateLite | null> {
  return page.evaluate(() => {
    const h = (window as unknown as { __luvuVrm?: { getState(): VrmStateLite | null } }).__luvuVrm
    return h ? h.getState() : null
  })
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

test.describe('v0.25 人物模型接入', () => {
  test.skip(!HAS_HIYORI, '缺少 Hiyori 模型（~/.luvu/models/Hiyori）')

  test('Hiyori：加载 + 待机/点击动作 + 口型 + 参数级情绪表情', async () => {
    test.setTimeout(150_000)
    const { args, env, timeout, cleanup } = launchOpts('live2d')
    let electronApp: ElectronApplication | undefined
    try {
      electronApp = await electron.launch({ args, env, timeout })
      const page = await findAppWindow(electronApp)
      await dismissOnboarding(page)

      // ---- 扫描应能找到 <userData>/models/Hiyori（v0.25 补回的搜索路径） ----
      const hiyori = await findHiyori(page)
      console.log('[hiyori-e2e] scan hit:', JSON.stringify(hiyori))
      expect(hiyori).toBeTruthy()
      expect(hiyori!.cubism).toBe('cubism4')

      // ---- 建角色 + 切换 + 写灵魂档案 ----
      const charId = await page.evaluate(async (h) => {
        const api = (window as unknown as { api: Record<string, any> }).api
        const c = await api.characters.create({
          name: 'HiyoriTester',
          call_master_as: '主人',
          live2d_model_dir: h.dir,
          live2d_model_file: h.model_file,
          template: 'custom',
        })
        if (!c.ok) throw new Error('create failed: ' + c.reason)
        const sw = await api.characters.switch(c.character.id)
        if (!sw.ok) throw new Error('switch failed: ' + sw.reason)
        const sv = await api.soul.saveAvatar({ type: 'live2d', model_dir: h.dir, model_file: h.model_file })
        if (!sv.ok) throw new Error('saveAvatar failed: ' + sv.reason)
        return c.character.id as string
      }, hiyori!)
      expect(charId).toBeTruthy()

      const instance = page.locator('.live2d-instance')
      await expect(instance).toHaveCount(1, { timeout: 15_000 })
      await expect(instance).toHaveAttribute('data-state', 'ready', { timeout: 45_000 })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d
          return !!h && h.getState()?.hasModel === true
        },
        undefined,
        { timeout: 30_000 },
      )

      // 第一帧 beforeModelUpdate 可能还没跑（rAF 时序）→ 先等 frameCount > 0
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d
          return (h?.getState()?.frameCount ?? 0) > 0
        },
        undefined,
        { timeout: 8_000 },
      )
      const s0 = (await getL2d(page))!
      console.log('[hiyori-e2e] initial:', JSON.stringify(s0))
      expect(s0.hookInstalled).toBe(true)
      expect(s0.frameCount).toBeGreaterThan(0)
      // 口型参数解析：Hiyori 的 LipSync 组 → ParamMouthOpenY（真实存在）
      expect(s0.lipParams.mouthOpenId).toBe('ParamMouthOpenY')
      expect(s0.lipParams.mouthOpenSource).toBe('lipsync-group')
      expect(s0.paramCount).toBeGreaterThan(0)
      // 0 个表情文件 → 参数级情绪的入场条件
      expect(s0.expressions).toEqual([])
      expect(s0.motionGroups).toContain('Idle')
      expect(s0.motionGroups).toContain('Tap')
      expect(s0.idleGroup).toBe('Idle')
      expect(s0.canvas.width).toBeGreaterThan(100)

      // ---- 真的画出了像素 ----
      const pixelInfo = await pixelCheck(page, '.live2d-instance canvas')
      console.log('[hiyori-e2e] pixel:', JSON.stringify(pixelInfo))
      expect(pixelInfo.w).toBeGreaterThan(0)
      expect(pixelInfo.opaque).toBeGreaterThan(150)

      // ---- 待机 motion 自动播放 ----
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d
          return h?.getState()?.motion?.group === 'Idle'
        },
        undefined,
        { timeout: 12_000 },
      )
      await page.screenshot({ path: join(SHOT_DIR, 'hiyori-01-idle.png') })

      // ---- 口型：元音 A + lipsync → ParamMouthOpenY 真实写入 ----
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuLive2d: { emit(e: string, p: unknown): void } }).__luvuLive2d
        h.emit('avatar:vowel-weights', { A: 0.9, E: 0, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0.8 })
      })
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d?.getState()
          return !!s && s.lipsync > 0.5 && s.vowels.A > 0.5 && (s.sample['ParamMouthOpenY'] ?? 0) > 0.3
        },
        undefined,
        { timeout: 6_000 },
      )
      const sLip = (await getL2d(page))!
      console.log('[hiyori-e2e] lipsync:', JSON.stringify({ lipsync: sLip.lipsync, vowels: sLip.vowels, sample: sLip.sample }))
      expect(sLip.sample['ParamMouthOpenY'] ?? 0).toBeGreaterThan(0.3)
      await page.screenshot({ path: join(SHOT_DIR, 'hiyori-02-lipsync.png') })
      // 停口型（给情绪一个干净的基线）
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuLive2d: { emit(e: string, p: unknown): void } }).__luvuLive2d
        h.emit('avatar:vowel-weights', { A: 0, E: 0, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0 })
      })

      // ---- 参数级情绪：happy → ParamMouthForm / ParamEyeLSmile 等增量 ----
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuLive2d: { emit(e: string, p: unknown): void } }).__luvuLive2d
        h.emit('brain:emotion-changed', { emotion: 'happy', intensity: 0.9 })
      })
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d?.getState()
          return (
            !!s &&
            s.emotion.key === 'happy' &&
            Object.values(s.emotion.current).some((v) => v !== 0) &&
            (s.sample['ParamMouthForm'] ?? 0) > 0.3
          )
        },
        undefined,
        { timeout: 8_000 },
      )
      const sEmo = (await getL2d(page))!
      console.log('[hiyori-e2e] emotion:', JSON.stringify({ emotion: sEmo.emotion, sample: sEmo.sample }))
      expect(sEmo.emotion.strength).toBeGreaterThan(0.8)
      await page.screenshot({ path: join(SHOT_DIR, 'hiyori-03-emotion.png') })

      // ---- neutral → 增量淡出归零 ----
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuLive2d: { emit(e: string, p: unknown): void } }).__luvuLive2d
        h.emit('brain:emotion-changed', { emotion: 'neutral', intensity: 0.5 })
      })
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d?.getState()
          return !!s && Object.values(s.emotion.current).every((v) => Math.abs(v) < 0.01)
        },
        undefined,
        { timeout: 8_000 },
      )

      // ---- 点击动作：Tap 组（priority NORMAL 打断 idle） ----
      const tapOk = await page.evaluate(() => {
        const h = (window as unknown as { __luvuLive2d: { playMotionGroup(g: string): boolean } }).__luvuLive2d
        return h.playMotionGroup('Tap')
      })
      expect(tapOk).toBe(true)
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuLive2d?: { getState(): L2dStateLite | null } }).__luvuLive2d
          return h?.getState()?.motion?.group === 'Tap'
        },
        undefined,
        { timeout: 4_000 },
      )
      await page.screenshot({ path: join(SHOT_DIR, 'hiyori-04-tap.png') })

      // ---- 设置页：模型署名（Live2D 官方样例数据版权 + Shino CC0 出处） ----
      await page.evaluate(() => {
        const stageEl = document.querySelector('.live2d-stage') as HTMLElement
        const r = stageEl.getBoundingClientRect()
        stageEl.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: r.width / 2,
            clientY: r.height / 2,
          }),
        )
      })
      await page.getByText('设置', { exact: true }).click()
      await page.getByRole('tab', { name: '立绘' }).click()
      await expect(page.getByRole('heading', { name: '模型署名 (Credits)' })).toBeVisible({ timeout: 8_000 })
      await expect(page.getByText('かにビーム')).toBeVisible()
      await expect(page.getByText('Sendagaya Shino')).toBeVisible()
      await expect(page.getByText('CC0')).toBeVisible()
      await page.screenshot({ path: join(SHOT_DIR, 'hiyori-05-credits.png') })
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })

  test.skip(!HAS_SHINO, '缺少 Shino VRM（~/.luvu/vrm-models/Sendagaya_Shino.vrm）')

  test('Shino：VRM 0.x 加载 + A/I/U/E/O 口型 + Joy/Angry/Sorrow/Fun 表情 + 视线跟随 + SpringBone', async () => {
    test.setTimeout(150_000)
    const { args, env, timeout, cleanup } = launchOpts('vrm')
    let electronApp: ElectronApplication | undefined
    try {
      electronApp = await electron.launch({ args, env, timeout })
      const page = await findAppWindow(electronApp)
      await dismissOnboarding(page)

      const charId = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        let active = await api.characters.active()
        if (!active) {
          const c = await api.characters.create({
            name: 'ShinoTester',
            call_master_as: '主人',
            live2d_model_dir: 'none-live2d',
            live2d_model_file: 'none.model3.json',
            template: 'custom',
          })
          if (!c.ok) throw new Error('create failed: ' + c.reason)
          const sw = await api.characters.switch(c.character.id)
          if (!sw.ok) throw new Error('switch failed: ' + sw.reason)
          active = c.character
        }
        return active.id as string
      })
      expect(charId).toBeTruthy()

      const saved = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        return api.soul.saveAvatar({ type: 'vrm', vrm_model_path: 'Sendagaya_Shino.vrm' })
      })
      expect(saved.ok).toBe(true)

      const instance = page.locator('.vrm-stage .vrm-instance')
      await expect(instance).toHaveCount(1, { timeout: 15_000 })
      await expect(instance).toHaveAttribute('data-state', 'ready', { timeout: 45_000 })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmStateLite | null } }).__luvuVrm
          return !!h && h.getState()?.loaded === true
        },
        undefined,
        { timeout: 30_000 },
      )

      const s0 = (await getVrm(page))!
      console.log('[shino-e2e] initial:', JSON.stringify(s0))
      expect(s0.version).toBe('0.x')
      // three-vrm v3 把 VRM 0.x 的 blendShapeMaster 归一化成 expressionManager（joy→happy 等）
      expect(s0.expressionChannel).toBe('expressionManager')
      expect(s0.hasHeadBone).toBe(true)
      expect(s0.proceduralPose).toBe(true)
      // SpringBone：VRoid 模型的头发/配饰弹性骨骼
      expect(s0.springBone).toBeTruthy()
      expect(s0.springBone!.count).toBeGreaterThan(0)
      expect(s0.canvas.width).toBeGreaterThan(100)

      const pixelInfo = await pixelCheck(page, '.vrm-instance canvas')
      console.log('[shino-e2e] pixel:', JSON.stringify(pixelInfo))
      expect(pixelInfo.opaque).toBeGreaterThan(150)
      await page.screenshot({ path: join(SHOT_DIR, 'shino-01-load.png') })

      // ---- 口型：A/I/U/E/O 五元音逐个 → aa/ih/ou/ee/oh ----
      const vowelExpr: Array<[string, string]> = [
        ['A', 'aa'],
        ['I', 'ih'],
        ['U', 'ou'],
        ['E', 'ee'],
        ['O', 'oh'],
      ]
      for (const [vowel, expr] of vowelExpr) {
        await page.evaluate(
          ([v, e]) => {
            const h = (window as unknown as { __luvuVrm: { emit(ev: string, p: unknown): void } }).__luvuVrm
            const weights = { A: 0, E: 0, I: 0, O: 0, U: 0 }
            ;(weights as Record<string, number>)[v] = 0.9
            h.emit('avatar:vowel-weights', weights)
            h.emit('avatar:lipsync', { value: 0.7 })
            void e
          },
          [vowel, expr] as [string, string],
        )
        await page.waitForFunction(
          (e) => {
            const h = (window as unknown as { __luvuVrm?: { getState(): VrmStateLite | null } }).__luvuVrm
            return (h?.getState()?.expressions[e] ?? 0) > 0.4
          },
          expr,
          { timeout: 6_000 },
        )
        console.log(`[shino-e2e] vowel ${vowel} → ${expr} ok`)
        if (vowel === 'A') await page.screenshot({ path: join(SHOT_DIR, 'shino-02-lipsync.png') })
      }
      // 停口型
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:vowel-weights', { A: 0, E: 0, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0 })
      })

      // ---- 表情：Joy/Angry/Sorrow/Fun（0.x preset → 规范名 happy/angry/sad/relaxed） ----
      const emotionExpr: Array<[string, string]> = [
        ['happy', 'happy'],
        ['angry', 'angry'],
        ['sad', 'sad'],
        ['relaxed', 'relaxed'],
      ]
      for (const [emo, expr] of emotionExpr) {
        await page.evaluate(
          ([e]) => {
            const h = (window as unknown as { __luvuVrm: { emit(ev: string, p: unknown): void } }).__luvuVrm
            h.emit('brain:emotion-changed', { emotion: e, intensity: 0.9 })
          },
          [emo] as [string],
        )
        await page.waitForFunction(
          (e) => {
            const h = (window as unknown as { __luvuVrm?: { getState(): VrmStateLite | null } }).__luvuVrm
            return (h?.getState()?.expressions[e] ?? 0) > 0.4
          },
          expr,
          { timeout: 8_000 },
        )
        console.log(`[shino-e2e] emotion ${emo} → ${expr} ok`)
        if (emo === 'happy') await page.screenshot({ path: join(SHOT_DIR, 'shino-03-expression.png') })
      }

      // ---- 视线跟随：暂停真实 cursor poll，合成鼠标事件验证链路 ----
      await page.evaluate(async () => {
        const api = (window as unknown as { api: { cursor: { pollStop(): Promise<void> } } }).api
        await api.cursor.pollStop()
      })
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:mouse-inside', { inside: true, x: window.innerWidth * 0.92, y: window.innerHeight * 0.08 })
      })
      await page.waitForFunction(
        () => {
          const g = (window as unknown as { __luvuVrm?: { getState(): VrmStateLite | null } }).__luvuVrm?.getState()?.gaze
          return !!g && g.x > 0.4 && g.y > 0.3
        },
        undefined,
        { timeout: 6_000 },
      )
      await page.waitForTimeout(500)
      const gazeRightUp = (await getVrm(page))!.gaze
      await page.screenshot({ path: join(SHOT_DIR, 'shino-04-gaze.png') })
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:mouse-inside', { inside: true, x: window.innerWidth * 0.08, y: window.innerHeight * 0.92 })
      })
      await page.waitForFunction(
        () => {
          const g = (window as unknown as { __luvuVrm?: { getState(): VrmStateLite | null } }).__luvuVrm?.getState()?.gaze
          return !!g && g.x < -0.4 && g.y < -0.3
        },
        undefined,
        { timeout: 6_000 },
      )
      const gazeLeftDown = (await getVrm(page))!.gaze
      console.log('[shino-e2e] gaze:', JSON.stringify({ rightUp: gazeRightUp, leftDown: gazeLeftDown }))
      expect(gazeRightUp.yaw).not.toBeNull()
      expect(gazeRightUp.pitch).not.toBeNull()
      expect(Math.abs(gazeRightUp.yaw ?? 0)).toBeGreaterThan(3)
      expect((gazeRightUp.yaw ?? 0) * (gazeLeftDown.yaw ?? 0)).toBeLessThan(0)
      await page.evaluate(async () => {
        const api = (window as unknown as { api: { cursor: { pollStart(): Promise<void> } } }).api
        await api.cursor.pollStart()
      })

      // ---- SpringBone 在跑：proceduralPose + vrm.update 每帧（count 已在上面断言） ----
      const sEnd = (await getVrm(page))!
      expect(sEnd.proceduralPose).toBe(true)
      expect(sEnd.springBone!.count).toBeGreaterThan(0)
      console.log('[shino-e2e] springBone:', JSON.stringify(sEnd.springBone))
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })
})
