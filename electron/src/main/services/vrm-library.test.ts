/**
 * vrm-library unit tests — tmpdir 隔离，不碰真实 ~/.luvu。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'luvu-vrm-lib-'))
const allowAssetRootMock = vi.hoisted(() => vi.fn())

vi.mock('./paths', () => ({
  getPaths: () => ({
    projectRoot: TEST_ROOT,
    userDataDir: join(TEST_ROOT, 'userData'),
    soulDir: join(TEST_ROOT, 'soul'),
    modelsLibraryDir: join(TEST_ROOT, 'models-library'),
    modelSearchPaths: [],
    historyDbPath: join(TEST_ROOT, 'history.sqlite'),
  }),
}))
vi.mock('./asset-protocol', () => ({
  allowAssetRoot: allowAssetRootMock,
  toAssetUrl: (abs: string) => `luvu-asset://localhost/${abs.replace(/^\//, '')}`,
}))

const {
  importVrmFile,
  importVrmPaths,
  listVrmModels,
  listVrmModelsInDir,
  resolveVrmModel,
  resolveVrmPathInDir,
  vrmModelsDir,
} = await import('./vrm-library')

const LIB = join(TEST_ROOT, 'lib')
const EXT = join(TEST_ROOT, 'external')
const USER_VRM = join(TEST_ROOT, 'userData', 'vrm-models')
const FAKE_VRM = 'glTF' + 'x'.repeat(64)

function resetDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

beforeEach(() => {
  resetDir(LIB)
  resetDir(EXT)
  rmSync(join(TEST_ROOT, 'userData'), { recursive: true, force: true })
  mkdirSync(join(TEST_ROOT, 'userData'), { recursive: true })
  allowAssetRootMock.mockClear()
})

afterAll(() => {
  try {
    rmSync(TEST_ROOT, { recursive: true, force: true })
  } catch {
    /* skip */
  }
})

describe('listVrmModelsInDir', () => {
  it('只列 .vrm 文件（大小写不敏感）并按文件名排序，忽略非 vrm 与目录', () => {
    writeFileSync(join(LIB, 'b.vrm'), FAKE_VRM)
    writeFileSync(join(LIB, 'a.VRM'), FAKE_VRM)
    writeFileSync(join(LIB, 'note.txt'), 'hello')
    mkdirSync(join(LIB, 'dir.vrm'))
    const out = listVrmModelsInDir(LIB)
    expect(out.map((m) => m.file_name)).toEqual(['a.VRM', 'b.vrm'])
    expect(out[0]!.path).toBe(join(LIB, 'a.VRM'))
    expect(out[0]!.size_kb).toBeGreaterThanOrEqual(0)
  })

  it('目录不存在 → 空数组', () => {
    expect(listVrmModelsInDir(join(TEST_ROOT, 'nope'))).toEqual([])
  })
})

describe('resolveVrmPathInDir — 纯路径解析', () => {
  beforeEach(() => {
    writeFileSync(join(LIB, 'ok.vrm'), FAKE_VRM)
    writeFileSync(join(LIB, 'notvrm.txt'), 'x')
    mkdirSync(join(LIB, 'folder.vrm'))
    writeFileSync(join(EXT, 'outside.vrm'), FAKE_VRM)
  })

  it('空路径 → empty（明确中文提示）', () => {
    const r = resolveVrmPathInDir('', LIB)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('empty')
      expect(r.reason).toContain('VRM')
    }
  })

  it('相对路径命中模型库内文件', () => {
    const r = resolveVrmPathInDir('ok.vrm', LIB)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.file_name).toBe('ok.vrm')
      expect(r.absolute_path).toBe(join(LIB, 'ok.vrm'))
      expect(r.size_kb).toBe(0) // 68 字节 → 四舍五入 0 KB
    }
  })

  it('缺文件 → not_found，原因里带文件名', () => {
    const r = resolveVrmPathInDir('missing.vrm', LIB)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('not_found')
      expect(r.reason).toContain('missing.vrm')
    }
  })

  it('非 .vrm → bad_ext', () => {
    const r = resolveVrmPathInDir('notvrm.txt', LIB)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('bad_ext')
      expect(r.reason).toContain('.vrm')
    }
  })

  it('相对路径跳出模型库目录 → invalid_path（防路径穿越）', () => {
    const r = resolveVrmPathInDir('../external/outside.vrm', LIB)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('invalid_path')
  })

  it('目录名伪装 .vrm → not_found（不是文件）', () => {
    const r = resolveVrmPathInDir('folder.vrm', LIB)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('not_found')
  })

  it('绝对路径允许模型库之外的文件', () => {
    const r = resolveVrmPathInDir(join(EXT, 'outside.vrm'), LIB)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.absolute_path).toBe(join(EXT, 'outside.vrm'))
  })
})

describe('resolveVrmModel — 对渲染层的解析结果', () => {
  it('模型库里存在 → ok + luvu-asset URL + 放行所在目录', () => {
    resetDir(USER_VRM)
    writeFileSync(join(LIB, 'ok.vrm'), FAKE_VRM) // vrmModelsDir() 被 mock 到 userData/vrm-models
    writeFileSync(join(USER_VRM, 'model.vrm'), FAKE_VRM)
    const r = resolveVrmModel('model.vrm')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.file_name).toBe('model.vrm')
      expect(r.file_url.startsWith('luvu-asset://localhost/')).toBe(true)
      expect(r.absolute_path).toBe(join(USER_VRM, 'model.vrm'))
    }
    expect(allowAssetRootMock).toHaveBeenCalledWith(USER_VRM)
  })

  it('缺模型 / 空路径返回明确 reason（不白屏）', () => {
    const empty = resolveVrmModel('')
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.code).toBe('empty')
    const missing = resolveVrmModel('nope.vrm')
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.code).toBe('not_found')
      expect(missing.reason.length).toBeGreaterThan(4)
    }
  })

  it('绝对路径外部模型 → 只放行该模型所在目录', () => {
    writeFileSync(join(EXT, 'ext.vrm'), FAKE_VRM)
    const r = resolveVrmModel(join(EXT, 'ext.vrm'))
    expect(r.ok).toBe(true)
    expect(allowAssetRootMock).toHaveBeenCalledWith(EXT)
  })
})

describe('importVrmFile / importVrmPaths', () => {
  it('从外部复制进模型库，重名自动编号，内容一致', () => {
    writeFileSync(join(EXT, 'model.vrm'), FAKE_VRM)
    const r1 = importVrmFile(join(EXT, 'model.vrm'), LIB)
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      expect(r1.file_name).toBe('model.vrm')
      expect(r1.already_in_library).toBe(false)
      expect(existsSync(join(LIB, 'model.vrm'))).toBe(true)
      expect(readFileSync(join(LIB, 'model.vrm'), 'utf-8')).toBe(FAKE_VRM)
    }
    const r2 = importVrmFile(join(EXT, 'model.vrm'), LIB)
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.file_name).toBe('model-2.vrm')
      expect(existsSync(join(LIB, 'model-2.vrm'))).toBe(true)
    }
  })

  it('已在模型库目录内的文件不复制（already_in_library=true）', () => {
    writeFileSync(join(LIB, 'inside.vrm'), FAKE_VRM)
    const r = importVrmFile(join(LIB, 'inside.vrm'), LIB)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.already_in_library).toBe(true)
      expect(r.file_name).toBe('inside.vrm')
    }
  })

  it('拒绝非 .vrm / 不存在 / 空文件 / 目录', () => {
    writeFileSync(join(EXT, 'bad.txt'), 'not a vrm')
    writeFileSync(join(EXT, 'tiny.vrm'), 'x')
    mkdirSync(join(EXT, 'dir.vrm'))
    const badExt = importVrmFile(join(EXT, 'bad.txt'), LIB)
    expect(badExt.ok).toBe(false)
    if (!badExt.ok) expect(badExt.reason).toContain('.vrm')
    const missing = importVrmFile(join(EXT, 'missing.vrm'), LIB)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.reason).toContain('不存在')
    const tiny = importVrmFile(join(EXT, 'tiny.vrm'), LIB)
    expect(tiny.ok).toBe(false)
    if (!tiny.ok) expect(tiny.reason).toContain('为空')
    const dir = importVrmFile(join(EXT, 'dir.vrm'), LIB)
    expect(dir.ok).toBe(false)
    if (!dir.ok) expect(dir.reason).toContain('文件')
    const empty = importVrmFile('', LIB)
    expect(empty.ok).toBe(false)
  })

  it('importVrmPaths 批量导入：成功失败逐项回报', () => {
    writeFileSync(join(EXT, 'one.vrm'), FAKE_VRM)
    writeFileSync(join(EXT, 'nope.txt'), 'x')
    const results = importVrmPaths([join(EXT, 'one.vrm'), join(EXT, 'nope.txt'), join(EXT, 'ghost.vrm')])
    expect(results).toHaveLength(3)
    expect(results[0]).toMatchObject({ ok: true, file_name: 'one.vrm' })
    expect(results[1]!.ok).toBe(false)
    expect(results[2]!.ok).toBe(false)
  })

  it('listVrmModels / vrmModelsDir 使用 userData/vrm-models', () => {
    const dir = vrmModelsDir()
    expect(dir).toBe(USER_VRM)
    writeFileSync(join(dir, 'm.vrm'), FAKE_VRM)
    const list = listVrmModels()
    expect(list.map((m) => m.file_name)).toEqual(['m.vrm'])
  })
})
