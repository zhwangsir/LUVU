/**
 * 语音识别会话（v0.24）—— 麦克风录音 → WAV 16k 单声道 → 主进程 ASR（OpenAI 兼容 /v1/audio/transcriptions）。
 *
 * 替代默认的 Web Speech API（可能走云端）：asr_provider='openai_compat' 时只走这条链路，
 * 失败时把主进程返回的清晰错误交给 UI，不静默回退到 Web Speech。
 *
 * 交互：点麦克风开始录音，再点一次结束并转写；最长 60s 自动结束。
 */

export interface VoiceAsrCallbacks {
  onStart?: () => void
  /** 停止录音、开始转写 */
  onStop?: () => void
  onFinal: (text: string) => void
  onError?: (reason: string) => void
  onEnd?: () => void
}

export interface VoiceAsrOptions {
  /** ISO 639-1 语言码（默认用配置 asr_language，通常 zh） */
  language?: string
  /** 最长录音时长，默认 60s */
  maxDurationMs?: number
}

const TARGET_SAMPLE_RATE = 16000
const MIN_DURATION_SEC = 0.25

/** 线性插值降采样到 16k（输入采样率 <= 16k 时原样返回） */
export function downsampleTo16k(samples: Float32Array, sampleRate: number): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate === TARGET_SAMPLE_RATE) {
    return samples
  }
  const ratio = sampleRate / TARGET_SAMPLE_RATE
  if (ratio < 1) return samples
  const outLen = Math.max(1, Math.floor(samples.length / ratio))
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(samples.length - 1, i0 + 1)
    const frac = pos - i0
    const a = samples[i0] ?? 0
    const b = samples[i1] ?? a
    out[i] = a + (b - a) * frac
  }
  return out
}

/** Float32 PCM [-1,1] → 16-bit 单声道 WAV（44 字节头 + PCM 数据） */
export function encodeWavPcm16(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Uint8Array {
  const dataBytes = samples.length * 2
  const buf = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buf)
  const writeStr = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)
  let off = 44
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(off, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true)
    off += 2
  }
  return new Uint8Array(buf)
}

/** 字节 → base64（分块避免 String.fromCharCode 爆栈） */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export class VoiceAsrSession {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private gain: GainNode | null = null
  private chunks: Float32Array[] = []
  private sampleRate = 48000
  private active = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private cbs: VoiceAsrCallbacks
  private opts: VoiceAsrOptions

  constructor(callbacks: VoiceAsrCallbacks, opts: VoiceAsrOptions = {}) {
    this.cbs = callbacks
    this.opts = opts
  }

  static isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof AudioContext !== 'undefined'
    )
  }

  async start(): Promise<void> {
    if (this.active) return
    if (!VoiceAsrSession.isSupported()) {
      this.cbs.onError?.('当前环境不支持麦克风录音（需要 getUserMedia + Web Audio）')
      return
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    })
    const ctx = new AudioContext()
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume()
      } catch {
        /* skip */
      }
    }
    this.stream = stream
    this.ctx = ctx
    this.sampleRate = ctx.sampleRate
    this.chunks = []
    const source = ctx.createMediaStreamSource(stream)
    const processor = ctx.createScriptProcessor(4096, 1, 1)
    const gain = ctx.createGain()
    gain.gain.value = 0 // 不把麦克风回放到扬声器
    processor.onaudioprocess = (ev): void => {
      if (!this.active) return
      this.chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)))
    }
    source.connect(processor)
    processor.connect(gain)
    gain.connect(ctx.destination)
    this.source = source
    this.processor = processor
    this.gain = gain
    this.active = true
    this.cbs.onStart?.()
    const maxMs = this.opts.maxDurationMs ?? 60_000
    this.timer = setTimeout(() => {
      void this.stop()
    }, maxMs)
  }

  /** 停止录音 → 编码 WAV → 调主进程 ASR → onFinal/onError；可重复调用安全 */
  async stop(): Promise<void> {
    if (!this.active) return
    this.active = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const chunks = this.chunks
    const sampleRate = this.sampleRate
    this.chunks = []
    this.teardown()
    this.cbs.onStop?.()
    try {
      const total = chunks.reduce((n, c) => n + c.length, 0)
      const merged = new Float32Array(total)
      let off = 0
      for (const c of chunks) {
        merged.set(c, off)
        off += c.length
      }
      if (merged.length / sampleRate < MIN_DURATION_SEC) {
        this.cbs.onError?.('录音太短（不到 0.25 秒），请再试一次')
        return
      }
      const pcm = downsampleTo16k(merged, sampleRate)
      const wav = encodeWavPcm16(pcm, TARGET_SAMPLE_RATE)
      const payload: { audio_base64: string; mime: string; language?: string } = {
        audio_base64: bytesToBase64(wav),
        mime: 'audio/wav',
      }
      const lang = this.opts.language?.trim()
      if (lang) payload.language = lang
      const r = await window.api.asr.transcribe(payload)
      if (r.ok && r.text && r.text.trim()) {
        this.cbs.onFinal(r.text.trim())
      } else {
        this.cbs.onError?.(r.reason ?? 'ASR 识别失败')
      }
    } catch (e) {
      this.cbs.onError?.(e instanceof Error ? e.message : String(e))
    } finally {
      this.cbs.onEnd?.()
    }
  }

  abort(): void {
    this.active = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.chunks = []
    this.teardown()
  }

  isActive(): boolean {
    return this.active
  }

  private teardown(): void {
    try {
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
    if (ctx) {
      void ctx.close().catch(() => {})
    }
  }
}
