/**
 * E2E: v0.24 VRM 3D 舞台真机验收（真 Electron + 真 IPC + 真 three-vrm 渲染）
 *
 * 覆盖完成标准：
 *  1. 加载并显示 VRM 模型（three-vrm 自带 MIT 示例 VRM1_Constraint_Twist_Sample.vrm，本地 .fixtures，不入库）
 *  2. 说话口型：wlipsync 五元音 → aa/ih/ou/ee/oh 经过 VRMExpressionManager 真正写入
 *  3. 情绪表情：happy/angry → happy/angry 权重变化，neutral 清空
 *  4. 视线跟随：鼠标信号 → gaze 目标 + VRMLookAt yaw/pitch 变化
 *  5. 程序化动作：手势 / plan-executor change_emotion 动作
 *  6. 同一灵魂 2D ↔ 3D 切换（右键菜单真实点击）+ 设置界面 3D 入口
 *  7. 缺模型：明确提示卡片 + 一键去设置 / 切回 2D（不白屏）
 *
 * 示例 VRM 不在仓库里：缺失时整组 skip（本地运行前把 three-vrm 的示例 VRM 放到
 * electron/e2e/.fixtures/VRM1_Constraint_Twist_Sample.vrm，见 scripts/fetch-vrm-sample.mjs）。
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ELECTRON_ENTRY = resolve(__dirname, '..', 'out', 'main', 'index.js')
const SAMPLE_VRM = resolve(__dirname, '.fixtures', 'VRM1_Constraint_Twist_Sample.vrm')
const HAS_SAMPLE = existsSync(SAMPLE_VRM)

function filterEnv(env: NodeJS.ProcessEnv): { [key: string]: string } {
  const out: { [key: string]: string } = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function launchOpts(): {
  tmpUserData: string
  args: string[]
  env: { [key: string]: string }
  timeout: number
  cleanup: () => void
} {
  const tmpUserData = mkdtempSync(join(tmpdir(), 'luvu-e2e-vrm-'))
  // 准备 VRM 模型库：复制 three-vrm 示例模型到 <tmp>/vrm-models/sample.vrm
  const vrmDir = join(tmpUserData, 'vrm-models')
  mkdirSync(vrmDir, { recursive: true })
  copyFileSync(SAMPLE_VRM, join(vrmDir, 'sample.vrm'))
  return {
    tmpUserData,
    args: [ELECTRON_ENTRY, `--user-data-dir=${tmpUserData}`],
    env: {
      ...filterEnv(process.env),
      NODE_ENV: 'production',
      LUVU_DEBUG: '0',
      // v0.24: 显式隔离数据目录 —— 不读写真实 ~/.luvu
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

/** 关掉首启 OnboardingDialog（新 userData 没有 LLM 配置会自动弹出），避免挡住舞台右键菜单 */
async function dismissOnboarding(page: Page): Promise<void> {
  await page.waitForTimeout(600)
  const skip = page.locator('.skip-btn')
  if ((await skip.count()) > 0) {
    await skip.first().click()
    await page.waitForTimeout(200)
  }
}

interface VrmDebugStateLite {
  loaded: boolean
  version: string
  expressionChannel: string
  expressions: Record<string, number>
  managerExpressions: Record<string, number | null>
  emotion: string
  intensity: number
  lipsync: number
  gaze: { targetX: number; targetY: number; x: number; y: number; yaw: number | null; pitch: number | null }
  gesture: string | null
  animations: string[]
  activeAnimation: string | null
  scaleHint: number
  offset: { x: number; y: number }
  canvas: { width: number; height: number }
  proceduralPose: boolean
  hasHeadBone: boolean
}

async function getVrmState(page: Page): Promise<VrmDebugStateLite | null> {
  return page.evaluate(() => {
    const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
    return h ? h.getState() : null
  })
}

test.describe('v0.24 VRM 3D 舞台', () => {
  test.skip(!HAS_SAMPLE, '缺少 three-vrm 示例 VRM（electron/e2e/.fixtures/VRM1_Constraint_Twist_Sample.vrm）')

  test('加载 VRM + 口型 + 表情 + 视线跟随 + 程序化动作 + 缺模型明确提示', async () => {
    const { args, env, timeout, cleanup } = launchOpts()
    let electronApp: ElectronApplication | undefined
    try {
      electronApp = await electron.launch({ args, env, timeout })
      const page = await findAppWindow(electronApp)
      await dismissOnboarding(page)

      // ---- 建一个角色并设为 active（全新 userData 没有默认角色） ----
      const charId = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        let active = await api.characters.active()
        if (!active) {
          const c = await api.characters.create({
            name: 'VrmTester',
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

      // 初始是 Live2D 舞台（灵魂档案缺省 type=live2d）
      await expect(page.locator('.live2d-stage')).toHaveCount(1, { timeout: 15_000 })
      await expect(page.locator('.vrm-stage')).toHaveCount(0)

      // ---- 切到 3D VRM（同一灵魂：只改 avatar.type / vrm_model_path） ----
      const saved = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        return api.soul.saveAvatar({ type: 'vrm', vrm_model_path: 'sample.vrm' })
      })
      expect(saved.ok).toBe(true)

      const instance = page.locator('.vrm-stage .vrm-instance')
      await expect(instance).toHaveCount(1, { timeout: 15_000 })
      await expect(instance).toHaveAttribute('data-state', 'ready', { timeout: 40_000 })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          return !!h && h.getState()?.loaded === true
        },
        undefined,
        { timeout: 30_000 },
      )

      const s0 = (await getVrmState(page))!
      console.log('[vrm-e2e] initial state:', JSON.stringify(s0))
      expect(s0.loaded).toBe(true)
      expect(s0.version).toBe('1.0')
      expect(s0.expressionChannel).toBe('expressionManager')
      expect(s0.hasHeadBone).toBe(true)
      expect(s0.proceduralPose).toBe(true)
      expect(s0.canvas.width).toBeGreaterThan(100)

      // ---- 真的画出了像素（不是白屏/透明画布） ----
      const pixelInfo = await page.evaluate(() => {
        const cv = document.querySelector('.vrm-instance canvas') as HTMLCanvasElement | null
        if (!cv) return { w: 0, h: 0, opaque: 0, total: 0 }
        const off = document.createElement('canvas')
        off.width = 96
        off.height = 144
        const ctx = off.getContext('2d')!
        ctx.drawImage(cv, 0, 0, cv.width, cv.height, 0, 0, 96, 144)
        const data = ctx.getImageData(0, 0, 96, 144).data
        let opaque = 0
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 16) opaque++
        return { w: cv.width, h: cv.height, opaque, total: 96 * 144 }
      })
      console.log('[vrm-e2e] pixel info:', JSON.stringify(pixelInfo))
      expect(pixelInfo.w).toBeGreaterThan(0)
      expect(pixelInfo.h).toBeGreaterThan(0)
      expect(pixelInfo.opaque).toBeGreaterThan(150)

      // ---- 对话气泡跟随 3D 形象头顶（avatar:head-pos 已由 VRMInstance 广播） ----
      await page.waitForTimeout(400)
      const bubbleTop = await page.locator('.bubble').first().evaluate((el) => (el as HTMLElement).style.top)
      console.log('[vrm-e2e] bubble top:', bubbleTop)
      expect(bubbleTop).toMatch(/^\d+(\.\d+)?px$/)

      // ---- 表情：happy → happy 权重上升（经 VRMExpressionManager 读回） ----
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('brain:emotion-changed', { emotion: 'happy', intensity: 0.9 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          return (h?.getState()?.managerExpressions?.happy ?? 0) > 0.5
        },
        undefined,
        { timeout: 8000 },
      )
      const happy = (await getVrmState(page))!
      console.log('[vrm-e2e] after happy:', JSON.stringify({ emotion: happy.emotion, mgr: happy.managerExpressions, gesture: happy.gesture }))
      expect(happy.emotion).toBe('happy')
      expect(happy.managerExpressions.happy).toBeGreaterThan(0.5)
      expect(happy.expressions.relaxed ?? 0).toBeGreaterThan(0.05)
      // 情绪触发程序化小动作（happy → happy_bounce）
      expect(happy.gesture).toBe('happy_bounce')

      // 换情绪 angry → angry 上升、happy 退场
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('brain:emotion-changed', { emotion: 'angry', intensity: 0.8 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          const s = h?.getState()
          return !!s && (s.managerExpressions.angry ?? 0) > 0.4 && (s.managerExpressions.happy ?? 1) < 0.1
        },
        undefined,
        { timeout: 8000 },
      )
      const angry = (await getVrmState(page))!
      expect(angry.managerExpressions.angry).toBeGreaterThan(0.4)
      expect(angry.managerExpressions.happy ?? 0).toBeLessThan(0.1)

      // neutral → 清空情绪表情
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('brain:emotion-changed', { emotion: 'neutral', intensity: 0.5 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          const s = h?.getState()
          return !!s && (s.managerExpressions.angry ?? 1) < 0.05 && (s.managerExpressions.happy ?? 1) < 0.05
        },
        undefined,
        { timeout: 8000 },
      )

      // ---- 口型：说 A → aa 张开；说 O → oh 张开且 aa 回落；停 → 全闭嘴 ----
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:vowel-weights', { A: 0.9, E: 0, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0.7 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          return (h?.getState()?.managerExpressions?.aa ?? 0) > 0.4
        },
        undefined,
        { timeout: 5000 },
      )
      const mouthA = (await getVrmState(page))!
      console.log('[vrm-e2e] mouth A:', JSON.stringify({ mgr: mouthA.managerExpressions, expr: mouthA.expressions }))
      expect(mouthA.managerExpressions.aa).toBeGreaterThan(0.4)
      expect(mouthA.managerExpressions.oh ?? 0).toBeLessThan(0.05)

      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:vowel-weights', { A: 0, E: 0, I: 0, O: 0.9, U: 0 })
        h.emit('avatar:lipsync', { value: 0.65 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          const s = h?.getState()
          return !!s && (s.managerExpressions.oh ?? 0) > 0.35 && (s.managerExpressions.aa ?? 1) < 0.2
        },
        undefined,
        { timeout: 6000 },
      )

      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:vowel-weights', { A: 0, E: 0, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          const m = h?.getState()?.managerExpressions ?? {}
          return ['aa', 'ih', 'ou', 'ee', 'oh'].every((k) => (m[k] ?? 1) < 0.05)
        },
        undefined,
        { timeout: 6000 },
      )

      // 降级口型：mouthOpen > 0 但五元音全 0 → aa 兜底（保证说话时嘴会动）
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:lipsync', { value: 0.5 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          return (h?.getState()?.managerExpressions?.aa ?? 0) > 0.25
        },
        undefined,
        { timeout: 5000 },
      )
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:lipsync', { value: 0 })
      })

      // ---- 视线跟随：鼠标移到右上 → gaze/指针目标为正 + LookAt yaw/pitch 实际偏移 ----
      // 说明：真实主进程 cursor poll（50ms）会持续用 OS 光标位置广播 avatar:mouse-inside；
      // 为了在测试里稳定模拟"鼠标移到右上/左下"，先暂停 poll，发合成光标事件验证链路，测完恢复。
      const gazeBefore = (await getVrmState(page))!.gaze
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
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          const g = h?.getState()?.gaze
          return !!g && g.x > 0.4 && g.y > 0.3
        },
        undefined,
        { timeout: 6000 },
      )
      await page.waitForTimeout(500)
      const gazeRightUp = (await getVrmState(page))!.gaze
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:mouse-inside', { inside: true, x: window.innerWidth * 0.08, y: window.innerHeight * 0.92 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          const g = h?.getState()?.gaze
          return !!g && g.x < -0.4 && g.y < -0.3
        },
        undefined,
        { timeout: 6000 },
      )
      await page.waitForTimeout(500)
      const gazeLeftDown = (await getVrmState(page))!.gaze
      console.log('[vrm-e2e] gaze:', JSON.stringify({ before: gazeBefore, rightUp: gazeRightUp, leftDown: gazeLeftDown }))
      expect(gazeRightUp.yaw).not.toBeNull()
      expect(gazeRightUp.pitch).not.toBeNull()
      expect(Math.abs(gazeRightUp.yaw ?? 0)).toBeGreaterThan(3)
      expect(Math.abs(gazeRightUp.pitch ?? 0)).toBeGreaterThan(2)
      // 反向鼠标 → yaw/pitch 符号翻转（真的跟随光标方向）
      expect((gazeRightUp.yaw ?? 0) * (gazeLeftDown.yaw ?? 0)).toBeLessThan(0)
      expect((gazeRightUp.pitch ?? 0) * (gazeLeftDown.pitch ?? 0)).toBeLessThan(0)
      // 恢复真实主进程 cursor poll
      await page.evaluate(async () => {
        const api = (window as unknown as { api: { cursor: { pollStart(): Promise<void> } } }).api
        await api.cursor.pollStart()
      })

      // ---- 程序化动作 / 模板 / 未知名字 ----
      const gestureResult = await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { playGesture(n: string): boolean; getState(): VrmDebugStateLite | null } }).__luvuVrm
        return { wave: h.playGesture('wave'), bogus: h.playGesture('does_not_exist'), state: h.getState()?.gesture }
      })
      expect(gestureResult.wave).toBe(true)
      expect(gestureResult.bogus).toBe(false)
      expect(gestureResult.state).toBe('wave')

      // plan-executor 链路：change_emotion → 表情 + 对应动作（surprise → surprise_jump）
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('attention:execute-plan', {
          plan: {
            t: Date.now(),
            trigger: 'vrm-e2e',
            actions: [{ type: 'change_emotion', emotion: 'surprise', intensity: 0.8 }],
            reasoning: 'e2e',
            llm_generated: false,
          },
        })
      })
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm?.getState()
          return !!s && s.emotion === 'surprise' && (s.managerExpressions.surprised ?? 0) > 0.4 && s.gesture === 'surprise_jump'
        },
        undefined,
        { timeout: 8000 },
      )
      const surprise = (await getVrmState(page))!
      expect(surprise.managerExpressions.surprised).toBeGreaterThan(0.4)

      // ---- 缩放 / 拖动（与 Live2D 同一组 bus 通道） ----
      const beforeMove = (await getVrmState(page))!
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:zoom', { delta: 0.2 })
        h.emit('avatar:move', { dx: 40, dy: -20 })
      })
      await page.waitForTimeout(150)
      const afterMove = (await getVrmState(page))!
      expect(afterMove.scaleHint).toBeGreaterThan(beforeMove.scaleHint + 0.1)
      expect(afterMove.offset.x).toBeGreaterThan(beforeMove.offset.x + 20)
      expect(afterMove.offset.y).toBeLessThan(beforeMove.offset.y - 10)
      // 复原
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:zoom', { delta: 0, reset: true })
      })

      // ---- 缺模型：明确提示卡片（不白屏）+ 一键操作按钮 ----
      await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        await api.soul.saveAvatar({ type: 'vrm', vrm_model_path: '' })
      })
      const errEmpty = page.locator('.vrm-instance[data-state="error"]')
      await expect(errEmpty).toHaveAttribute('data-vrm-code', 'empty', { timeout: 10_000 })
      await expect(page.locator('.vrm-error-card')).toContainText('还没有选择 3D 模型')
      await expect(page.locator('.vrm-error-card .vrm-btn.primary')).toHaveText('去设置选择模型')
      await expect(page.locator('.vrm-error-card .vrm-btn:not(.primary)')).toHaveText('切回 2D 形象')

      await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        await api.soul.saveAvatar({ type: 'vrm', vrm_model_path: 'missing.vrm' })
      })
      await expect(errEmpty).toHaveAttribute('data-vrm-code', 'not_found', { timeout: 10_000 })
      await expect(page.locator('.vrm-error-card')).toContainText('找不到 3D 模型文件')
      await expect(page.locator('.vrm-error-card')).toContainText('missing.vrm')

      // 路径穿越 / 非 vrm 由主进程 IPC 明确拒绝
      const badResolve = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        return {
          traversal: await api.vrm.resolve('../escape.vrm'),
          badExt: await api.vrm.resolve('not-a-vrm.txt'),
        }
      })
      expect(badResolve.traversal.ok).toBe(false)
      expect(badResolve.traversal.code).toBe('invalid_path')
      expect(badResolve.badExt.ok).toBe(false)
      expect(['not_found', 'bad_ext']).toContain(badResolve.badExt.code)

      // 选回有效模型 → 自动恢复渲染（不白屏）
      await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        await api.soul.saveAvatar({ type: 'vrm', vrm_model_path: 'sample.vrm' })
      })
      await expect(instance).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })

  test('同一灵魂 2D ↔ 3D 切换（右键菜单）+ 设置界面 3D 入口', async () => {
    const { args, env, timeout, cleanup } = launchOpts()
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
            name: 'SwitchTester',
            call_master_as: '主人',
            live2d_model_dir: 'none-live2d',
            live2d_model_file: 'none.model3.json',
            template: 'custom',
          })
          if (!c.ok) throw new Error('create failed: ' + c.reason)
          await api.characters.switch(c.character.id)
          active = c.character
        }
        return active.id as string
      })

      // 先切到 3D（同一灵魂）
      await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        await api.soul.saveAvatar({ type: 'vrm', vrm_model_path: 'sample.vrm' })
      })
      await expect(page.locator('.vrm-stage .vrm-instance')).toHaveCount(1, { timeout: 15_000 })
      await expect(page.locator('.vrm-stage .vrm-instance')).toHaveAttribute('data-state', 'ready', { timeout: 40_000 })
      const soulVrm = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        const r = await api.soul.load()
        return { name: r.config.name, type: r.config.avatar.type, vrm: r.config.avatar.vrm_model_path }
      })
      expect(soulVrm.type).toBe('vrm')
      expect(soulVrm.vrm).toBe('sample.vrm')

      // 右键 3D 舞台 → 菜单出现「切到 2D 形象 (Live2D)」
      await page.evaluate(() => {
        const stageEl = document.querySelector('.vrm-stage') as HTMLElement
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
      const toggleItem = page.getByText('切到 2D 形象 (Live2D)')
      await expect(toggleItem).toBeVisible({ timeout: 5000 })
      await toggleItem.click()

      // 同一灵魂 → 切到 2D 舞台，VRMStage 卸载，角色/灵魂不变
      await expect(page.locator('.live2d-stage')).toHaveCount(1, { timeout: 15_000 })
      await expect(page.locator('.vrm-stage')).toHaveCount(0)
      expect(await page.evaluate(() => typeof (window as unknown as { __luvuVrm?: unknown }).__luvuVrm)).toBe('undefined')
      const after2d = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        const active = await api.characters.active()
        const soul = await api.soul.load()
        return { activeId: active?.id, name: soul.config.name, type: soul.config.avatar.type, vrm: soul.config.avatar.vrm_model_path }
      })
      expect(after2d.activeId).toBe(charId)
      expect(after2d.name).toBe(soulVrm.name)
      expect(after2d.type).toBe('live2d')
      // vrm 路径仍保留，方便一键切回 3D
      expect(after2d.vrm).toBe('sample.vrm')

      // 右键 2D 舞台 → 「切到 3D 形象 (VRM)」→ 同一灵魂切回 3D 并恢复渲染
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
      const backItem = page.getByText('切到 3D 形象 (VRM)')
      await expect(backItem).toBeVisible({ timeout: 5000 })
      await backItem.click()
      await expect(page.locator('.vrm-stage .vrm-instance')).toHaveCount(1, { timeout: 15_000 })
      await expect(page.locator('.vrm-stage .vrm-instance')).toHaveAttribute('data-state', 'ready', { timeout: 40_000 })

      // ---- 设置界面：3D 形象（VRM）入口存在且能列出模型 ----
      await page.evaluate(() => {
        const stageEl = document.querySelector('.vrm-stage') as HTMLElement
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
      await expect(page.getByRole('heading', { name: '3D 形象 (VRM)' })).toBeVisible({ timeout: 8000 })
      await expect(page.locator('.seg-btn.active')).toHaveText('3D · VRM')
      // 模型下拉里能看到 sample.vrm（从 ~/.luvu/vrm-models 等价目录列出）
      await expect(page.locator('select option', { hasText: 'sample.vrm' })).toHaveCount(1)
      await expect(page.getByRole('button', { name: /选择 \.vrm 文件/ })).toBeVisible()
      await expect(page.getByRole('button', { name: '打开 VRM 模型目录' })).toBeVisible()
      // 可加载状态提示
      await expect(page.locator('.vrm-ok')).toContainText('可加载', { timeout: 5000 })
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })

  test('多 VRM 同框（扩展）：2 个 VRM 角色横排 + active 视觉强调', async () => {
    const { args, env, timeout, cleanup } = launchOpts()
    let electronApp: ElectronApplication | undefined
    try {
      electronApp = await electron.launch({ args, env, timeout })
      const page = await findAppWindow(electronApp)
      await dismissOnboarding(page)

      const ids = await page.evaluate(async () => {
        const api = (window as unknown as { api: Record<string, any> }).api
        const mk = async (name: string) => {
          const c = await api.characters.create({
            name,
            call_master_as: '主人',
            live2d_model_dir: 'none-live2d',
            live2d_model_file: 'none.model3.json',
            template: 'custom',
            avatar_type: 'vrm',
            vrm_model_path: 'sample.vrm',
          })
          if (!c.ok) throw new Error('create failed: ' + c.reason)
          return c.character.id as string
        }
        const a = await mk('VrmAlpha')
        const b = await mk('VrmBeta')
        await api.characters.switch(a)
        await api.soul.saveAvatar({ type: 'vrm', vrm_model_path: 'sample.vrm' })
        const mounted = await api.characters.setMounted([a, b])
        if (!mounted.ok) throw new Error('setMounted failed: ' + mounted.reason)
        return { a, b }
      })

      await page.reload()
      await page.waitForFunction(() => typeof (window as unknown as { api?: unknown }).api === 'object', undefined, { timeout: 20_000 })
      await dismissOnboarding(page)

      const instances = page.locator('.vrm-stage .vrm-instance')
      await expect(instances).toHaveCount(2, { timeout: 20_000 })
      await expect(instances.nth(0)).toHaveAttribute('data-state', 'ready', { timeout: 45_000 })
      await expect(instances.nth(1)).toHaveAttribute('data-state', 'ready', { timeout: 45_000 })

      const aInst = page.locator(`.vrm-instance[data-character-id="${ids.a}"]`)
      const bInst = page.locator(`.vrm-instance[data-character-id="${ids.b}"]`)
      await expect(aInst).toHaveAttribute('data-active', 'true')
      await expect(bInst).toHaveAttribute('data-active', 'false')
      await expect(aInst).toHaveAttribute('style', /width:\s*50%/)
      await expect(bInst).toHaveAttribute('style', /width:\s*50%/)
      await expect(aInst).toHaveAttribute('style', /--visual-scale:\s*1/)
      await expect(bInst).toHaveAttribute('style', /--visual-scale:\s*0\.72/)
      await expect(bInst).toHaveAttribute('style', /--visual-opacity:\s*0\.72/)

      // 非 active 实例不抢全局口型；active 仍在
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:vowel-weights', { A: 0.9, E: 0, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0.7 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): VrmDebugStateLite | null } }).__luvuVrm
          return (h?.getState()?.managerExpressions?.aa ?? 0) > 0.4
        },
        undefined,
        { timeout: 5000 },
      )

      // 两个画布都真的有像素（多 WebGL context 各自独立渲染）
      const opaqueCounts = await page.evaluate(() => {
        const canvases = [...document.querySelectorAll('.vrm-instance canvas')] as HTMLCanvasElement[]
        return canvases.map((cv) => {
          const off = document.createElement('canvas')
          off.width = 64
          off.height = 96
          const ctx = off.getContext('2d')!
          ctx.drawImage(cv, 0, 0, cv.width, cv.height, 0, 0, 64, 96)
          const data = ctx.getImageData(0, 0, 64, 96).data
          let opaque = 0
          for (let i = 3; i < data.length; i += 4) if (data[i]! > 16) opaque++
          return opaque
        })
      })
      console.log('[vrm-e2e] multi opaque:', JSON.stringify(opaqueCounts))
      expect(opaqueCounts).toHaveLength(2)
      expect(opaqueCounts[0]!).toBeGreaterThan(80)
      expect(opaqueCounts[1]!).toBeGreaterThan(80)

      // ---- active 热切换：Beta 变成 active，视觉强调翻转；WindowInteraction / 调试句柄重连到 Beta ----
      await page.evaluate(async (betaId) => {
        const api = (window as unknown as { api: Record<string, any> }).api
        const r = await api.characters.switch(betaId)
        if (!r.ok) throw new Error('switch failed: ' + r.reason)
      }, ids.b)
      await expect(bInst).toHaveAttribute('data-active', 'true', { timeout: 15_000 })
      await expect(aInst).toHaveAttribute('data-active', 'false')
      await expect(bInst).toHaveAttribute('style', /--visual-scale:\s*1/)
      await expect(aInst).toHaveAttribute('style', /--visual-scale:\s*0\.72/)
      // 仍然是 2 个实例、两套 canvas 没崩
      await expect(instances).toHaveCount(2)
      // 新 active 的调试句柄可用（stage 重新 emit ready 后 activeRenderer 已指向 Beta）
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __luvuVrm?: { getState(): { loaded: boolean } | null } }).__luvuVrm?.getState()
          return !!s && s.loaded === true
        },
        undefined,
        { timeout: 15_000 },
      )
      // 新 active 仍能响应口型（Beta 实例总线接线正常）
      await page.evaluate(() => {
        const h = (window as unknown as { __luvuVrm: { emit(e: string, p: unknown): void } }).__luvuVrm
        h.emit('avatar:vowel-weights', { A: 0, E: 0.9, I: 0, O: 0, U: 0 })
        h.emit('avatar:lipsync', { value: 0.6 })
      })
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __luvuVrm?: { getState(): { managerExpressions: Record<string, number | null> } | null } }).__luvuVrm
          return (h?.getState()?.managerExpressions.ee ?? 0) > 0.3
        },
        undefined,
        { timeout: 5000 },
      )
    } finally {
      await electronApp?.close().catch(() => {
        /* skip */
      })
      cleanup()
    }
  })
})
