/**
 * v0.25: 口型参数解析单测 —— 覆盖 Hiyori / Haru(大写) / Mao(LipSync=ParamA) / Rice(无嘴部参数)。
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MOUTH_FORM_PARAM,
  DEFAULT_MOUTH_OPEN_PARAM,
  buildParamIdIndex,
  lookupParamId,
  normalizeParamId,
  readLipSyncGroupIds,
  resolveLipSyncParams,
} from './live2d-param-resolver'

const HIYORI_GROUPS = [
  { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
  { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] },
]

describe('normalizeParamId', () => {
  it('忽略大小写与下划线', () => {
    expect(normalizeParamId('ParamMouthOpenY')).toBe('parammouthopeny')
    expect(normalizeParamId('PARAM_MOUTH_OPEN_Y')).toBe('parammouthopeny')
    expect(normalizeParamId('param-mouth_open.y')).toBe('parammouthopeny')
  })

  it('空值安全', () => {
    expect(normalizeParamId(null)).toBe('')
    expect(normalizeParamId(undefined)).toBe('')
  })
})

describe('buildParamIdIndex / lookupParamId', () => {
  it('按归一化名索引真实 Id', () => {
    const index = buildParamIdIndex(['ParamAngleX', 'PARAM_MOUTH_OPEN_Y'])
    expect(index.get('parammouthopeny')).toBe('PARAM_MOUTH_OPEN_Y')
    expect(lookupParamId(index, 'ParamMouthOpenY')).toBe('PARAM_MOUTH_OPEN_Y')
    expect(lookupParamId(index, 'ParamMouthForm')).toBeNull()
  })

  it('参数表为空 → 索引为空，lookup 返回 null', () => {
    const index = buildParamIdIndex(undefined)
    expect(index.size).toBe(0)
    expect(lookupParamId(index, 'ParamMouthOpenY')).toBeNull()
  })
})

describe('readLipSyncGroupIds', () => {
  it('取 LipSync 组 Id（大小写不敏感）', () => {
    expect(readLipSyncGroupIds(HIYORI_GROUPS)).toEqual(['ParamMouthOpenY'])
    expect(readLipSyncGroupIds([{ Name: 'lipsync', Ids: ['ParamA'] }])).toEqual(['ParamA'])
  })

  it('没有 LipSync 组 / 非 Parameter Target / 空输入 → 空数组', () => {
    expect(readLipSyncGroupIds([{ Name: 'EyeBlink', Ids: ['ParamEyeLOpen'] }])).toEqual([])
    expect(readLipSyncGroupIds([{ Target: 'Part', Name: 'LipSync', Ids: ['X'] }])).toEqual([])
    expect(readLipSyncGroupIds(undefined)).toEqual([])
    expect(readLipSyncGroupIds(null)).toEqual([])
  })
})

describe('resolveLipSyncParams', () => {
  it('Hiyori：LipSync 组 = ParamMouthOpenY', () => {
    const r = resolveLipSyncParams({
      groups: HIYORI_GROUPS,
      parameterIds: ['ParamAngleX', 'ParamMouthOpenY', 'ParamMouthForm', 'ParamEyeLOpen'],
    })
    expect(r.mouthOpenId).toBe('ParamMouthOpenY')
    expect(r.mouthOpenSource).toBe('lipsync-group')
    expect(r.mouthFormId).toBe('ParamMouthForm')
    expect(r.mouthFormSource).toBe('param-scan')
  })

  it('Haru：全大写 PARAM_MOUTH_OPEN_Y（无 Groups 时靠参数表扫描）', () => {
    const r = resolveLipSyncParams({
      parameterIds: ['ParamAngleX', 'PARAM_MOUTH_OPEN_Y', 'PARAM_MOUTH_FORM'],
    })
    expect(r.mouthOpenId).toBe('PARAM_MOUTH_OPEN_Y')
    expect(r.mouthOpenSource).toBe('param-scan')
    expect(r.mouthFormId).toBe('PARAM_MOUTH_FORM')
    expect(r.mouthFormSource).toBe('param-scan')
  })

  it('Haru：LipSync 组写的是大写名 → 用组里的大写 Id', () => {
    const r = resolveLipSyncParams({
      groups: [{ Target: 'Parameter', Name: 'LipSync', Ids: ['PARAM_MOUTH_OPEN_Y'] }],
      parameterIds: ['PARAM_MOUTH_OPEN_Y', 'PARAM_MOUTH_FORM'],
    })
    expect(r.mouthOpenId).toBe('PARAM_MOUTH_OPEN_Y')
    expect(r.mouthOpenSource).toBe('lipsync-group')
  })

  it('Mao：LipSync 组 Id 是 ParamA → 优先用组 Id，不用 ParamMouthOpenY', () => {
    const r = resolveLipSyncParams({
      groups: [{ Target: 'Parameter', Name: 'LipSync', Ids: ['ParamA'] }],
      parameterIds: ['ParamA', 'ParamMouthOpenY', 'ParamMouthForm'],
    })
    expect(r.mouthOpenId).toBe('ParamA')
    expect(r.mouthOpenSource).toBe('lipsync-group')
  })

  it('组里列的参数模型实际没有 → 跳过，继续试下一个 / 回退扫描', () => {
    const r = resolveLipSyncParams({
      groups: [{ Target: 'Parameter', Name: 'LipSync', Ids: ['ParamGhost', 'ParamMouthOpenY'] }],
      parameterIds: ['ParamMouthOpenY', 'ParamMouthForm'],
    })
    expect(r.mouthOpenId).toBe('ParamMouthOpenY')
    expect(r.mouthOpenSource).toBe('lipsync-group')

    const r2 = resolveLipSyncParams({
      groups: [{ Target: 'Parameter', Name: 'LipSync', Ids: ['ParamGhost'] }],
      parameterIds: ['ParamMouthOpenY'],
    })
    expect(r2.mouthOpenId).toBe('ParamMouthOpenY')
    expect(r2.mouthOpenSource).toBe('param-scan')
  })

  it('Rice：完全没有嘴部参数 → 兜底标准名（SDK 静默忽略，不崩）', () => {
    const r = resolveLipSyncParams({
      groups: [{ Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen'] }],
      parameterIds: ['ParamAngleX', 'ParamEyeLOpen', 'ParamHairFront'],
    })
    expect(r.mouthOpenId).toBe(DEFAULT_MOUTH_OPEN_PARAM)
    expect(r.mouthOpenSource).toBe('fallback')
    expect(r.mouthFormId).toBe(DEFAULT_MOUTH_FORM_PARAM)
    expect(r.mouthFormSource).toBe('fallback')
  })

  it('参数表拿不到（undefined）→ 有组用组 Id，无组用标准名', () => {
    const withGroup = resolveLipSyncParams({ groups: HIYORI_GROUPS })
    expect(withGroup.mouthOpenId).toBe('ParamMouthOpenY')
    expect(withGroup.mouthOpenSource).toBe('lipsync-group')

    const noGroup = resolveLipSyncParams({})
    expect(noGroup.mouthOpenId).toBe(DEFAULT_MOUTH_OPEN_PARAM)
    expect(noGroup.mouthOpenSource).toBe('fallback')
    expect(noGroup.vowelIds).toEqual({
      A: 'ParamMouthA',
      E: 'ParamMouthE',
      I: 'ParamMouthI',
      O: 'ParamMouthO',
      U: 'ParamMouthU',
    })
  })

  it('VRoid 风格独立元音参数存在时用真实 Id', () => {
    const r = resolveLipSyncParams({
      parameterIds: ['ParamMouthOpenY', 'ParamMouthForm', 'PARAM_MOUTH_A', 'ParamMouthE'],
    })
    expect(r.vowelIds.A).toBe('PARAM_MOUTH_A')
    expect(r.vowelIds.E).toBe('ParamMouthE')
    expect(r.vowelIds.I).toBe('ParamMouthI')
  })
})
