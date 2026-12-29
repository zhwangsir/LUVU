<script setup lang="ts">
/**
 * VRMStage — 3D 舞台「协调器」（v0.24，与 Live2DStage 同构）。
 *
 * - 单灵魂：只渲染 active 角色的 VRM 形象（1 个 WebGLRenderer）
 * - 多灵魂同框（成本可控的扩展）：mounted 里显式标了 avatar_type='vrm' 且带 vrm_model_path 的角色
 *   也会上 3D 舞台，按 computeInstanceLayout 横排等分 + computeVisualState 视觉降级。
 *   不与 Live2D 混排（active 是 Live2D 时 App 挂的是 Live2DStage，原路径一行不变）。
 * - 窗口级 WindowInteraction 只接 active 实例的 sampler（与 Live2DStage 完全相同）。
 * - 容器 class 必须是 `vrm-stage` —— window-interaction.ts isOverUiElement() 靠它放行透明区穿透。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { VRMRenderer } from '../render/vrm-renderer'
import type { AlphaSampler } from '../interaction/alpha-hit'
import type { BehaviorPlan } from '@shared/attention'
import type { Character } from '@shared/character'
import type { VrmDebugHandle } from '@shared/vrm'
import { WindowInteraction } from '../interaction/window-interaction'
import { executePlan } from '../plan-executor'
import { computeInstanceLayout, computeVisualState } from '../layout'
import { useCharacterStore } from '../../infra/stores/character'
import { bus } from '../../infra/eventbus'
import VRMInstance from './VRMInstance.vue'

const props = defineProps<{
  passthroughEnabled?: boolean
}>()

const character = useCharacterStore()
const containerRef = ref<HTMLDivElement | null>(null)

let interaction: WindowInteraction | null = null
/** 当前 active 实例的 VRMRenderer —— plan-executor 执行 BehaviorPlan 时需要（换表情/视线/动作/说话） */
let activeRenderer: VRMRenderer | null = null

const passthrough = computed(() => props.passthroughEnabled !== false)

/**
 * 要渲染的 VRM 实例列表：
 * - active 永远上 3D 舞台（缺模型时由 VRMInstance 显示明确提示卡片）
 * - 非 active 只有显式配置为 VRM 的 mounted 角色才同框（默认没有 → 单灵魂）
 */
const renderList = computed<Character[]>(() => {
  const active = character.active
  if (!active) return []
  const mounted = character.mounted.length > 0 ? character.mounted : [active]
  const list = mounted.filter(
    (c) => c.id === active.id || (c.avatar_type === 'vrm' && !!c.vrm_model_path),
  )
  return list.length > 0 ? list : [active]
})

function isActiveChar(c: Character): boolean {
  return c.id === character.active?.id
}

/** instance 渲染就绪 → 仅用 active instance 的 sampler 装配窗口级 WindowInteraction */
function onInstanceReady(payload: {
  characterId: string
  renderer: VRMRenderer
  sampler: AlphaSampler
}): void {
  if (payload.characterId !== (character.active?.id ?? '')) return
  if (!containerRef.value) return
  activeRenderer = payload.renderer
  interaction?.destroy()
  interaction = new WindowInteraction({
    container: containerRef.value,
    sampler: payload.sampler,
    renderer: payload.renderer,
    passthroughEnabled: () => passthrough.value,
  })
}

/** 主体性 BehaviorPlan 执行（主动说话 / 换情绪 / 瞥屏 / 动作）—— 与 Live2DStage 同一入口 */
const onExecutePlan = ({ plan }: { plan: BehaviorPlan }): void => {
  if (!activeRenderer || !containerRef.value) return
  void executePlan(plan, { renderer: activeRenderer, container: containerRef.value })
}
bus.on('attention:execute-plan', onExecutePlan)

watch(passthrough, (on) => {
  interaction?.forceInteractive(!on)
})

/** active 热切换：旧 renderer / WindowInteraction 立即断开，新 active 载完 re-emit('ready') 重连 */
watch(
  () => character.active?.id ?? null,
  () => {
    activeRenderer = null
    interaction?.destroy()
    interaction = null
  },
)

// 调试/验收句柄（只读状态 + 走总线注入测试事件），VRMStage 卸载时移除
let debugHandle: VrmDebugHandle | null = null
onMounted(() => {
  if (typeof window === 'undefined') return
  debugHandle = {
    getState: () => activeRenderer?.getDebugState() ?? null,
    emit: (event, payload) => {
      bus.emit(event as never, payload as never)
    },
    playGesture: (name) => activeRenderer?.playGesture(name) ?? false,
    playAnimation: (name) => activeRenderer?.playAnimation(name) ?? false,
  }
  window.__luvuVrm = debugHandle
})

onBeforeUnmount(() => {
  bus.off('attention:execute-plan', onExecutePlan)
  interaction?.destroy()
  interaction = null
  activeRenderer = null
  if (debugHandle && typeof window !== 'undefined' && window.__luvuVrm === debugHandle) {
    delete window.__luvuVrm
  }
  debugHandle = null
})
</script>

<template>
  <div ref="containerRef" class="vrm-stage">
    <VRMInstance
      v-for="(c, i) in renderList"
      :key="c.id"
      :character-id="c.id"
      :is-active="isActiveChar(c)"
      :layout-hint="computeInstanceLayout(renderList.length, i)"
      :visual-state="computeVisualState(isActiveChar(c), renderList.length > 1)"
      :model-path="isActiveChar(c) ? undefined : c.vrm_model_path"
      @ready="onInstanceReady"
    />
  </div>
</template>

<style scoped>
.vrm-stage {
  position: absolute;
  inset: 0;
  background: transparent;
}
</style>
