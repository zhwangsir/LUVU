/**
 * 第一版语音打断（barge-in）—— 仅做「播报中检测到人声 → 立即停止播放并转入聆听」。
 *
 * 不包含全双工回声消除（AEC）。判定 = RMS 能量 VAD：
 *   - 播放开始后启动麦克风监听（与播报并行，不阻塞出声）；
 *   - 启动后先忽略 graceMs（默认 350ms）的瞬态/爆音；
 *   - 之后要求 RMS 连续 >= threshold（默认 0.045）达到 minSpeechMs（默认 180ms）才触发一次；
 *   - 中间任何一帧低于阈值就重新计时（避免单次爆音/短噪声误触发）。
 *
 * 已知限制：外放时 LUVU 自己的播报声可能泄漏进麦克风造成自打断（建议戴耳机；可在
 * 设置→声音 关闭 voice_barge_in 或降低/提高阈值）；暂不支持「边说边识别」全双工。
 */
import { bus } from '../../infra/eventbus'

export interface VoiceActivityDetectorOptions {
  /** RMS 阈值（float 采样 [-1,1]）：正常说话 0.02~0.15，环境噪声通常 <0.01 */
  threshold?: number
  /** 连续超过阈值多久才算「开始说话」（ms） */
  minSpeechMs?: number
  /** 监听启动后的宽限期（ms），忽略启动瞬态 */
  graceMs?: number
}

/** 纯逻辑 VAD —— 喂入每帧 RMS + 单调时间戳(ms)，判定一次打断触发（可单测） */
export class VoiceActivityDetector {
  private readonly threshold: number
  private readonly minSpeechMs: number
  private readonly graceMs: number
  private startedAt: number | null = null
  private speechStartAt: number | null = null
  private triggered = false

  constructor(opts: VoiceActivityDetectorOptions = {}) {
    this.threshold = opts.threshold ?? 0.045
    this.minSpeechMs = opts.minSpeechMs ?? 180
    this.graceMs = opts.graceMs ?? 350
  }

  /** 每轮监听开始时重置 */
  reset(nowMs: number): void {
    this.startedAt = nowMs
    this.speechStartAt = null
    this.triggered = false
  }

  /** 喂入一帧 RMS；返回 true 表示此刻触发打断（同一次监听只返回一次 true） */
  push(rms: number, nowMs: number): boolean {
    if (this.triggered) return false
    if (this.startedAt === null) this.startedAt = nowMs
    if (nowMs - this.startedAt < this.graceMs) return false
    if (rms >= this.threshold) {
      if (this.speechStartAt === null) this.speechStartAt = nowMs
      if (nowMs - this.speechStartAt >= this.minSpeechMs) {
        this.triggered = true
        return true
      }
    } else {
      this.speechStartAt = null
    }
    return false
  }
}

// 打断触发后需要把「开始录音」请求交接给 InputBar：用模块级 flag 防止 App 打开 InputBar
// （下一 tick 才挂载）时事件已经错过。
let listenRequested = false
export function requestVoiceListen(): void {
  listenRequested = true
}
export function consumeVoiceListenRequest(): boolean {
  const v = listenRequested
  listenRequested = false
  return v
}
export function cancelVoiceListenRequest(): void {
  listenRequested = false
}

export interface BargeInInfo {
  /** 触发时的 RMS 值 */
  rms: number
  /** 从监听开始到触发的时长（ms） */
  latencyMs: number
}

/** 播放期间运行的人声监测器：检测到连续人声后调用 onDetected，并自行停止 */
export class BargeInMonitor {
  private detector: VoiceActivityDetector
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private gain: GainNode | null = null
  private active = false
  private starting = false
  private startedAt = 0

  constructor(
    private onDetected: (info: BargeInInfo) => void,
    opts: VoiceActivityDetectorOptions = {},
  ) {
    this.detector = new VoiceActivityDetector(opts)
  }

  static isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof AudioContext !== 'undefined'
    )
  }

  async start(): Promise<void> {
    if (this.active || this.starting) return
    if (!BargeInMonitor.isSupported()) return
    this.starting = true
    let stream: MediaStream | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (!this.starting) {
        // start() 等待期间已被 stop()（播放提前结束/被打断）
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const ctx = new AudioContext()
      if (ctx.state === 'suspended') {
        try { await ctx.resume() } catch { /* skip */ }
      }
      if (!this.starting) {
        stream.getTracks().forEach((t) => t.stop())
        void ctx.close().catch(() => {})
        return
      }
      this.stream = stream
      this.ctx = ctx
      const source = ctx.createMediaStreamSource(stream)
      const processor = ctx.createScriptProcessor(2048, 1, 1)
      const gain = ctx.createGain()
      gain.gain.value = 0 // 只分析，不回放麦克风
      source.connect(processor)
      processor.connect(gain)
      gain.connect(ctx.destination)
      this.source = source
      this.processor = processor
      this.gain = gain
      this.active = true
      this.starting = false
      this.startedAt = performance.now()
      this.detector.reset(this.startedAt)
      processor.onaudioprocess = (ev): void => {
        if (!this.active) return
        const buf = ev.inputBuffer.getChannelData(0)
        let sum = 0
        for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!
        const rms = Math.sqrt(sum / buf.length)
        const now = performance.now()
        if (this.detector.push(rms, now)) {
          const info: BargeInInfo = { rms, latencyMs: Math.round(now - this.startedAt) }
          this.stop()
          this.onDetected(info)
        }
      }
    } catch (e) {
      // 麦克风不可用/被拒 → 静默放弃打断（不影响播放），仅 warn
      this.starting = false
      stream?.getTracks().forEach((t) => t.stop())
      console.warn('[barge-in] monitor unavailable:', e instanceof Error ? e.message : String(e))
      this.teardown()
    }
  }

  stop(): void {
    this.starting = false
    this.active = false
    this.teardown()
  }

  isActive(): boolean {
    return this.active
  }

  private teardown(): void {
    try {
      if (this.processor) this.processor.onaudioprocess = null
      this.processor?.disconnect()
      this.source?.disconnect()
      this.gain?.disconnect()
    } catch {
      /* skip */
    }
    this.processor = null
    this.source = null
    this.gain = null
    try {
      this.stream?.getTracks().forEach((t) => t.stop())
    } catch {
      /* skip */
    }
    this.stream = null
    const ctx = this.ctx
    this.ctx = null
    if (ctx) void ctx.close().catch(() => {})
  }
}
