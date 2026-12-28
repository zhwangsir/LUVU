import { describe, expect, it, vi } from 'vitest'
import {
  VRM_TRACKED_EXPRESSIONS,
  createVrmExpressionChannel,
  emotionToVrmExpressions,
  toVrm0PresetName,
  vowelsToVrmMouth,
  type VrmBlendShapeMasterLike,
  type VrmExpressionManagerLike,
} from './vrm-expression'

describe('emotionToVrmExpressions — 情绪 → VRM 表情', () => {
  it('happy 映射到 happy + 少量 relaxed，按强度缩放', () => {
    const out = emotionToVrmExpressions('happy', 0.8)
    // strength = 0.3 + 0.7*0.8 = 0.86
    expect(out.happy).toBeCloseTo(0.86, 5)
    expect(out.relaxed).toBeCloseTo(0.2 * 0.86, 5)
  })

  it('各情绪映射到对应 VRM 预设表情', () => {
    expect(emotionToVrmExpressions('sad', 1).sad).toBeCloseTo(0.95, 5)
    expect(emotionToVrmExpressions('angry', 1).angry).toBeCloseTo(1, 5)
    expect(emotionToVrmExpressions('surprise', 1).surprised).toBeCloseTo(1, 5)
    expect(emotionToVrmExpressions('surprised', 1).surprised).toBeCloseTo(1, 5)
    const shy = emotionToVrmExpressions('shy', 1)
    expect(shy.happy).toBeGreaterThan(0.3)
    expect(shy.relaxed).toBeGreaterThan(0.3)
    expect(emotionToVrmExpressions('tease', 1).happy).toBeGreaterThan(0.5)
    expect(emotionToVrmExpressions('sleepy', 1).relaxed).toBeGreaterThan(0.5)
    expect(emotionToVrmExpressions('missing', 1).sad).toBeGreaterThan(0.4)
    expect(emotionToVrmExpressions('anxious', 1).sad).toBeGreaterThan(0.2)
  })

  it('neutral / calm / 未知情绪 → 空（清空情绪表情）', () => {
    expect(emotionToVrmExpressions('neutral', 0.9)).toEqual({})
    expect(emotionToVrmExpressions('calm', 0.9)).toEqual({})
    expect(emotionToVrmExpressions('nonsense', 0.9)).toEqual({})
    expect(emotionToVrmExpressions(undefined, 0.9)).toEqual({})
    expect(emotionToVrmExpressions(null, 0.9)).toEqual({})
  })

  it('intensity <= 0.1 → 空；非数字 intensity 按 0.5 处理', () => {
    expect(emotionToVrmExpressions('happy', 0.1)).toEqual({})
    expect(emotionToVrmExpressions('happy', 0)).toEqual({})
    expect(emotionToVrmExpressions('happy', -1)).toEqual({})
    const fallback = emotionToVrmExpressions('happy', Number.NaN)
    expect(fallback.happy).toBeCloseTo(0.3 + 0.7 * 0.5, 5)
  })

  it('强度越大表情权重越大，且不超过 1', () => {
    const low = emotionToVrmExpressions('happy', 0.3).happy!
    const high = emotionToVrmExpressions('happy', 1).happy!
    expect(high).toBeGreaterThan(low)
    expect(high).toBeLessThanOrEqual(1)
  })
})

describe('vowelsToVrmMouth — wlipsync 五元音 → VRM 口型', () => {
  it('单元音 A：aa = mouthOpen，其余为 0', () => {
    const out = vowelsToVrmMouth({ A: 0.8, E: 0, I: 0, O: 0, U: 0 }, 0.6)
    expect(out.aa).toBeCloseTo(0.6, 5)
    expect(out.ih).toBe(0)
    expect(out.ee).toBe(0)
    expect(out.oh).toBe(0)
    expect(out.ou).toBe(0)
  })

  it('多嘹元保持相对比例并以 mouthOpen 归一化', () => {
    const out = vowelsToVrmMouth({ A: 0.4, E: 0, I: 0.8, O: 0.2, U: 0 }, 0.8)
    expect(out.ih).toBeCloseTo(0.8, 5)
    expect(out.aa).toBeCloseTo(0.4, 5)
    expect(out.oh).toBeCloseTo(0.2, 5)
    expect(out.ee).toBe(0)
    expect(out.ou).toBe(0)
  })

  it('五元音完整映射：A→aa / I→ih / U→ou / E→ee / O→oh', () => {
    const out = vowelsToVrmMouth({ A: 0.5, E: 0.4, I: 0.3, O: 0.2, U: 0.1 }, 0.5)
    expect(out.aa).toBeCloseTo(0.5, 5) // maxV=0.5 → factor 1
    expect(out.ee).toBeCloseTo(0.4, 5)
    expect(out.ih).toBeCloseTo(0.3, 5)
    expect(out.oh).toBeCloseTo(0.2, 5)
    expect(out.ou).toBeCloseTo(0.1, 5)
  })

  it('闭嘴（mouthOpen=0）→ 全 0', () => {
    const out = vowelsToVrmMouth({ A: 1, E: 1, I: 1, O: 1, U: 1 }, 0)
    expect(Object.values(out).every((v) => v === 0)).toBe(true)
  })

  it('降级兜底：mouthOpen > 0 但元音全 0 → aa 张合（保证说话嘴会动）', () => {
    const out = vowelsToVrmMouth({ A: 0, E: 0, I: 0, O: 0, U: 0 }, 0.55)
    expect(out.aa).toBeCloseTo(0.55, 5)
  })

  it('缺字段 / null / 越界值不崩并 clamp', () => {
    expect(vowelsToVrmMouth(null, 0.5).aa).toBe(0.5)
    expect(vowelsToVrmMouth({}, 0.5).aa).toBe(0.5)
    const out = vowelsToVrmMouth({ A: 5 }, 2)
    expect(out.aa).toBe(1)
  })
})

describe('createVrmExpressionChannel — 双通道适配', () => {
  it('优先 expressionManager（VRM 1.0 / three-vrm 归一化 0.x）', () => {
    const values = new Map<string, number>()
    const em: VrmExpressionManagerLike = {
      setValue: vi.fn((name: string, weight: number) => values.set(name, weight)),
      getValue: vi.fn((name: string) => values.get(name) ?? null),
    }
    const ch = createVrmExpressionChannel({ expressionManager: em })
    expect(ch.flavor).toBe('expressionManager')
    ch.setValue('happy', 0.7)
    expect(em.setValue).toHaveBeenCalledWith('happy', 0.7)
    expect(ch.getValue('happy')).toBe(0.7)
    ch.setValue('aa', 2)
    expect(em.setValue).toHaveBeenLastCalledWith('aa', 1)
    ch.setValue('aa', -1)
    expect(em.setValue).toHaveBeenLastCalledWith('aa', 0)
    expect(ch.getValue('missing')).toBe(0)
  })

  it('没有 expressionManager 时回退 blendShapeMaster（VRM 0.x 原始 preset 名）', () => {
    const calls: Array<{ preset: string; w: number }> = []
    const group = (presetName: string) => ({
      presetName,
      setValue: (w: number) => calls.push({ preset: presetName, w }),
    })
    const master: VrmBlendShapeMasterLike = {
      blendShapeGroups: [
        group('a'),
        group('i'),
        group('u'),
        group('e'),
        group('o'),
        group('joy'),
        group('sorrow'),
        group('blink'),
      ],
    }
    const ch = createVrmExpressionChannel({ blendShapeMaster: master })
    expect(ch.flavor).toBe('blendShapeMaster')
    ch.setValue('happy', 0.9)
    ch.setValue('sad', 0.4)
    ch.setValue('aa', 0.5)
    ch.setValue('oh', 0.3)
    ch.setValue('blink', 1)
    ch.setValue('angry', 0.6) // 模型没有 angry group → 不抛错
    expect(calls).toEqual([
      { preset: 'joy', w: 0.9 },
      { preset: 'sorrow', w: 0.4 },
      { preset: 'a', w: 0.5 },
      { preset: 'o', w: 0.3 },
      { preset: 'blink', w: 1 },
    ])
    expect(ch.getValue('happy')).toBe(0.9)
    expect(ch.getValue('angry')).toBe(0.6)
  })

  it('expressionManager 与 blendShapeMaster 同时存在 → 用 expressionManager', () => {
    const em: VrmExpressionManagerLike = { setValue: vi.fn(), getValue: vi.fn(() => 0) }
    const ch = createVrmExpressionChannel({
      expressionManager: em,
      blendShapeMaster: { blendShapeGroups: [{ presetName: 'joy', setValue: vi.fn() }] },
    })
    expect(ch.flavor).toBe('expressionManager')
  })

  it('两者都没有 → no-op 通道，不抛错', () => {
    const ch = createVrmExpressionChannel({})
    expect(ch.flavor).toBe('none')
    expect(() => ch.setValue('happy', 1)).not.toThrow()
    expect(ch.getValue('happy')).toBe(0)
  })

  it('toVrm0PresetName 映射表', () => {
    expect(toVrm0PresetName('aa')).toBe('a')
    expect(toVrm0PresetName('ih')).toBe('i')
    expect(toVrm0PresetName('ou')).toBe('u')
    expect(toVrm0PresetName('ee')).toBe('e')
    expect(toVrm0PresetName('oh')).toBe('o')
    expect(toVrm0PresetName('happy')).toBe('joy')
    expect(toVrm0PresetName('sad')).toBe('sorrow')
    expect(toVrm0PresetName('relaxed')).toBe('fun')
    expect(toVrm0PresetName('blinkLeft')).toBe('blink_l')
    expect(toVrm0PresetName('joy')).toBe('joy') // 已是 0.x 名原样返回
    expect(toVrm0PresetName('angry')).toBe('angry')
  })

  it('VRM_TRACKED_EXPRESSIONS 覆盖五元音 + 眨眼 + 五种情绪', () => {
    for (const name of ['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight', 'happy', 'angry', 'sad', 'relaxed', 'surprised']) {
      expect(VRM_TRACKED_EXPRESSIONS).toContain(name)
    }
  })
})
