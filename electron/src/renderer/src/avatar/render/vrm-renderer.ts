/**
 * v0.24: VRMRenderer — three.js + @pixiv/three-vrm 的 3D 舞台渲染器。
 *
 * 与 Live2DRenderer 对齐的能力面：
 *   - loadModel(url, { scale, offsetX, offsetY })  加载 .vrm（VRM 0.x / 1.0）
 *   - setLipsync / setVowelWeights                 wlipsync 五元音 → aa/ih/ou/ee/oh（+aa 兜底）
 *   - setEmotion(emotion, intensity, { gesture })  情绪 → VRM 表情 + 程序化小动作
 *   - setGaze(x, y) / setPointerFromClient(...)    视线跟随（VRMLookAt.target 平滑）
 *   - playMotionGroup / playTemplate / playGesture 程序化动作（点头/摇头/挥手/害羞/惊讶…）
 *   - playAnimation                                模型自带 glTF 动画（如有）
 *   - applyScaleHint / nudgeOffset / getHeadAnchor 缩放 / 拖拽 / 气泡锚点（与 Live2D 一致）
 *   - app: { renderer, view }                      兼容 AlphaSampler（穿透命中 alpha 蒙版）
 *   - getDebugState()                              只读状态快照（DevTools / e2e 验收）
 *
 * 待机：呼吸（归一化骨骼）、自动眨眼、视线跟随鼠标、手臂放松站姿。
 * 容错：缺骨骼 / 缺表情 / 缺 lookAt / 无内嵌动画都不崩，退化到能做的部分。
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm'
import type { VrmDebugState } from '@shared/vrm'
import {
  VRM_BLINK_PRESETS,
  VRM_MOUTH_PRESETS,
  VRM_TRACKED_EXPRESSIONS,
  createVrmExpressionChannel,
  emotionToVrmExpressions,
  vowelsToVrmMouth,
  type VowelWeights,
  type VrmBlendShapeMasterLike,
  type VrmExpressionChannel,
} from './vrm-expression'
import {
  getGesture,
  mapEmotionToGesture,
  mapGroupToGesture,
  mapTemplateToGesture,
  type BoneEulerDelta,
  type GestureFrame,
  type VrmBoneName,
  type VrmGestureDef,
} from './vrm-gestures'

export interface VRMRendererOptions {
  canvas: HTMLCanvasElement
  width: number
  height: number
}

export interface VRMModelOptions {
  /** 用户缩放系数（1.0 = 归一化后占屏高一半，与 Live2D userScaleHint 语义一致） */
  scale?: number
  /** 画布内水平偏移（CSS px，相对画布中心） */
  offsetX?: number
  /** 画布内垂直偏移（CSS px，正 = 向下） */
  offsetY?: number
}

interface BoneEntry {
  bone: THREE.Object3D
  rest: THREE.Quaternion
}

interface ActiveGesture {
  def: VrmGestureDef
  startMs: number
  frame: GestureFrame | null
}

const FOV = 30
/** 相机在模型平面(z=0)处可见世界高度：模型归一化到 1.0 高 → 占屏约 52.6%，与 Live2D 默认半屏高一致 */
const VISIBLE_HEIGHT = 1.9
/** 归一化模型脚底所在世界 y：模型中心落在相机光轴上（-0.5..+0.5） */
const BOTTOM_Y = -0.5
const CAM_Z = VISIBLE_HEIGHT / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2))

/** 参与程序化姿态的归一化人形骨骼 */
const POSE_BONES: readonly VrmBoneName[] = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
]

const MOUTH_SET: ReadonlySet<string> = new Set(VRM_MOUTH_PRESETS)
const BLINK_SET: ReadonlySet<string> = new Set(VRM_BLINK_PRESETS)

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function clamp01(v: number): number {
  return clamp(Number.isFinite(v) ? v : 0, 0, 1)
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name
  if (typeof e === 'string') return e
  try {
    return JSON.stringify(e)
  } catch {
    return String(e)
  }
}

export class VRMRenderer {
  /** 兼容 AlphaSampler 的结构（Live2DRenderer.app 同形） */
  readonly app: { readonly renderer: THREE.WebGLRenderer; readonly view: HTMLCanvasElement }

  private readonly webgl: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly camera: THREE.PerspectiveCamera
  private readonly modelRoot: THREE.Group
  private readonly lookTarget: THREE.Object3D
  private readonly canvas: HTMLCanvasElement

  private vrm: VRM | null = null
  private channel: VrmExpressionChannel | null = null
  private metaVersion: VrmDebugState['version'] = 'unknown'

  private cssWidth: number
  private cssHeight: number
  private raf = 0
  private lastFrameMs = 0
  private destroyed = false
  /** 并发加载序号：丢弃过期加载结果 */
  private loadSeq = 0

  // —— 归一化 / 用户变换 ——
  private normScale = 1
  private baseCenterX = 0
  private baseCenterZ = 0
  private baseMinY = 0
  private userScaleHint = 1
  private userOffsetX = 0
  private userOffsetY = 0

  // —— 表情 / 口型输入 ——
  private emotion = 'neutral'
  private intensity = 0.5
  private lipsync = 0
  private vowels: VowelWeights = { A: 0, E: 0, I: 0, O: 0, U: 0 }
  private expressionCurrent: Record<string, number> = {}

  // —— 眨眼 ——
  private blinkNextAt = 0
  private blinkStart = 0
  private readonly blinkDurationMs = 150

  // —— 视线 ——
  private gazeTargetX = 0
  private gazeTargetY = 0
  private pointerX = 0
  private pointerY = 0

  // —— 骨骼 / 姿态 ——
  private bones = new Map<VrmBoneName, BoneEntry>()
  private headNode: THREE.Object3D | null = null

  // —— 程序化动作 ——
  private gesture: ActiveGesture | null = null
  private lastEmotionGestureAt = 0
  private gestureFrame: GestureFrame | null = null

  // —— 模型内嵌动画 ——
  private mixer: THREE.AnimationMixer | null = null
  private animationClips: THREE.AnimationClip[] = []
  private animationAction: THREE.AnimationAction | null = null
  private activeAnimation: string | null = null

  private readonly tmpHead = new THREE.Vector3()
  private readonly tmpVec = new THREE.Vector3()

  constructor(opts: VRMRendererOptions) {
    this.canvas = opts.canvas
    this.cssWidth = Math.max(1, opts.width || 1)
    this.cssHeight = Math.max(1, opts.height || 1)

    const webgl = new THREE.WebGLRenderer({
      canvas: opts.canvas,
      alpha: true,
      antialias: true,
      // AlphaSampler 需要 drawImage 读回像素做鼠标穿透命中（与 PIXI preserveDrawingBuffer 同因）
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    webgl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    webgl.setSize(this.cssWidth, this.cssHeight, false)
    webgl.setClearColor(0x000000, 0)
    webgl.outputColorSpace = THREE.SRGBColorSpace
    this.webgl = webgl
    this.app = { renderer: webgl, view: opts.canvas }

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(FOV, this.cssWidth / this.cssHeight, 0.1, 100)
    this.camera.position.set(0, 0, CAM_Z)
    this.camera.lookAt(0, 0, 0)

    // 灯光：半球环境光 + 主方向光 + 冷色补光（MToon 材质对方向光/环境光响应稳定）
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8fa3, 1.9)
    hemi.position.set(0, 2, 0)
    const key = new THREE.DirectionalLight(0xffffff, 2.4)
    key.position.set(0.8, 2.2, 2.8)
    const fill = new THREE.DirectionalLight(0xc7d8ff, 0.8)
    fill.position.set(-1.8, 1.2, 1.6)
    this.scene.add(hemi, key, fill)

    this.modelRoot = new THREE.Group()
    this.scene.add(this.modelRoot)

    this.lookTarget = new THREE.Object3D()
    this.lookTarget.position.set(0, 0.3, 2)
    this.scene.add(this.lookTarget)

    this.lastFrameMs = performance.now()
    this.raf = requestAnimationFrame(this.tick)
  }

  // ======================= 加载 / 清理 =======================

  async loadModel(modelUrl: string, opts: VRMModelOptions = {}): Promise<void> {
    if (this.destroyed) throw new Error('renderer destroyed')
    const mySeq = ++this.loadSeq
    this.clearModel()
    this.userScaleHint = clamp(Number.isFinite(opts.scale ?? 1) ? (opts.scale ?? 1) : 1, 0.1, 5)
    this.userOffsetX = Number.isFinite(opts.offsetX ?? 0) ? (opts.offsetX ?? 0) : 0
    this.userOffsetY = Number.isFinite(opts.offsetY ?? 0) ? (opts.offsetY ?? 0) : 0

    console.log(`[vrm] LOAD seq=${mySeq} url=${modelUrl.slice(-120)}`)
    const gltf = await this.loadGltf(modelUrl)

    if (this.destroyed || mySeq !== this.loadSeq) {
      const stale = gltf.userData?.vrm as VRM | undefined
      try {
        if (stale?.scene) VRMUtils.deepDispose(stale.scene)
        else if (gltf.scene) VRMUtils.deepDispose(gltf.scene)
      } catch {
        /* ignore */
      }
      console.log(`[vrm] LOAD seq=${mySeq} STALE — discard`)
      return
    }

    const vrm = gltf.userData?.vrm as VRM | undefined
    if (!vrm || !vrm.scene) {
      try {
        if (gltf.scene) VRMUtils.deepDispose(gltf.scene)
      } catch {
        /* ignore */
      }
      throw new Error('该文件不是有效的 VRM 模型（缺少 VRM 扩展）')
    }

    // 性能优化（与 three-vrm 官方示例一致；任何一步失败都不影响加载）
    try {
      VRMUtils.removeUnnecessaryVertices(vrm.scene)
    } catch (e) {
      console.warn('[vrm] removeUnnecessaryVertices failed', e)
    }
    try {
      VRMUtils.combineSkeletons(vrm.scene)
    } catch (e) {
      console.warn('[vrm] combineSkeletons failed', e)
    }
    // VRM 0.x 朝向 -Z → 转 180° 面向 +Z 与 VRM 1.0 对齐（VRM 1.0 为 no-op）
    try {
      VRMUtils.rotateVRM0(vrm)
    } catch (e) {
      console.warn('[vrm] rotateVRM0 failed', e)
    }

    this.vrm = vrm
    this.metaVersion =
      vrm.meta?.metaVersion === '0' ? '0.x' : vrm.meta?.metaVersion === '1' ? '1.0' : 'unknown'

    // 表情通道：优先 expressionManager（VRM 1.0 原生 / three-vrm v3 归一化后的 0.x），
    // 回退 blendShapeMaster（VRM 0.x 原始对象）
    const legacyMaster = (vrm as unknown as { blendShapeMaster?: VrmBlendShapeMasterLike })
      .blendShapeMaster
    this.channel = createVrmExpressionChannel({
      expressionManager: vrm.expressionManager ?? null,
      blendShapeMaster: legacyMaster ?? null,
    })
    console.log(
      `[vrm] loaded seq=${mySeq} version=${this.metaVersion} channel=${this.channel.flavor} expressions=${vrm.expressionManager?.expressions.length ?? 0}`,
    )

    // 绑定场景
    this.modelRoot.add(vrm.scene)
    this.modelRoot.rotation.set(0, 0, 0)
    vrm.scene.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(vrm.scene)
    const rawHeight = box.max.y - box.min.y
    const height = Number.isFinite(rawHeight) && rawHeight > 1e-4 ? rawHeight : 1.2
    this.normScale = 1 / height
    this.baseCenterX = (box.min.x + box.max.x) / 2
    this.baseCenterZ = (box.min.z + box.max.z) / 2
    this.baseMinY = Number.isFinite(box.min.y) ? box.min.y : 0

    // 骨骼缓存（归一化骨骼 + 初始四元数）
    this.bones.clear()
    this.headNode = null
    try {
      for (const name of POSE_BONES) {
        const bone = vrm.humanoid.getNormalizedBoneNode(name)
        if (bone) this.bones.set(name, { bone, rest: bone.quaternion.clone() })
      }
      this.headNode =
        vrm.humanoid.getRawBoneNode('head') ?? vrm.humanoid.getNormalizedBoneNode('head') ?? null
    } catch (e) {
      console.warn('[vrm] bind bones failed', e)
    }

    // 视线目标
    if (vrm.lookAt) {
      try {
        vrm.lookAt.autoUpdate = true
        vrm.lookAt.target = this.lookTarget
      } catch (e) {
        console.warn('[vrm] bind lookAt failed', e)
      }
    }

    // 内嵌动画（多数 VRM 没有；有则收进 mixer，可 playAnimation 播放）
    this.animationClips = Array.isArray(gltf.animations) ? gltf.animations.slice() : []
    this.activeAnimation = null
    this.animationAction = null
    if (this.animationClips.length > 0) {
      this.mixer = new THREE.AnimationMixer(vrm.scene)
      this.mixer.addEventListener('finished', this.onAnimationFinished)
    }

    // 重置表情 / 眨眼 / 动作状态（保留 emotion / vowels 等外部已设的输入）
    this.expressionCurrent = {}
    this.gesture = null
    this.gestureFrame = null
    this.blinkStart = 0
    this.blinkNextAt = performance.now() + 1800 + Math.random() * 2800

    this.applyTransform()
  }

  private loadGltf(url: string): Promise<{ scene?: THREE.Group; userData: Record<string, unknown>; animations?: THREE.AnimationClip[] }> {
    return new Promise((resolve, reject) => {
      const loader = new GLTFLoader()
      loader.register((parser) => new VRMLoaderPlugin(parser))
      loader.load(
        url,
        (gltf) => resolve(gltf as unknown as { scene?: THREE.Group; userData: Record<string, unknown>; animations?: THREE.AnimationClip[] }),
        undefined,
        (err) => {
          const msg = errorMessage((err as { message?: string } | null)?.message ?? err)
          reject(new Error(msg || 'VRM 加载失败'))
        },
      )
    })
  }

  hasModel(): boolean {
    return this.vrm != null
  }

  /** 清空当前模型并释放资源（可被实例在「缺模型」时调用，避免残留上一份模型） */
  clearModel(): void {
    this.stopAnimation()
    if (this.mixer) {
      try {
        const root = this.vrm?.scene
        this.mixer.removeEventListener('finished', this.onAnimationFinished)
        this.mixer.stopAllAction()
        if (root) this.mixer.uncacheRoot(root)
      } catch {
        /* ignore */
      }
      this.mixer = null
    }
    this.animationClips = []
    this.animationAction = null
    this.activeAnimation = null
    if (this.vrm) {
      try {
        this.modelRoot.remove(this.vrm.scene)
        VRMUtils.deepDispose(this.vrm.scene)
      } catch (e) {
        console.warn('[vrm] dispose model failed', e)
      }
    }
    this.vrm = null
    this.channel = null
    this.metaVersion = 'unknown'
    this.bones.clear()
    this.headNode = null
    this.gesture = null
    this.gestureFrame = null
    this.expressionCurrent = {}
    this.modelRoot.position.set(0, 0, 0)
    this.modelRoot.scale.setScalar(1)
    this.modelRoot.rotation.set(0, 0, 0)
  }

  // ======================= 外部输入 =======================

  setLipsync(value: number): void {
    this.lipsync = clamp01(value)
  }

  setVowelWeights(weights: Partial<VowelWeights>): void {
    this.vowels = {
      A: clamp01(weights.A ?? 0),
      E: clamp01(weights.E ?? 0),
      I: clamp01(weights.I ?? 0),
      O: clamp01(weights.O ?? 0),
      U: clamp01(weights.U ?? 0),
    }
  }

  /** 情绪变化：更新表情目标；opts.gesture=true 且强度足够时附带一个程序化小动作（带冷却） */
  setEmotion(emotion: string, intensity: number, opts: { gesture?: boolean } = {}): void {
    this.emotion = emotion || 'neutral'
    this.intensity = Number.isFinite(intensity) ? clamp01(intensity) : 0.5
    if (opts.gesture && this.intensity > 0.4) {
      const now = performance.now()
      if (now - this.lastEmotionGestureAt > 1500) {
        const mapped = mapEmotionToGesture(this.emotion)
        if (mapped && this.playGesture(mapped, now)) {
          this.lastEmotionGestureAt = now
        }
      }
    }
  }

  /** 视线目标：画布局部坐标（CSS px，与 Live2DRenderer.setGaze 同语义；plan-executor glance 用） */
  setGaze(x: number, y: number): void {
    if (this.cssWidth <= 0 || this.cssHeight <= 0) return
    this.setGazeNormalized((x / this.cssWidth) * 2 - 1, 1 - (y / this.cssHeight) * 2)
  }

  /** 视线目标：窗口内光标坐标（主进程 cursor tick 的 x/y 为窗口局部 px） */
  setPointerFromClient(x: number, y: number, width: number, height: number): void {
    if (width <= 0 || height <= 0) return
    this.setGazeNormalized((x / width) * 2 - 1, 1 - (y / height) * 2)
  }

  setGazeNormalized(nx: number, ny: number): void {
    this.gazeTargetX = clamp(Number.isFinite(nx) ? nx : 0, -1, 1)
    this.gazeTargetY = clamp(Number.isFinite(ny) ? ny : 0, -1, 1)
  }

  /** 播放程序化动作；未知名字返回 false（不抛错） */
  playGesture(name: string, now: number = performance.now()): boolean {
    const def = getGesture(name)
    if (!def) return false
    this.gesture = { def, startMs: now, frame: null }
    return true
  }

  /** plan-executor play_group 入口：Live2D 风格 group 名 → VRM 程序化动作 */
  playMotionGroup(group: string): boolean {
    const mapped = mapGroupToGesture(group)
    if (!mapped) return false
    return this.playGesture(mapped)
  }

  /** 动作工坊模板 id → VRM 程序化动作（plan-executor play_motion 先问这里） */
  playTemplate(templateId: string): boolean {
    const mapped = mapTemplateToGesture(templateId)
    if (!mapped) return false
    return this.playGesture(mapped)
  }

  /** 播放模型自带 glTF 动画（不传 name 播第一条）；没有动画返回 false */
  playAnimation(name?: string): boolean {
    if (!this.mixer || this.animationClips.length === 0) return false
    const clip = name ? this.animationClips.find((c) => c.name === name) : this.animationClips[0]
    if (!clip) return false
    this.stopAnimation()
    try {
      const action = this.mixer.clipAction(clip)
      action.reset()
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = false
      action.enabled = true
      action.play()
      this.animationAction = action
      this.activeAnimation = clip.name || '(unnamed)'
      return true
    } catch (e) {
      console.warn('[vrm] playAnimation failed', e)
      return false
    }
  }

  private stopAnimation(): void {
    if (this.animationAction) {
      try {
        this.animationAction.stop()
      } catch {
        /* ignore */
      }
    }
    this.animationAction = null
    this.activeAnimation = null
  }

  private onAnimationFinished = (e: { action?: THREE.AnimationAction }): void => {
    if (e.action && e.action === this.animationAction) {
      this.animationAction = null
      this.activeAnimation = null
    }
  }

  // ======================= 缩放 / 拖拽 / 尺寸 =======================

  resize(w: number, h: number): void {
    if (this.destroyed) return
    this.cssWidth = Math.max(1, w)
    this.cssHeight = Math.max(1, h)
    this.webgl.setSize(this.cssWidth, this.cssHeight, false)
    this.camera.aspect = this.cssWidth / this.cssHeight
    // 窄槽位（多 VRM 同框 / 竖屏）自动拉远避免横向裁切
    const aspect = this.camera.aspect
    const dist = aspect < 0.85 ? CAM_Z * Math.min(1.8, 0.85 / Math.max(0.2, aspect)) : CAM_Z
    this.camera.position.set(0, 0, dist)
    this.camera.updateProjectionMatrix()
    this.applyTransform()
  }

  applyScaleHint(scaleHint: number): void {
    this.userScaleHint = clamp(Number.isFinite(scaleHint) ? scaleHint : 1, 0.1, 5)
    this.applyTransform()
  }

  getScaleHint(): number {
    return this.userScaleHint
  }

  nudgeOffset(dx: number, dy: number): void {
    const maxX = this.cssWidth / 2
    const maxY = this.cssHeight / 2
    this.userOffsetX = clamp(this.userOffsetX + dx, -maxX, maxX)
    this.userOffsetY = clamp(this.userOffsetY + dy, -maxY, maxY)
    this.applyTransform()
  }

  getOffset(): { x: number; y: number } {
    return { x: this.userOffsetX, y: this.userOffsetY }
  }

  /** 重新计算 modelRoot 缩放/位置（不含呼吸/手势附加量） */
  private applyTransform(): void {
    this.applyModelTransform(0, 0)
  }

  private applyModelTransform(extraY: number, extraRotY: number): void {
    if (!this.vrm) return
    const worldPerPx = VISIBLE_HEIGHT / Math.max(1, this.cssHeight)
    const scaleTotal = this.normScale * this.userScaleHint
    this.modelRoot.scale.setScalar(scaleTotal)
    this.modelRoot.position.set(
      -this.baseCenterX * scaleTotal + this.userOffsetX * worldPerPx,
      BOTTOM_Y - this.baseMinY * scaleTotal - this.userOffsetY * worldPerPx + extraY,
      -this.baseCenterZ * scaleTotal,
    )
    this.modelRoot.rotation.y = extraRotY
  }

  /** 头部锚点（画布 CSS px）—— 对话气泡跟随头顶 */
  getHeadAnchor(): { x: number; y: number } | null {
    if (!this.vrm) return null
    let wx = this.modelRoot.position.x
    let wy = this.modelRoot.position.y + 0.95 * this.userScaleHint
    let wz = this.modelRoot.position.z
    if (this.headNode) {
      try {
        this.headNode.updateWorldMatrix(true, false)
        this.headNode.getWorldPosition(this.tmpHead)
        wx = this.tmpHead.x
        wy = this.tmpHead.y + 0.12 * this.userScaleHint
        wz = this.tmpHead.z
      } catch {
        /* 用整体估算 */
      }
    }
    this.tmpVec.set(wx, wy, wz).project(this.camera)
    return {
      x: (this.tmpVec.x * 0.5 + 0.5) * this.cssWidth,
      y: (-this.tmpVec.y * 0.5 + 0.5) * this.cssHeight,
    }
  }

  // ======================= 每帧更新 =======================

  private breathPeriodSec(): number {
    switch (this.emotion.toLowerCase()) {
      case 'happy':
        return 1.7
      case 'angry':
        return 1.3
      case 'surprise':
        return 1.4
      case 'shy':
      case 'tease':
        return 2.0
      case 'sad':
      case 'missing':
        return 3.0
      case 'sleepy':
        return 3.8
      default:
        return 2.4
    }
  }

  private sampleGesture(now: number): GestureFrame | null {
    if (!this.gesture) return null
    const g = this.gesture
    const p = (now - g.startMs) / g.def.durationMs
    if (p >= 1) {
      this.gesture = null
      return null
    }
    try {
      return g.def.sample(p)
    } catch (e) {
      console.warn('[vrm] gesture sample failed', e)
      this.gesture = null
      return null
    }
  }

  private blinkWeight(now: number): number {
    if (this.blinkStart > 0) {
      const p = (now - this.blinkStart) / this.blinkDurationMs
      if (p >= 1) {
        this.blinkStart = 0
        this.blinkNextAt = now + 2200 + Math.random() * 3300
        return 0
      }
      if (p < 0.33) return p / 0.33
      if (p < 0.62) return 1
      return (1 - p) / 0.38
    }
    if (now >= this.blinkNextAt) {
      this.blinkStart = now
      return 0
    }
    return 0
  }

  private computeExpressionTargets(now: number, frame: GestureFrame | null): Record<string, number> {
    const out: Record<string, number> = {}
    // 情绪 → 表情
    Object.assign(out, emotionToVrmExpressions(this.emotion, this.intensity))
    // 口型（覆盖同名的 aa/ih/ou/ee/oh）
    const mouth = vowelsToVrmMouth(this.vowels, this.lipsync)
    for (const k of VRM_MOUTH_PRESETS) out[k] = mouth[k]
    // 眨眼 / wink
    const gBlinkL = frame?.expressions?.blinkLeft
    const gBlinkR = frame?.expressions?.blinkRight
    if (gBlinkL !== undefined || gBlinkR !== undefined) {
      out.blink = 0
      out.blinkLeft = clamp01(gBlinkL ?? 0)
      out.blinkRight = clamp01(gBlinkR ?? 0)
    } else {
      out.blink = this.blinkWeight(now)
    }
    return out
  }

  private updateExpressions(now: number, dt: number, frame: GestureFrame | null): void {
    const channel = this.channel
    if (!channel) return
    const target = this.computeExpressionTargets(now, frame)
    for (const name of VRM_TRACKED_EXPRESSIONS) {
      const t = clamp01(target[name] ?? 0)
      const cur = this.expressionCurrent[name] ?? 0
      const isMouth = MOUTH_SET.has(name)
      const isBlink = BLINK_SET.has(name)
      const speedIn = isMouth ? 28 : isBlink ? 42 : 9
      const speedOut = isMouth ? 16 : isBlink ? 30 : 6
      const speed = t > cur ? speedIn : speedOut
      let next = cur + (t - cur) * (1 - Math.exp(-speed * dt))
      if (Math.abs(next - t) < 0.002) next = t
      this.expressionCurrent[name] = next
      channel.setValue(name, next)
    }
  }

  private addBoneEuler(name: VrmBoneName, x: number, y: number, z: number): void {
    const entry = this.bones.get(name)
    if (!entry) return
    if (x !== 0) entry.bone.rotateX(x)
    if (y !== 0) entry.bone.rotateY(y)
    if (z !== 0) entry.bone.rotateZ(z)
  }

  private applyGestureBones(frame: GestureFrame): void {
    for (const key of Object.keys(frame.bones)) {
      const boneName = key as VrmBoneName
      const delta = frame.bones[boneName] as BoneEulerDelta | undefined
      if (!delta) continue
      this.addBoneEuler(boneName, delta.x ?? 0, delta.y ?? 0, delta.z ?? 0)
    }
  }

  private applyPose(now: number, frame: GestureFrame | null): void {
    const tSec = now / 1000
    const period = this.breathPeriodSec()
    const phase = (tSec / period) * Math.PI * 2
    const breath = Math.sin(phase)
    const bob = breath * 0.004

    if (this.animationAction) {
      // 模型自带动画驱动骨骼：只保留整体呼吸浮动 + 手势整体位移
      const extraY = (frame?.rootY ?? 0) + bob
      this.applyModelTransform(extraY, frame?.rootRotY ?? 0)
      return
    }

    // 1) 归一化骨骼回到初始姿态
    for (const entry of this.bones.values()) {
      entry.bone.quaternion.copy(entry.rest)
    }
    // 2) 放松站姿（T-pose → 手臂自然下垂）+ 呼吸
    this.addBoneEuler('leftUpperArm', 0, 0, -1.2 - breath * 0.012)
    this.addBoneEuler('rightUpperArm', 0, 0, 1.2 + breath * 0.012)
    this.addBoneEuler('leftLowerArm', 0, 0, -0.12)
    this.addBoneEuler('rightLowerArm', 0, 0, 0.12)
    this.addBoneEuler('upperChest', 0.014 * breath, 0, 0)
    this.addBoneEuler('spine', 0.007 * breath, 0, 0)
    this.addBoneEuler('leftShoulder', 0, 0, -0.012 * breath)
    this.addBoneEuler('rightShoulder', 0, 0, 0.012 * breath)
    // 3) 头颈轻微跟随光标（辅助视线，不抢 LookAt 的活）
    const yaw = this.pointerX * 0.22
    const pitch = -this.pointerY * 0.12
    this.addBoneEuler('head', pitch, yaw, 0)
    this.addBoneEuler('neck', pitch * 0.35, yaw * 0.35, 0)
    // 4) 程序化手势叠加
    if (frame) this.applyGestureBones(frame)
    // 5) 整体位置/轻微旋转（呼吸浮动 + 手势）
    this.applyModelTransform((frame?.rootY ?? 0) + bob, frame?.rootRotY ?? 0)
  }

  private updateLookTarget(): void {
    const vrm = this.vrm
    if (!vrm || !vrm.lookAt) return
    let hx = this.modelRoot.position.x
    let hy = this.modelRoot.position.y + 0.35 * this.userScaleHint
    let hz = this.modelRoot.position.z
    if (this.headNode) {
      try {
        this.headNode.updateWorldMatrix(true, false)
        this.headNode.getWorldPosition(this.tmpHead)
        hx = this.tmpHead.x
        hy = this.tmpHead.y
        hz = this.tmpHead.z
      } catch {
        /* 用模型估算 */
      }
    }
    // 模型面向 +Z，相机在 +Z 方向：视线目标放在头前方 2 个世界单位，按光标位置左右/上下偏移
    this.lookTarget.position.set(
      hx + this.pointerX * 1.7 * this.userScaleHint,
      hy + this.pointerY * 0.95 * this.userScaleHint,
      hz + 2.0,
    )
  }

  private update(now: number, dt: number): void {
    if (!this.vrm) return
    // 指针平滑
    const k = 1 - Math.exp(-8 * dt)
    this.pointerX += (this.gazeTargetX - this.pointerX) * k
    this.pointerY += (this.gazeTargetY - this.pointerY) * k
    // 手势采样
    const frame = this.sampleGesture(now)
    this.gestureFrame = frame
    // 表情（口型/情绪/眨眼）
    this.updateExpressions(now, dt, frame)
    // 姿态（呼吸/站姿/头颈/手势）
    this.applyPose(now, frame)
    // 动画混合器
    if (this.mixer) {
      try {
        this.mixer.update(dt)
      } catch (e) {
        console.warn('[vrm] mixer update failed', e)
      }
    }
    // LookAt 目标 + VRM 全组件更新（expression apply / lookAt / springbone / humanoid）
    this.updateLookTarget()
    try {
      this.vrm.update(dt)
    } catch (e) {
      console.warn('[vrm] vrm.update failed', e)
    }
  }

  private tick = (): void => {
    if (this.destroyed) return
    this.raf = requestAnimationFrame(this.tick)
    const now = performance.now()
    let dt = (now - this.lastFrameMs) / 1000
    this.lastFrameMs = now
    if (!Number.isFinite(dt) || dt <= 0) dt = 1 / 60
    dt = Math.min(dt, 0.05)
    try {
      this.update(now, dt)
      this.webgl.render(this.scene, this.camera)
    } catch (e) {
      // 单帧渲染异常不应打崩整个窗口（记录后继续下一帧）
      console.warn('[vrm] frame failed', e)
    }
  }

  // ======================= 调试 / 销毁 =======================

  getDebugState(): VrmDebugState {
    const channel = this.channel
    const em = this.vrm?.expressionManager ?? null
    const expressions: Record<string, number> = {}
    const managerExpressions: Record<string, number | null> = {}
    const keys = [...VRM_TRACKED_EXPRESSIONS, 'lookUp', 'lookDown', 'lookLeft', 'lookRight']
    for (const name of keys) {
      if (em) {
        let v: number | null = null
        try {
          const raw = em.getValue(name)
          v = typeof raw === 'number' && Number.isFinite(raw) ? round3(raw) : null
        } catch {
          v = null
        }
        managerExpressions[name] = v
      }
      expressions[name] = round3(channel ? channel.getValue(name) : 0)
    }
    const lookAt = this.vrm?.lookAt ?? null
    let yaw: number | null = null
    let pitch: number | null = null
    if (lookAt) {
      try {
        yaw = round3(lookAt.yaw)
        pitch = round3(lookAt.pitch)
      } catch {
        yaw = null
        pitch = null
      }
    }
    return {
      loaded: !!this.vrm,
      version: this.metaVersion,
      expressionChannel: channel?.flavor ?? 'none',
      expressions,
      managerExpressions,
      emotion: this.emotion,
      intensity: round3(this.intensity),
      lipsync: round3(this.lipsync),
      vowels: {
        A: round3(this.vowels.A),
        E: round3(this.vowels.E),
        I: round3(this.vowels.I),
        O: round3(this.vowels.O),
        U: round3(this.vowels.U),
      },
      gaze: {
        targetX: round3(this.gazeTargetX),
        targetY: round3(this.gazeTargetY),
        x: round3(this.pointerX),
        y: round3(this.pointerY),
        yaw,
        pitch,
      },
      gesture: this.gesture?.def.name ?? null,
      animations: this.animationClips.map((c) => c.name || '(unnamed)'),
      activeAnimation: this.activeAnimation,
      scaleHint: round3(this.userScaleHint),
      offset: { x: round3(this.userOffsetX), y: round3(this.userOffsetY) },
      canvas: { width: this.cssWidth, height: this.cssHeight },
      proceduralPose: this.bones.size > 0 && !this.animationAction,
      hasHeadBone: !!this.headNode,
      springBone: this.vrm?.springBoneManager?.springBones
        ? { count: this.vrm.springBoneManager.springBones.size }
        : null,
    }
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    cancelAnimationFrame(this.raf)
    this.loadSeq++
    this.clearModel()
    try {
      this.webgl.dispose()
    } catch (e) {
      console.warn('[vrm] webgl dispose failed', e)
    }
    try {
      this.webgl.forceContextLoss()
    } catch {
      /* ignore */
    }
    void this.canvas
  }
}
