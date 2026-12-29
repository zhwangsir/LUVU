<script setup lang="ts">
/**
 * VRMInstance — 单个角色的 VRM 3D 渲染单元（v0.24，与 Live2DInstance 对齐）。
 *
 * 职责：canvas + VRMRenderer + AlphaSampler + 模型解析/加载（缺模型给明确卡片而非白屏）
 *      + 口型/情绪/视线/缩放/拖拽/重载 总线接线 + 头部锚点广播。
 * 窗口级 WindowInteraction（穿透/拖动/右键）留在父级 VRMStage —— 与 Live2DStage 同构。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { VRMRenderer } from '../render/vrm-renderer'
import { AlphaSampler } from '../interaction/alpha-hit'
import type { InstanceLayout, InstanceVisualState } from '../layout'
import { useConfigStore } from '../../infra/stores/config'
import { bus } from '../../infra/eventbus'
import { normalizeVrmModelPath } from '@shared/avatar'
import type { VrmResolveErrorCode } from '@shared/vrm'
import { switchAvatarType } from '../avatar-mode'

const props = defineProps<{
  /** character id */
  characterId: string
  /** 是否 active —— 只有 active 响应口型/情绪/视线/缩放/拖拽并广播头部锚点 */
  isActive: boolean
  /** 舞台 slot 布局（与 Live2D 多实例同一套 computeInstanceLayout） */
  layoutHint: InstanceLayout
  /** 视觉强调（active 满强度 / 非 active 缩小后退） */
  visualState: InstanceVisualState
  /**
   * 非 active 实例加载自己角色的 VRM 模型路径（来自 Character.vrm_model_path）；
   * active 不传 → 读当前灵魂的 avatar.vrm_model_path（与 Live2D 的 modelDir 语义一致）。
   */
  modelPath?: string | undefined
}>()

const emit = defineEmits<{
  /** 渲染器就绪 → 上报 characterId + renderer + sampler 给 VRMStage 装配 WindowInteraction */
  ready: [payload: { characterId: string; renderer: VRMRenderer; sampler: AlphaSampler }]
}>()

const cfg = useConfigStore()
const canvasRef = ref<HTMLCanvasElement | null>(null)
const rootRef = ref<HTMLDivElement | null>(null)
const status = ref<'loading' | 'ready' | 'error'>('loading')
const errorTitle = ref('3D 形象未就绪')
const errorMsg = ref('')
const errorDetail = ref('')
const errorCode = ref<VrmResolveErrorCode | 'load_failed' | ''>('')
const currentEmotion = ref<string>('neutral')
const currentIntensity = ref(0.5)

let renderer: VRMRenderer | null = null
let sampler: AlphaSampler | null = null
let initialReadySent = false
/** 组件是否已卸载（异步加载/解析回来后若已卸载则不再注册总线/监听，防泄漏） */
let unmounted = false
const cleanupHandlers: Array<() => void> = []
let onResize: (() => void) | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

/** 当前实例应加载的 VRM 路径：非 active 用自己的；active 用当前灵魂的 */
const effectiveModelPath = computed<string>(() => {
  if (props.modelPath !== undefined) return normalizeVrmModelPath(props.modelPath)
  return normalizeVrmModelPath(cfg.soul?.avatar.vrm_model_path ?? '')
})

function prefKey(): string {
  // 与 Live2D 的模型偏好 key 区分开（Live2D key 是模型指纹，VRM 用角色 id）
  return `vrm:${props.characterId}`
}

/** active 路径模型（重新）载入后重报 Stage，让 active 热切换后重连 WindowInteraction */
function reemitReadyForStage(): void {
  if (!props.isActive) return
  if (!renderer || !sampler || !initialReadySent) return
  emit('ready', { characterId: props.characterId, renderer, sampler })
}

/** 广播头部锚点，让对话气泡跟随 3D 形象头顶（仅 active） */
function emitHeadPos(): void {
  if (!props.isActive) return
  const a = renderer?.getHeadAnchor()
  if (a) bus.emit('avatar:head-pos', a)
}

function persistAvatarPref(): void {
  if (!props.isActive || !renderer) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    if (!renderer) return
    const off = renderer.getOffset()
    void window.api.models.setPreference({
      character_id: prefKey(),
      scale: renderer.getScaleHint(),
      offset_x: off.x,
      offset_y: off.y,
    })
  }, 500)
}

function setResolveError(code: VrmResolveErrorCode, reason: string): void {
  errorCode.value = code
  errorDetail.value = reason
  if (code === 'empty') {
    errorTitle.value = '还没有选择 3D 模型'
    errorMsg.value =
      '当前灵魂使用 VRM 3D 形象，但还没有选择模型文件。打开 设置 → 立绘 → 3D 形象 选择 .vrm 文件，或点下方按钮切回 2D Live2D 形象。'
  } else if (code === 'not_found') {
    errorTitle.value = '找不到 3D 模型文件'
    errorMsg.value = `${reason}。请在 设置 → 立绘 → 3D 形象 重新选择模型，或切回 2D 形象。`
  } else {
    errorTitle.value = '3D 模型不可用'
    errorMsg.value = reason
  }
}

function setLoadError(msg: string): void {
  errorCode.value = 'load_failed'
  errorTitle.value = '3D 模型加载失败'
  errorDetail.value = msg
  errorMsg.value = `VRM 加载失败：${msg}。请确认文件是有效的 VRM 0.x / 1.0 模型，或在 设置 → 立绘 里换一个模型。`
}

/** 解析 + 加载当前灵魂的 VRM 模型（缺模型 → error 卡片 + 明确提示，绝不白屏） */
async function pickAndLoad(): Promise<void> {
  if (!renderer) return
  status.value = 'loading'
  errorCode.value = ''
  errorMsg.value = ''
  errorDetail.value = ''
  try {
    const wanted = effectiveModelPath.value
    const resolved = await window.api.vrm.resolve(wanted)
    if (!resolved.ok) {
      renderer.clearModel()
      setResolveError(resolved.code, resolved.reason)
      status.value = 'error'
      console.warn('[vrm] resolve failed:', resolved.code, resolved.reason)
      bus.emit('avatar:model-error', { reason: resolved.reason })
      return
    }
    let scale = 1
    let offsetX = 0
    let offsetY = 0
    try {
      const pref = await window.api.models.getPreference(prefKey())
      if (pref) {
        scale = pref.scale
        offsetX = pref.offset_x ?? 0
        offsetY = pref.offset_y
      }
    } catch {
      /* 偏好读取失败不影响加载 */
    }
    await renderer.loadModel(resolved.file_url, { scale, offsetX, offsetY })
    if (!renderer || !renderer.hasModel()) return
    status.value = 'ready'
    // active 热切换 / reload 后重报 Stage（重连 WindowInteraction 到当前 active；非 active 内部自动跳过）
    reemitReadyForStage()
    emitHeadPos()
    setTimeout(emitHeadPos, 250)
    bus.emit('avatar:model-loaded', {
      model_path: resolved.absolute_path,
      cubism: 'cubism4',
    })
  } catch (e) {
    console.error('[vrm] load failed', e)
    const msg = e instanceof Error ? e.message : String(e)
    setLoadError(msg)
    status.value = 'error'
    bus.emit('avatar:model-error', { reason: msg })
    if (props.isActive) {
      bus.emit('ui:toast', {
        kind: 'error',
        message: `3D 形象加载失败：${msg.slice(0, 80)}`,
        ttl_ms: 8000,
      })
    }
  }
}

function openSettingsForModel(): void {
  bus.emit('ui:open-settings', { tab: 'avatar' })
}

async function switchBackTo2D(): Promise<void> {
  const ok = await switchAvatarType('live2d')
  if (ok) {
    bus.emit('ui:toast', { kind: 'success', message: '已切回 2D Live2D 形象', ttl_ms: 2500 })
  } else {
    bus.emit('ui:toast', { kind: 'error', message: '切回 2D 形象失败，请重试', ttl_ms: 4000 })
  }
}

onMounted(async () => {
  if (!canvasRef.value || !rootRef.value) return
  const { offsetWidth: w, offsetHeight: h } = rootRef.value
  renderer = new VRMRenderer({
    canvas: canvasRef.value,
    width: w || window.innerWidth || 1,
    height: h || window.innerHeight || 1,
  })

  await pickAndLoad()
  if (unmounted || !renderer) return
  sampler = new AlphaSampler(renderer)

  // 上报 sampler/renderer 给父级 VRMStage 装配窗口级 WindowInteraction
  emit('ready', { characterId: props.characterId, renderer, sampler })
  initialReadySent = true
  emitHeadPos()
  setTimeout(emitHeadPos, 250)

  // 嘴型驱动（与 Live2D 同一组总线事件）—— 仅 active 响应
  const lipsyncHandler = ({ value }: { value: number }): void => {
    if (!props.isActive) return
    renderer?.setLipsync(value)
  }
  bus.on('avatar:lipsync', lipsyncHandler)

  const vowelHandler = (wts: { A: number; E: number; I: number; O: number; U: number }): void => {
    if (!props.isActive) return
    renderer?.setVowelWeights(wts)
  }
  bus.on('avatar:vowel-weights', vowelHandler)

  // 情绪 → VRM 表情 + 程序化小动作
  const emotionHandler = ({ emotion, intensity }: { emotion: string; intensity: number }): void => {
    if (!props.isActive) return
    currentEmotion.value = emotion
    currentIntensity.value = intensity
    renderer?.setEmotion(emotion, intensity, { gesture: true })
  }
  bus.on('brain:emotion-changed', emotionHandler)

  // 鼠标移动 → 视线跟随（VRMLookAt.target）+ 进入立绘区的小反应
  let wasInside = false
  let lastHoverReactAt = Date.now()
  const HOVER_REACT_COOLDOWN_MS = 12_000
  const pointerHandler = ({ inside, x, y }: { inside: boolean; x: number; y: number }): void => {
    if (!props.isActive || !renderer) return
    renderer.setPointerFromClient(x, y, window.innerWidth, window.innerHeight)
    if (inside && !wasInside) {
      const now = Date.now()
      if (now - lastHoverReactAt > HOVER_REACT_COOLDOWN_MS && Math.random() < 0.5) {
        lastHoverReactAt = now
        renderer.playGesture('hover_react')
      }
    }
    wasInside = inside
  }
  bus.on('avatar:mouse-inside', pointerHandler)

  cleanupHandlers.push(() => {
    bus.off('avatar:lipsync', lipsyncHandler)
    bus.off('avatar:vowel-weights', vowelHandler)
    bus.off('brain:emotion-changed', emotionHandler)
    bus.off('avatar:mouse-inside', pointerHandler)
  })

  // 窗口尺寸响应（节流）
  onResize = (): void => {
    if (!renderer || !rootRef.value) return
    renderer.resize(rootRef.value.offsetWidth, rootRef.value.offsetHeight)
    emitHeadPos()
  }
  window.addEventListener('resize', onResize)
})

// 模型路径变化（active 灵魂切换 / 角色元数据变化 / 清空模型）→ 重载
watch(effectiveModelPath, async (p, prev) => {
  if (!renderer) return
  if (p === prev) return
  await pickAndLoad()
})

// active 热切换（多 VRM 同框）：
// 1) 重报 ready 让 Stage 把 WindowInteraction / activeRenderer 接到本实例（模型路径相同时不会触发重载）
// 2) 让气泡锚点跟随新 active
watch(
  () => props.isActive,
  (now) => {
    if (!now) return
    reemitReadyForStage()
    emitHeadPos()
    setTimeout(emitHeadPos, 150)
  },
)

// 强制 reload 总线（动作工坊保存 / Heal / 菜单重载模型）
const onReloadModel = (): void => {
  if (renderer) void pickAndLoad()
}
bus.on('avatar:reload-model', onReloadModel)

// 缩放 / 拖动（与 Live2DInstance 同一组 bus 通道 + 同样的节流持久化语义）
const onZoom = (payload: { delta: number; reset?: boolean }): void => {
  if (!renderer || !props.isActive) return
  if (payload.reset) {
    renderer.applyScaleHint(1.0)
    const o = renderer.getOffset()
    renderer.nudgeOffset(-o.x, -o.y)
  } else {
    renderer.applyScaleHint(renderer.getScaleHint() + payload.delta)
  }
  persistAvatarPref()
  emitHeadPos()
}
bus.on('avatar:zoom', onZoom)

const onMove = (payload: { dx: number; dy: number }): void => {
  if (!renderer || !props.isActive) return
  renderer.nudgeOffset(payload.dx, payload.dy)
  persistAvatarPref()
  emitHeadPos()
}
bus.on('avatar:move', onMove)

onBeforeUnmount(() => {
  unmounted = true
  bus.off('avatar:reload-model', onReloadModel)
  bus.off('avatar:zoom', onZoom)
  bus.off('avatar:move', onMove)
  for (const cleanup of cleanupHandlers) cleanup()
  cleanupHandlers.length = 0
  if (saveTimer) clearTimeout(saveTimer)
  if (onResize) {
    window.removeEventListener('resize', onResize)
    onResize = null
  }
  renderer?.destroy()
  sampler?.destroy()
  renderer = null
  sampler = null
})
</script>

<template>
  <div
    ref="rootRef"
    class="vrm-instance"
    :data-state="status"
    :data-emotion="currentEmotion"
    :data-active="isActive ? 'true' : 'false'"
    :data-character-id="characterId"
    :data-vrm-code="errorCode"
    :style="{
      '--emotion-intensity': currentIntensity,
      '--visual-scale': visualState.scale,
      '--visual-opacity': visualState.opacity,
      '--visual-saturate': visualState.saturate,
      left: layoutHint.leftPercent + '%',
      width: layoutHint.widthPercent + '%',
      top: layoutHint.topPercent + '%',
      height: layoutHint.heightPercent + '%',
    }"
  >
    <canvas ref="canvasRef" class="vrm-canvas" />
    <transition name="shimmer">
      <div v-if="status === 'loading'" class="shimmer-veil">
        <div class="shimmer-pulse"></div>
      </div>
    </transition>
    <div v-if="status === 'loading'" class="overlay">
      <span class="dot" />正在召唤 3D 形象……
    </div>
    <!-- 缺模型 / 加载失败：明确提示卡片（不是白屏），active 时给一键去设置 / 切回 2D -->
    <div v-else-if="status === 'error'" class="vrm-error-card" role="alert">
      <div class="vrm-error-icon">🧊</div>
      <div class="vrm-error-body">
        <div class="vrm-error-title">{{ errorTitle }}</div>
        <div class="vrm-error-msg">{{ errorMsg }}</div>
        <div v-if="errorDetail && errorDetail !== errorMsg" class="vrm-error-detail">
          详情：{{ errorDetail }}
        </div>
        <div v-if="isActive" class="vrm-error-actions">
          <button class="vrm-btn primary" @click="openSettingsForModel">去设置选择模型</button>
          <button class="vrm-btn" @click="switchBackTo2D">切回 2D 形象</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vrm-instance {
  position: absolute;
  background: transparent;
  /* 命中检测走主进程 cursor poll + AlphaSampler（与 Live2DInstance 同机制） */
  pointer-events: none;
  transform-origin: 50% 90%;
  transform: scale(var(--visual-scale, 1));
  opacity: var(--visual-opacity, 1);
  transition:
    transform var(--duration-normal) var(--ease-in-out),
    opacity var(--duration-normal) var(--ease-in-out);
}
.vrm-canvas {
  width: 100%;
  height: 100%;
  display: block;
  background: transparent;
  pointer-events: none;
  transition: opacity var(--duration-normal) var(--ease-in-out);
  transition:
    filter var(--duration-normal) var(--ease-in-out),
    opacity var(--duration-normal) var(--ease-in-out);
  filter: drop-shadow(0 12px 24px oklch(0% 0 0 / 0.28))
          drop-shadow(0 4px 8px oklch(0% 0 0 / 0.18))
          saturate(var(--visual-saturate, 1));
}
.vrm-instance[data-state='loading'] .vrm-canvas {
  opacity: 0.3;
}

/* 切换过渡 shimmer（同 Live2DInstance 视觉语言） */
.shimmer-veil {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 5;
  overflow: hidden;
}
.shimmer-pulse {
  position: absolute;
  inset: 20% 25%;
  border-radius: 50%;
  background: radial-gradient(circle, var(--color-accent-soft) 0%, transparent 70%);
  animation: shimmer-breath 1.5s var(--ease-in-out) infinite;
  filter: blur(20px);
  opacity: 0.5;
}
@keyframes shimmer-breath {
  0%, 100% { transform: scale(0.85); opacity: 0.3; }
  50% { transform: scale(1.05); opacity: 0.7; }
}
.shimmer-enter-active,
.shimmer-leave-active {
  transition: opacity var(--duration-normal) var(--ease-in-out);
}
.shimmer-enter-from,
.shimmer-leave-to {
  opacity: 0;
}
.overlay {
  position: absolute;
  inset: auto 16px 16px 16px;
  padding: 8px 12px;
  background: var(--color-bubble);
  color: var(--color-bubble-text);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  box-shadow: var(--shadow-sm);
  pointer-events: none;
  width: fit-content;
  margin: 0 auto;
}
.dot {
  width: 6px;
  height: 6px;
  background: var(--color-accent);
  border-radius: 999px;
  animation: pulse 1s var(--ease-out-expo) infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 0.4; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1.15); }
}

/* 缺模型 / 加载失败提示卡片 */
.vrm-error-card {
  position: absolute;
  left: 50%;
  bottom: 14%;
  transform: translateX(-50%);
  display: flex;
  gap: 12px;
  align-items: flex-start;
  max-width: min(560px, 86%);
  padding: 14px 16px;
  background: var(--color-bubble);
  color: var(--color-bubble-text);
  border: 1px solid var(--color-bubble-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(14px) saturate(1.4);
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  pointer-events: auto;
}
.vrm-error-icon {
  font-size: 26px;
  line-height: 1.1;
  flex: none;
}
.vrm-error-body {
  min-width: 0;
}
.vrm-error-title {
  font-size: var(--text-sm);
  font-weight: 700;
  margin-bottom: 4px;
}
.vrm-error-msg {
  font-size: var(--text-xs);
  line-height: 1.55;
  color: var(--color-muted);
  word-break: break-word;
}
.vrm-error-detail {
  margin-top: 4px;
  font-size: 11px;
  color: var(--color-muted);
  opacity: 0.8;
  word-break: break-all;
}
.vrm-error-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.vrm-btn {
  padding: 6px 12px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 500;
  border: 1px solid var(--color-bubble-border);
  background: var(--color-bubble-surface);
  color: var(--color-bubble-text);
  cursor: pointer;
  transition: background var(--duration-fast);
}
.vrm-btn:hover {
  background: var(--color-bubble-surface-hover);
}
.vrm-btn.primary {
  background: var(--color-accent);
  color: var(--color-accent-text);
  border-color: transparent;
  font-weight: 600;
}
.vrm-btn.primary:hover {
  background: var(--color-accent-hover);
}
</style>
