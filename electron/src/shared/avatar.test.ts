import { describe, expect, it } from 'vitest'
import { isVrmConfigured, normalizeAvatarType, normalizeVrmModelPath, soulAvatarType } from './avatar'

describe('shared/avatar — 形象类型规范化', () => {
  it('只有明确 vrm 才走 3D，其余一律回退 live2d（旧灵魂行为不变）', () => {
    expect(normalizeAvatarType('vrm')).toBe('vrm')
    expect(normalizeAvatarType('live2d')).toBe('live2d')
    expect(normalizeAvatarType(undefined)).toBe('live2d')
    expect(normalizeAvatarType(null)).toBe('live2d')
    expect(normalizeAvatarType('VRM')).toBe('live2d')
    expect(normalizeAvatarType('cubism')).toBe('live2d')
    expect(normalizeAvatarType(123)).toBe('live2d')
    expect(normalizeAvatarType({ type: 'vrm' })).toBe('live2d')
  })

  it('soulAvatarType 读取灵魂 avatar.type', () => {
    expect(soulAvatarType({ type: 'vrm' })).toBe('vrm')
    expect(soulAvatarType({ type: 'live2d' })).toBe('live2d')
    expect(soulAvatarType({})).toBe('live2d')
    expect(soulAvatarType(null)).toBe('live2d')
    expect(soulAvatarType(undefined)).toBe('live2d')
  })

  it('normalizeVrmModelPath 只接受字符串并去首尾空白', () => {
    expect(normalizeVrmModelPath('  model.vrm  ')).toBe('model.vrm')
    expect(normalizeVrmModelPath('/abs/path/a.vrm')).toBe('/abs/path/a.vrm')
    expect(normalizeVrmModelPath('')).toBe('')
    expect(normalizeVrmModelPath(undefined)).toBe('')
    expect(normalizeVrmModelPath(null)).toBe('')
    expect(normalizeVrmModelPath(123)).toBe('')
  })

  it('isVrmConfigured 需要 type=vrm 且路径非空', () => {
    expect(isVrmConfigured({ type: 'vrm', vrm_model_path: 'a.vrm' })).toBe(true)
    expect(isVrmConfigured({ type: 'vrm', vrm_model_path: '  ' })).toBe(false)
    expect(isVrmConfigured({ type: 'vrm' })).toBe(false)
    expect(isVrmConfigured({ type: 'live2d', vrm_model_path: 'a.vrm' })).toBe(false)
    expect(isVrmConfigured({})).toBe(false)
    expect(isVrmConfigured(null)).toBe(false)
  })
})
