import { describe, expect, it } from 'vitest'
import {
  GESTURES,
  getGesture,
  mapEmotionToGesture,
  mapGroupToGesture,
  mapTemplateToGesture,
  type VrmGestureName,
} from './vrm-gestures'

describe('vrm-gestures — 程序化动作库', () => {
  const names = Object.keys(GESTURES) as VrmGestureName[]

  it('动作表非空且每个动作都有合理时长', () => {
    expect(names.length).toBeGreaterThanOrEqual(8)
    for (const n of names) {
      expect(GESTURES[n].durationMs).toBeGreaterThanOrEqual(500)
      expect(GESTURES[n].durationMs).toBeLessThanOrEqual(2500)
    }
  })

  it('首尾帧回到零偏移（不残留姿态）且采样值有限、幅度有界', () => {
    for (const n of names) {
      const def = GESTURES[n]
      for (const t of [0, 1]) {
        const f = def.sample(t)
        expect(Math.abs(f.rootY ?? 0)).toBeCloseTo(0, 4)
        expect(Math.abs(f.rootRotY ?? 0)).toBeCloseTo(0, 4)
        for (const [bone, d] of Object.entries(f.bones)) {
          expect(Math.abs(d.x ?? 0), `${n} ${bone}.x @${t}`).toBeLessThan(1e-3)
          expect(Math.abs(d.y ?? 0), `${n} ${bone}.y @${t}`).toBeLessThan(1e-3)
          expect(Math.abs(d.z ?? 0), `${n} ${bone}.z @${t}`).toBeLessThan(1e-3)
        }
      }
      for (const t of [0.25, 0.5, 0.75]) {
        const f = def.sample(t)
        expect(Number.isFinite(f.rootY ?? 0)).toBe(true)
        expect(Math.abs(f.rootY ?? 0)).toBeLessThan(0.2)
        expect(Math.abs(f.rootRotY ?? 0)).toBeLessThan(0.3)
        for (const d of Object.values(f.bones)) {
          expect(Math.abs(d.x ?? 0)).toBeLessThan(2)
          expect(Math.abs(d.y ?? 0)).toBeLessThan(2)
          expect(Math.abs(d.z ?? 0)).toBeLessThan(2)
        }
      }
    }
  })

  it('wink_tilt 在中段闭右眼、左眼保持睁开', () => {
    const f = GESTURES.wink_tilt.sample(0.35)
    expect(f.expressions?.blinkRight).toBeGreaterThan(0.5)
    expect(f.expressions?.blinkLeft).toBe(0)
    const end = GESTURES.wink_tilt.sample(1)
    expect(end.expressions?.blinkRight ?? 0).toBe(0)
  })

  it('wave 抬起右臂（叠加在基础站姿上 z 为负）', () => {
    const f = GESTURES.wave.sample(0.5)
    expect(f.bones.rightUpperArm?.z).toBeLessThan(-1)
  })

  it('getGesture 未知/空名返回 null', () => {
    expect(getGesture('happy_bounce')).toBe(GESTURES.happy_bounce)
    expect(getGesture('nope')).toBeNull()
    expect(getGesture('')).toBeNull()
  })
})

describe('情绪 / group / 模板 → 动作映射', () => {
  it('情绪映射', () => {
    expect(mapEmotionToGesture('happy')).toBe('happy_bounce')
    expect(mapEmotionToGesture('angry')).toBe('angry_stomp')
    expect(mapEmotionToGesture('surprise')).toBe('surprise_jump')
    expect(mapEmotionToGesture('shy')).toBe('shy_tilt')
    expect(mapEmotionToGesture('anxious')).toBe('shy_tilt')
    expect(mapEmotionToGesture('tease')).toBe('wink_tilt')
    expect(mapEmotionToGesture('sleepy')).toBe('sleepy_sway')
    expect(mapEmotionToGesture('neutral')).toBeNull()
    expect(mapEmotionToGesture('sad')).toBeNull()
    expect(mapEmotionToGesture(null)).toBeNull()
  })

  it('Live2D motion group 名映射', () => {
    expect(mapGroupToGesture('Tap')).toBe('happy_bounce')
    expect(mapGroupToGesture('FlickUp')).toBe('surprise_jump') // surprise → surprise_jump
    expect(mapGroupToGesture('Tap')).toBe('happy_bounce')
    expect(mapGroupToGesture('FlickDown')).toBe('shy_tilt')
    expect(mapGroupToGesture('Shake')).toBe('shake')
    expect(mapGroupToGesture('FlickLeft')).toBe('shy_tilt')
    expect(mapGroupToGesture('Idle')).toBeNull()
    expect(mapGroupToGesture('')).toBeNull()
    expect(mapGroupToGesture('RandomUnknownGroup')).toBeNull()
  })

  it('动作工坊模板 id 映射', () => {
    expect(mapTemplateToGesture('greeting_wave')).toBe('wave')
    expect(mapTemplateToGesture('nod_gentle')).toBe('nod')
    expect(mapTemplateToGesture('shake_no')).toBe('shake')
    expect(mapTemplateToGesture('happy_excited')).toBe('happy_bounce')
    expect(mapTemplateToGesture('shy_avert')).toBe('shy_tilt')
    expect(mapTemplateToGesture('surprise_quick')).toBe('surprise_jump')
    expect(mapTemplateToGesture('tease_smile')).toBe('wink_tilt')
    expect(mapTemplateToGesture('angry_puff')).toBe('angry_stomp')
    expect(mapTemplateToGesture('sad_lower')).toBe('sleepy_sway')
    expect(mapTemplateToGesture('idle_breath')).toBeNull()
    expect(mapTemplateToGesture('unknown')).toBeNull()
    expect(mapTemplateToGesture('')).toBeNull()
  })
})
