import { describe, expect, it } from 'vitest'
import {
  VoiceActivityDetector,
  cancelVoiceListenRequest,
  consumeVoiceListenRequest,
  requestVoiceListen,
} from './barge-in'

describe('VoiceActivityDetector（第一版 barge-in 能量 VAD）', () => {
  it('宽限期（350ms）内即使很响也不触发', () => {
    const d = new VoiceActivityDetector()
    d.reset(0)
    expect(d.push(0.5, 100)).toBe(false)
    expect(d.push(0.5, 300)).toBe(false)
    expect(d.push(0.5, 349)).toBe(false)
  })

  it('宽限期后连续人声满 180ms 触发一次，之后不再重复触发', () => {
    const d = new VoiceActivityDetector()
    d.reset(0)
    expect(d.push(0.05, 400)).toBe(false) // speechStart=400
    expect(d.push(0.05, 500)).toBe(false)
    expect(d.push(0.05, 579)).toBe(false)
    expect(d.push(0.05, 580)).toBe(true) // 180ms
    expect(d.push(0.9, 700)).toBe(false)
    expect(d.push(0.9, 900)).toBe(false)
  })

  it('中间掉到阈值以下会重新计时（短爆音/咔哒声不误触发）', () => {
    const d = new VoiceActivityDetector()
    d.reset(0)
    expect(d.push(0.1, 400)).toBe(false)
    expect(d.push(0.1, 500)).toBe(false)
    expect(d.push(0.01, 560)).toBe(false) // 低于阈值 → 重置
    expect(d.push(0.1, 600)).toBe(false) // 重新开始计时
    expect(d.push(0.1, 770)).toBe(false)
    expect(d.push(0.1, 780)).toBe(true) // 600+180
  })

  it('环境底噪永远不触发', () => {
    const d = new VoiceActivityDetector()
    d.reset(0)
    for (let t = 0; t <= 3000; t += 43) {
      expect(d.push(0.008, t)).toBe(false)
    }
  })

  it('支持自定义阈值/时长/宽限期', () => {
    const d = new VoiceActivityDetector({ threshold: 0.2, minSpeechMs: 50, graceMs: 100 })
    d.reset(0)
    expect(d.push(0.1, 200)).toBe(false) // 低于自定义阈值
    expect(d.push(0.25, 220)).toBe(false)
    expect(d.push(0.25, 270)).toBe(true)
  })
})

describe('打断→聆听请求交接 flag', () => {
  it('request → consume 只消费一次；cancel 后不会误触发', () => {
    cancelVoiceListenRequest()
    expect(consumeVoiceListenRequest()).toBe(false)
    requestVoiceListen()
    expect(consumeVoiceListenRequest()).toBe(true)
    expect(consumeVoiceListenRequest()).toBe(false)
    requestVoiceListen()
    cancelVoiceListenRequest()
    expect(consumeVoiceListenRequest()).toBe(false)
  })
})
