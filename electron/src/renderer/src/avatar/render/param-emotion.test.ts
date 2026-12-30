/**
 * v0.25: 参数级情绪表情单测。
 */
import { describe, expect, it } from 'vitest'
import {
  PARAM_EMOTION_KEYS,
  PARAM_EMOTION_PRESETS,
  emotionStrength,
  resolveParamEmotion,
  scaleParamEmotion,
} from './param-emotion'

describe('resolveParamEmotion', () => {
  it('LUVU 现有情绪枚举全部有预设', () => {
    for (const e of ['neutral', 'happy', 'sad', 'angry', 'surprise', 'shy', 'tease', 'sleepy']) {
      const r = resolveParamEmotion(e)
      expect(r, e).not.toBeNull()
      expect(r!.key).toBe(e)
    }
  })

  it('额外情绪（anxious / missing / calm）也有预设', () => {
    expect(resolveParamEmotion('anxious')!.key).toBe('anxious')
    expect(resolveParamEmotion('missing')!.key).toBe('missing')
    expect(resolveParamEmotion('calm')!.key).toBe('calm')
  })

  it('本轮补的别名：anger→angry、smug→tease、crying→sad', () => {
    expect(resolveParamEmotion('anger')!.key).toBe('angry')
    expect(resolveParamEmotion('smug')!.key).toBe('tease')
    expect(resolveParamEmotion('crying')!.key).toBe('sad')
  })

  it('大小写 / 空白不敏感', () => {
    expect(resolveParamEmotion('  HAPPY ')!.key).toBe('happy')
    expect(resolveParamEmotion('Angry')!.key).toBe('angry')
  })

  it('neutral → key 有效但无增量（用于淡出）', () => {
    const r = resolveParamEmotion('neutral')!
    expect(r.key).toBe('neutral')
    expect(r.deltas).toEqual([])
  })

  it('未知 / 空情绪 → null', () => {
    expect(resolveParamEmotion('unknown_mood')).toBeNull()
    expect(resolveParamEmotion('')).toBeNull()
    expect(resolveParamEmotion(null)).toBeNull()
    expect(resolveParamEmotion(undefined)).toBeNull()
  })

  it('返回的 deltas 是副本（改它不污染预设）', () => {
    const r = resolveParamEmotion('happy')!
    r.deltas[0]!.value = 999
    expect(PARAM_EMOTION_PRESETS.happy[0]!.value).not.toBe(999)
  })
})

describe('PARAM_EMOTION_PRESETS', () => {
  it('开心 / 生气 / 难过 / 惊讶 / 害羞 都有非空增量', () => {
    for (const k of ['happy', 'angry', 'sad', 'surprise', 'shy'] as const) {
      expect(PARAM_EMOTION_PRESETS[k].length, k).toBeGreaterThan(0)
    }
  })

  it('只用 Cubism 标准参数名（Param 前缀）', () => {
    for (const key of PARAM_EMOTION_KEYS) {
      for (const d of PARAM_EMOTION_PRESETS[key]) {
        expect(d.param, `${key}:${d.param}`).toMatch(/^Param[A-Za-z0-9]+$/)
        expect(Number.isFinite(d.value)).toBe(true)
      }
    }
  })

  it('眉角度方向沿用仓库既有约定（angry 左+右−，sad 左−右+）', () => {
    const find = (key: 'angry' | 'sad', param: string): number =>
      PARAM_EMOTION_PRESETS[key].find((d) => d.param === param)!.value
    expect(find('angry', 'ParamBrowLAngle')).toBeGreaterThan(0)
    expect(find('angry', 'ParamBrowRAngle')).toBeLessThan(0)
    expect(find('sad', 'ParamBrowLAngle')).toBeLessThan(0)
    expect(find('sad', 'ParamBrowRAngle')).toBeGreaterThan(0)
  })

  it('不改角色设计：增量幅度都在常规表情范围内（|value| ≤ 1，角度类 ≤ 10）', () => {
    for (const key of PARAM_EMOTION_KEYS) {
      for (const d of PARAM_EMOTION_PRESETS[key]) {
        const limit = /Angle|BodyAngle/.test(d.param) ? 10 : 1
        expect(Math.abs(d.value), `${key}:${d.param}`).toBeLessThanOrEqual(limit)
      }
    }
  })
})

describe('emotionStrength / scaleParamEmotion', () => {
  it('强度曲线 = 0.3 + 0.7 × intensity', () => {
    expect(emotionStrength(1)).toBeCloseTo(1)
    expect(emotionStrength(0.5)).toBeCloseTo(0.65)
    expect(emotionStrength(0)).toBe(0)
    expect(emotionStrength(0.1)).toBe(0)
  })

  it('越界 / 非数字安全', () => {
    expect(emotionStrength(5)).toBeCloseTo(1)
    expect(emotionStrength(-1)).toBe(0)
    expect(emotionStrength(Number.NaN)).toBeCloseTo(0.65)
    expect(emotionStrength(null)).toBeCloseTo(0.65)
  })

  it('缩放后值 = 预设 × strength；strength=0 → 空', () => {
    const deltas = [{ param: 'ParamMouthForm', value: 0.8 }]
    expect(scaleParamEmotion(deltas, 0.5)).toEqual([{ param: 'ParamMouthForm', value: 0.4 }])
    expect(scaleParamEmotion(deltas, 0)).toEqual([])
  })
})
