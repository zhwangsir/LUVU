/**
 * v0.26 motion group 语义解析单测。
 *
 * 三条硬约束：
 *   1. Hiyori 等现有模型在旧硬编码组上命中时，解析结果与改动前逐字一致；
 *   2. 大肥鱼（23 组，命名完全不同）上情绪动作 / LLM play_group 不再静默 no-op；
 *   3. 任何解析都返回明确结果（组名 + via），不静默失败。
 */
import { describe, expect, it } from 'vitest'
import {
  describeMotionGroups,
  motionGroupHint,
  normalizeGroupName,
  pickHoverReactGroup,
  resolveEmotionGroup,
  resolveRequestedGroup,
} from './motion-groups'

const HIYORI = ['Idle', 'Flick', 'FlickDown', 'FlickUp', 'Tap', 'Tap@Body', 'Flick@Body']

const DAFEIYU = [
  'Idle', 'Blink', 'Nod', 'Shake', 'TailSwing', 'Shy', 'Wave', 'HeadTilt', 'Cheer', 'Sway',
  'Mood_joy', 'Mood_anger', 'Mood_sad', 'Mood_anxious', 'Mood_shy', 'Mood_disgust',
  'Mood_love', 'Mood_crying', 'Mood_smug', 'Mood_singing', 'Mood_eating', 'Mood_crashed',
  'Mood_drooling',
]

/** Live2DInstance.vue 里旧的 hover 硬编码列表 */
const HOVER_PREFERRED = ['FlickLeft', 'FlickRight', 'Tap', 'FlickUp', 'TapBody', 'Flick']

describe('normalizeGroupName', () => {
  it('小写 + 去分隔符', () => {
    expect(normalizeGroupName('Tap@Body')).toBe('tapbody')
    expect(normalizeGroupName('Mood_joy')).toBe('moodjoy')
    expect(normalizeGroupName('FlickUp')).toBe('flickup')
  })
})

describe('resolveEmotionGroup — 现有模型行为不变', () => {
  it('Hiyori：旧硬编码组命中时逐字不变', () => {
    expect(resolveEmotionGroup('happy', HIYORI)).toEqual({ group: 'Tap', via: 'exact' })
    expect(resolveEmotionGroup('tease', HIYORI)).toEqual({ group: 'Tap', via: 'exact' })
    expect(resolveEmotionGroup('surprise', HIYORI)).toEqual({ group: 'FlickUp', via: 'exact' })
    expect(resolveEmotionGroup('shy', HIYORI)).toEqual({ group: 'FlickDown', via: 'exact' })
    expect(resolveEmotionGroup('sad', HIYORI)).toEqual({ group: 'FlickDown', via: 'exact' })
  })

  it('Hiyori：neutral / sleepy 仍不出动作（旧表为空，不做通用兜底）', () => {
    expect(resolveEmotionGroup('neutral', HIYORI)).toEqual({ group: null, via: 'none' })
    expect(resolveEmotionGroup('sleepy', HIYORI)).toEqual({ group: null, via: 'none' })
  })

  it('Hiyori：angry 旧表（Shake/Flick3）不命中 → 通用兜底，不再静默 no-op', () => {
    const r = resolveEmotionGroup('angry', HIYORI)
    expect(r.via).toBe('generic')
    expect(r.group).not.toBeNull()
    expect(HIYORI).toContain(r.group)
    expect(r.group).not.toBe('Idle')
  })

  it('空组列表 → none（调用方据此打日志，不是静默）', () => {
    expect(resolveEmotionGroup('happy', [])).toEqual({ group: null, via: 'none' })
  })

  it('未知情绪 → none', () => {
    expect(resolveEmotionGroup('whatever', HIYORI)).toEqual({ group: null, via: 'none' })
  })
})

describe('resolveEmotionGroup — 大肥鱼', () => {
  it('每个内置情绪都解析到模型真实拥有的组（neutral 除外：不出动作）', () => {
    const cases: Array<[string, string]> = [
      ['happy', 'Cheer'],
      ['tease', 'Mood_smug'],
      ['surprise', 'Shake'],
      ['shy', 'Shy'],
      ['sad', 'Mood_sad'],
      ['angry', 'Shake'],
      ['sleepy', 'Sway'],
      ['anxious', 'Mood_anxious'],
      ['calm', 'Sway'],
      ['missing', 'Mood_sad'],
    ]
    for (const [emotion, expected] of cases) {
      const r = resolveEmotionGroup(emotion, DAFEIYU)
      expect(r.group, `emotion=${emotion}`).toBe(expected)
      expect(DAFEIYU, `emotion=${emotion}`).toContain(r.group)
    }
    expect(resolveEmotionGroup('neutral', DAFEIYU)).toEqual({ group: null, via: 'none' })
  })

  it('近义情绪名归一（joy → happy，anger → angry，smug → tease）', () => {
    expect(resolveEmotionGroup('joy', DAFEIYU).group).toBe('Cheer')
    expect(resolveEmotionGroup('anger', DAFEIYU).group).toBe('Shake')
    expect(resolveEmotionGroup('smug', DAFEIYU).group).toBe('Mood_smug')
  })

  it('大小写 / 分隔符不同的组名也能命中', () => {
    const groups = ['mood_joy', 'TAP']
    expect(resolveEmotionGroup('happy', groups).group).toBe('TAP')
    expect(resolveEmotionGroup('happy', ['Mood-Joy'])).toEqual({
      group: 'Mood-Joy',
      via: 'alias',
    })
  })
})

describe('resolveRequestedGroup — LLM / rules 的 play_group', () => {
  it('大肥鱼：Hiyori 系组名映射到语义相近的真实组（不再 no-op）', () => {
    expect(resolveRequestedGroup('Tap', DAFEIYU)).toEqual({ group: 'Cheer', via: 'alias' })
    expect(resolveRequestedGroup('FlickDown', DAFEIYU)).toEqual({ group: 'Shy', via: 'alias' })
    expect(resolveRequestedGroup('FlickLeft', DAFEIYU)).toEqual({ group: 'HeadTilt', via: 'alias' })
    expect(resolveRequestedGroup('FlickUp', DAFEIYU)).toEqual({ group: 'Nod', via: 'alias' })
    expect(resolveRequestedGroup('Flick3', DAFEIYU)).toEqual({ group: 'Shake', via: 'alias' })
    expect(resolveRequestedGroup('Shake', DAFEIYU)).toEqual({ group: 'Shake', via: 'exact' })
  })

  it('模型真有的组名 → 原样 / 归一化命中', () => {
    expect(resolveRequestedGroup('Mood_joy', DAFEIYU)).toEqual({ group: 'Mood_joy', via: 'exact' })
    expect(resolveRequestedGroup('mood_joy', DAFEIYU)).toEqual({
      group: 'Mood_joy',
      via: 'normalized',
    })
    expect(resolveRequestedGroup('tapbody', HIYORI)).toEqual({
      group: 'Tap@Body',
      via: 'normalized',
    })
  })

  it('LLM 把 group 写成情绪名 → 按情绪解析', () => {
    expect(resolveRequestedGroup('happy', DAFEIYU)).toEqual({ group: 'Cheer', via: 'emotion' })
    expect(resolveRequestedGroup('sad', DAFEIYU)).toEqual({ group: 'Mood_sad', via: 'emotion' })
    // 情绪名恰好就是组名（shy → Shy）→ 直接命中真实组，不绕情绪解析
    expect(resolveRequestedGroup('shy', DAFEIYU)).toEqual({ group: 'Shy', via: 'normalized' })
  })

  it('完全未知的组名 → 通用兜底（非待机），不静默 no-op', () => {
    const r = resolveRequestedGroup('zzz-unknown-group', DAFEIYU)
    expect(r.via).toBe('generic')
    expect(r.group).not.toBeNull()
    expect(r.group).not.toBe('Idle')
    expect(DAFEIYU).toContain(r.group)
  })

  it('空请求 / 空模型 → none', () => {
    expect(resolveRequestedGroup('', DAFEIYU)).toEqual({ group: null, via: 'none' })
    expect(resolveRequestedGroup('Tap', [])).toEqual({ group: null, via: 'none' })
  })

  it('Hiyori：原有组名仍原样命中', () => {
    expect(resolveRequestedGroup('Tap', HIYORI)).toEqual({ group: 'Tap', via: 'exact' })
    expect(resolveRequestedGroup('FlickDown', HIYORI)).toEqual({
      group: 'FlickDown',
      via: 'exact',
    })
    expect(resolveRequestedGroup('Idle', HIYORI)).toEqual({ group: 'Idle', via: 'exact' })
  })
})

describe('pickHoverReactGroup', () => {
  it('Hiyori：只在旧硬编码命中的组里选（与改动前一致）', () => {
    expect(pickHoverReactGroup(HIYORI, HOVER_PREFERRED, () => 0)).toBe('Tap')
    expect(pickHoverReactGroup(HIYORI, HOVER_PREFERRED, () => 0.5)).toBe('FlickUp')
    expect(pickHoverReactGroup(HIYORI, HOVER_PREFERRED, () => 0.999)).toBe('Flick')
  })

  it('大肥鱼：走轻量反应候选，不抽 Mood_* 长动作', () => {
    for (const rand of [0, 0.25, 0.5, 0.75, 0.999]) {
      const g = pickHoverReactGroup(DAFEIYU, HOVER_PREFERRED, () => rand)
      expect(g).not.toBeNull()
      expect(g!.startsWith('Mood_')).toBe(false)
      expect(['Wave', 'Nod', 'HeadTilt', 'Sway', 'TailSwing', 'Shy']).toContain(g)
    }
  })

  it('只有 Idle / Mood_* 的模型 → 退到非待机组，再退到全部', () => {
    expect(pickHoverReactGroup(['Idle', 'Mood_joy'], HOVER_PREFERRED, () => 0)).toBe('Mood_joy')
    expect(pickHoverReactGroup(['Idle'], HOVER_PREFERRED, () => 0)).toBe('Idle')
    expect(pickHoverReactGroup([], HOVER_PREFERRED, () => 0)).toBeNull()
  })
})

describe('prompt 用组名清单', () => {
  it('已知组名带语义提示，未知组名只列名字', () => {
    expect(motionGroupHint('Mood_joy')).toContain('happy')
    expect(motionGroupHint('Cheer')).toContain('happy')
    expect(motionGroupHint('MysteryGroup')).toBe('')
    const text = describeMotionGroups(['Idle', 'Cheer', 'MysteryGroup'])
    expect(text).toContain('- "Idle"')
    expect(text).toContain('- "Cheer"')
    expect(text).toContain('- "MysteryGroup"')
    expect(text.split('\n')).toHaveLength(3)
  })

  it('空列表 → 空串（调用方回退到通用说明）', () => {
    expect(describeMotionGroups([])).toBe('')
  })
})
