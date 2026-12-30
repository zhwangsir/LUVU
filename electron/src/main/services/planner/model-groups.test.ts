/**
 * v0.26 planner 读「当前立绘模型真实 motion group」单测。
 *
 * model-scanner / soul-loader 用 vi.mock 替身（两者都依赖 electron app，vitest 里跑不了真值），
 * 真实文件用临时目录里的 model3.json —— 覆盖：解析、空组过滤、记忆化、各种读不到的兜底。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scanModels = vi.fn()
const loadSoul = vi.fn()

vi.mock('../model-scanner', () => ({ scanModels: () => scanModels() }))
vi.mock('../soul-loader', () => ({ loadSoul: () => loadSoul() }))

const { listActiveModelMotionGroups, _resetModelGroupsCacheForTest } = await import('./model-groups')

let dir = ''
let modelPath = ''

function writeModel3(motions: Record<string, unknown>): void {
  modelPath = join(dir, 'x.model3.json')
  writeFileSync(
    modelPath,
    JSON.stringify({ Version: 3, FileReferences: { Moc: 'x.moc3', Motions: motions } }),
    'utf-8',
  )
}

function setSoul(modelDir: string, modelFile = 'x.model3.json'): void {
  loadSoul.mockReturnValue({ config: { avatar: { model_dir: modelDir, model_file: modelFile } } })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'luvu-model-groups-'))
  scanModels.mockReset()
  loadSoul.mockReset()
  _resetModelGroupsCacheForTest()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('listActiveModelMotionGroups', () => {
  it('读出 model3.json 的 FileReferences.Motions key（过滤空数组）', () => {
    writeModel3({
      Idle: [{ File: 'idle.motion3.json' }],
      Cheer: [{ File: 'cheer.motion3.json' }],
      Empty: [],
      Broken: 'not-an-array',
    })
    setSoul('dafeiyu')
    scanModels.mockReturnValue([
      { dir: 'dafeiyu', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
    ])

    expect(listActiveModelMotionGroups()).toEqual(['Idle', 'Cheer'])
  })

  it('同 dir 多个模型时优先匹配 model_file', () => {
    writeModel3({ A: [{ File: 'a' }] })
    const other = join(dir, 'other.model3.json')
    writeFileSync(
      other,
      JSON.stringify({ FileReferences: { Motions: { B: [{ File: 'b' }] } } }),
      'utf-8',
    )
    setSoul('dafeiyu', 'other.model3.json')
    scanModels.mockReturnValue([
      { dir: 'dafeiyu', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
      { dir: 'dafeiyu', model_file: 'other.model3.json', absolute_path: other, cubism: 'cubism4' },
    ])

    expect(listActiveModelMotionGroups()).toEqual(['B'])
  })

  it('同一模型重复调用只扫一次（记忆化）', () => {
    writeModel3({ Idle: [{ File: 'idle' }] })
    setSoul('dafeiyu')
    scanModels.mockReturnValue([
      { dir: 'dafeiyu', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
    ])

    expect(listActiveModelMotionGroups()).toEqual(['Idle'])
    expect(listActiveModelMotionGroups()).toEqual(['Idle'])
    expect(scanModels).toHaveBeenCalledTimes(1)
  })

  it('换模型（dir 变了）→ 重新扫', () => {
    writeModel3({ Idle: [{ File: 'idle' }] })
    setSoul('dafeiyu')
    scanModels.mockReturnValue([
      { dir: 'dafeiyu', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
      { dir: 'Hiyori', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
    ])

    expect(listActiveModelMotionGroups()).toEqual(['Idle'])
    setSoul('Hiyori')
    expect(listActiveModelMotionGroups()).toEqual(['Idle'])
    expect(scanModels).toHaveBeenCalledTimes(2)
  })

  it('灵魂档案没有 model_dir → 空数组（调用方回退通用说明）', () => {
    loadSoul.mockReturnValue({ config: { avatar: { model_dir: '  ', model_file: '' } } })
    expect(listActiveModelMotionGroups()).toEqual([])
    expect(scanModels).not.toHaveBeenCalled()
  })

  it('扫描结果里没有这个模型 / 是 cubism2 → 空数组', () => {
    writeModel3({ Idle: [{ File: 'idle' }] })
    setSoul('dafeiyu')
    scanModels.mockReturnValue([
      { dir: 'other', model_file: 'y.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
    ])
    expect(listActiveModelMotionGroups()).toEqual([])

    _resetModelGroupsCacheForTest()
    scanModels.mockReturnValue([
      { dir: 'dafeiyu', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism2' },
    ])
    expect(listActiveModelMotionGroups()).toEqual([])
  })

  it('model3.json 读不了 / 解析失败 → 空数组，不抛', () => {
    setSoul('dafeiyu')
    scanModels.mockReturnValue([
      {
        dir: 'dafeiyu',
        model_file: 'x.model3.json',
        absolute_path: join(dir, 'missing.model3.json'),
        cubism: 'cubism4',
      },
    ])
    expect(listActiveModelMotionGroups()).toEqual([])
  })

  it('loadSoul / scanModels 抛错 → 空数组，不抛', () => {
    loadSoul.mockImplementation(() => {
      throw new Error('no soul')
    })
    expect(listActiveModelMotionGroups()).toEqual([])

    _resetModelGroupsCacheForTest()
    setSoul('dafeiyu')
    scanModels.mockImplementation(() => {
      throw new Error('scan failed')
    })
    expect(listActiveModelMotionGroups()).toEqual([])
  })

  it('model3.json 没有 Motions 字段 → 空数组', () => {
    modelPath = join(dir, 'x.model3.json')
    writeFileSync(modelPath, JSON.stringify({ FileReferences: { Moc: 'x.moc3' } }), 'utf-8')
    setSoul('dafeiyu')
    scanModels.mockReturnValue([
      { dir: 'dafeiyu', model_file: 'x.model3.json', absolute_path: modelPath, cubism: 'cubism4' },
    ])
    expect(listActiveModelMotionGroups()).toEqual([])
  })
})
