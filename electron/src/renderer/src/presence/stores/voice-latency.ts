/**
 * 语音链路延迟采集（v0.24）—— 只记录最近一轮，供 设置→声音 与服务状态提示显示。
 *
 * 时间轴（performance.now() 单调时钟，ms）：
 *   recordStartAt → recordStopAt → asrDoneAt → llmFirstTokenAt → llmDoneAt → playbackStartAt → playbackEndAt
 *
 * 四段核心延迟：
 *   asrMs              录音结束 → 识别出文本（含录音编码 + IPC + 远程 ASR）
 *   asrToLlmFirstMs    识别完成 → LLM 首字（含 RAG 检索 + 工具检索 + LLM 首 token）
 *   llmDoneToPlaybackMs LLM 完成 → 第一段音频实际开始播放（负数=首句 TTS 在 LLM 结束前已开播）
 *   totalMs            整轮总时长：停止录音 → 播报结束（被打断则到打断时刻）
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { bus } from '../../infra/eventbus'

export interface VoiceLatencyRound {
  recordStartAt?: number
  recordStopAt?: number
  asrDoneAt?: number
  asrMs?: number
  asrText?: string
  asrError?: string
  llmFirstTokenAt?: number
  asrToLlmFirstMs?: number
  llmDoneAt?: number
  llmDoneToPlaybackMs?: number
  playbackStartAt?: number
  playbackEndAt?: number
  totalMs?: number
  totalFromRecordStartMs?: number
  interrupted?: boolean
  interruptedBy?: string
  ttsError?: string
  updatedAt: number
}

function roundMs(v: number): number {
  return Math.round(v)
}

export const useVoiceLatencyStore = defineStore('voice-latency', () => {
  const last = ref<VoiceLatencyRound | null>(null)
  let bound = false

  function patch(p: Partial<VoiceLatencyRound>): VoiceLatencyRound | null {
    if (!last.value) return null
    last.value = { ...last.value, ...p, updatedAt: Date.now() }
    return last.value
  }

  function activeOpenRound(): VoiceLatencyRound | null {
    const r = last.value
    if (!r || !r.recordStopAt || !r.asrDoneAt || r.asrError) return null
    if (r.playbackEndAt !== undefined || r.interrupted || r.ttsError) return null
    return r
  }

  /** InputBar：开始录音（创建新一轮） */
  function onRecordStart(): void {
    last.value = { recordStartAt: performance.now(), updatedAt: Date.now() }
  }

  /** InputBar：停止录音（进入识别） */
  function onRecordStop(): void {
    const r = last.value
    if (!r || r.recordStopAt !== undefined) return
    patch({ recordStopAt: performance.now() })
  }

  /** InputBar：ASR 返回文本 */
  function onAsrDone(text: string): void {
    const r = last.value
    if (!r) return
    const now = performance.now()
    const asrMs = r.recordStopAt !== undefined ? roundMs(now - r.recordStopAt) : undefined
    patch({
      asrDoneAt: now,
      asrText: text.slice(0, 120),
      ...(asrMs !== undefined ? { asrMs } : {}),
    })
    console.log(`[voice-latency] asr-done recordStop→asr=${asrMs ?? '?'}ms text="${text.slice(0, 24)}"`)
  }

  /** InputBar：ASR 失败（清晰报错，不静默回退） */
  function onAsrError(reason: string): void {
    const r = last.value
    if (!r || r.recordStartAt === undefined || r.asrDoneAt !== undefined) return
    patch({ asrError: reason.slice(0, 240), updatedAt: Date.now() })
    console.log(`[voice-latency] asr-error: ${reason.slice(0, 120)}`)
  }

  /** speech store：第一段音频实际开始播放 */
  function onPlaybackStart(): void {
    const r = activeOpenRound()
    if (!r || r.playbackStartAt !== undefined) return
    const now = performance.now()
    const p: Partial<VoiceLatencyRound> = { playbackStartAt: now }
    if (r.llmDoneAt !== undefined) {
      p.llmDoneToPlaybackMs = roundMs(now - r.llmDoneAt)
    }
    patch(p)
    console.log(
      `[voice-latency] playback-start${r.llmDoneAt !== undefined ? ` after llmDone=${roundMs(now - r.llmDoneAt)}ms` : ' (before llmDone)'}`,
    )
  }

  /** speech store：本轮最后一段音频自然播完 */
  function onPlaybackEnd(): void {
    const r = activeOpenRound()
    if (!r || r.playbackStartAt === undefined) return
    const now = performance.now()
    const r2 = patch({
      playbackEndAt: now,
      ...(r.recordStopAt !== undefined ? { totalMs: roundMs(now - r.recordStopAt) } : {}),
      ...(r.recordStartAt !== undefined
        ? { totalFromRecordStartMs: roundMs(now - r.recordStartAt) }
        : {}),
    })
    if (r2) console.log(`[voice-latency] round-complete ${JSON.stringify(voiceSummary(r2))}`)
  }

  /** speech store：播放被打断（barge-in / 用户点麦克风 / 新一轮） */
  function onInterrupted(reason: string): void {
    const r = activeOpenRound()
    if (!r || r.playbackStartAt === undefined) return
    const now = performance.now()
    const r2 = patch({
      playbackEndAt: now,
      interrupted: true,
      interruptedBy: reason,
      ...(r.recordStopAt !== undefined ? { totalMs: roundMs(now - r.recordStopAt) } : {}),
      ...(r.recordStartAt !== undefined
        ? { totalFromRecordStartMs: roundMs(now - r.recordStartAt) }
        : {}),
    })
    if (r2) console.log(`[voice-latency] round-interrupted(${reason}) ${JSON.stringify(voiceSummary(r2))}`)
  }

  /** speech store：远程 TTS 失败（无音频可播） */
  function onTtsError(reason: string): void {
    const r = activeOpenRound()
    if (!r || r.playbackStartAt !== undefined) return
    patch({ ttsError: reason.slice(0, 240) })
    console.log(`[voice-latency] tts-error: ${reason.slice(0, 120)}`)
  }

  /** 监听对话事件：只对「语音轮」记录 LLM 首字 / 完成 */
  function bootstrap(): void {
    if (bound) return
    bound = true
    bus.on('brain:reply-token', () => {
      const r = activeOpenRound()
      if (!r || r.llmFirstTokenAt !== undefined || r.asrDoneAt === undefined) return
      const now = performance.now()
      const ms = roundMs(now - r.asrDoneAt)
      patch({ llmFirstTokenAt: now, asrToLlmFirstMs: ms })
      console.log(`[voice-latency] llm-first asrDone→firstToken=${ms}ms`)
    })
    bus.on('brain:reply-end', () => {
      const r = activeOpenRound()
      if (!r || r.llmFirstTokenAt === undefined || r.llmDoneAt !== undefined) return
      const now = performance.now()
      const p: Partial<VoiceLatencyRound> = { llmDoneAt: now }
      if (r.playbackStartAt !== undefined) {
        p.llmDoneToPlaybackMs = roundMs(r.playbackStartAt - now)
      }
      patch(p)
    })
    bus.on('brain:reply-error', ({ error }) => {
      const r = activeOpenRound()
      if (!r) return
      patch({ asrError: `LLM 失败: ${error.slice(0, 200)}`, updatedAt: Date.now() })
    })
  }

  return {
    last,
    bootstrap,
    onRecordStart,
    onRecordStop,
    onAsrDone,
    onAsrError,
    onPlaybackStart,
    onPlaybackEnd,
    onInterrupted,
    onTtsError,
  }
})

/** 供日志/状态栏复用的精简摘要 */
export function voiceSummary(r: VoiceLatencyRound): Record<string, number | string | boolean | undefined> {
  return {
    asrMs: r.asrMs,
    asrToLlmFirstMs: r.asrToLlmFirstMs,
    llmDoneToPlaybackMs: r.llmDoneToPlaybackMs,
    totalMs: r.totalMs,
    totalFromRecordStartMs: r.totalFromRecordStartMs,
    interrupted: r.interrupted,
    asrError: r.asrError,
    ttsError: r.ttsError,
  }
}
