import { describe, expect, it } from 'vitest'
import { bytesToBase64, downsampleTo16k, encodeWavPcm16 } from './voice-asr'

describe('voice-asr 纯函数', () => {
  it('downsampleTo16k：48k → 16k 长度 1/3，保持插值', () => {
    const input = new Float32Array(480)
    for (let i = 0; i < input.length; i++) input[i] = i / 480
    const out = downsampleTo16k(input, 48000)
    expect(out.length).toBe(160)
    expect(out[0]).toBeCloseTo(0, 6)
    expect(out[159]).toBeCloseTo((159 * 3) / 480, 5)
  })

  it('downsampleTo16k：已是 16k 原样返回', () => {
    const input = new Float32Array([0.1, 0.2])
    expect(downsampleTo16k(input, 16000)).toBe(input)
  })

  it('encodeWavPcm16：44 字节头 + 16bit LE 采样', () => {
    const wav = encodeWavPcm16(new Float32Array([0, 1, -1, 0.5]), 16000)
    expect(wav.length).toBe(44 + 8)
    const text = (off: number, len: number): string =>
      String.fromCharCode(...wav.subarray(off, off + len))
    expect(text(0, 4)).toBe('RIFF')
    expect(text(8, 4)).toBe('WAVE')
    expect(text(12, 4)).toBe('fmt ')
    expect(text(36, 4)).toBe('data')
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
    expect(view.getUint32(24, true)).toBe(16000) // sampleRate
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint16(34, true)).toBe(16) // bits
    expect(view.getUint32(40, true)).toBe(8) // data bytes
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(46, true)).toBe(32767)
    expect(view.getInt16(48, true)).toBe(-32768)
    expect(view.getInt16(50, true)).toBe(16384)
  })

  it('bytesToBase64：与 Buffer 编码一致', () => {
    const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0xff])
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
  })
})
