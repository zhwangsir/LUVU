/**
 * v0.26: 读「当前 active 灵魂的立绘模型」实际拥有的 motion group 名。
 *
 * 为什么需要：planner 的 prompt 与 rules fallback 过去硬编码 Hiyori 系组名
 * （Tap / Flick* / Shake）。模型没有同名组时，LLM 的 play_group 与情绪动作在
 * 渲染层静默 no-op（大肥鱼只有 Shake 命中）。这里把模型真有的组名读出来：
 *   - prompt 直接列真实组名，LLM 不用猜；
 *   - rules fallback 按真实组解析（见 @shared/motion-groups）。
 *
 * 只读、失败即返回空数组（调用方回退到通用说明 / 旧硬编码组名）。
 * 结果按 `model_dir::model_file` 记忆化 —— plan() 可能每 30 秒跑一次，不重复扫盘。
 */
import { readFileSync } from 'node:fs'
import { scanModels } from '../model-scanner'
import { loadSoul } from '../soul-loader'

let cacheKey = ''
let cacheGroups: string[] = []

/** 当前 active 灵魂立绘模型的 motion group 名（读不到 → []） */
export function listActiveModelMotionGroups(): string[] {
  try {
    const avatar = loadSoul().config.avatar
    const dir = avatar?.model_dir?.trim() ?? ''
    const file = avatar?.model_file?.trim() ?? ''
    if (!dir) return []
    const key = `${dir}::${file}`
    if (key === cacheKey) return cacheGroups
    const groups = readMotionGroups(dir, file)
    cacheKey = key
    cacheGroups = groups
    return groups
  } catch (e) {
    console.warn('[planner] listActiveModelMotionGroups failed:', e)
    return []
  }
}

/** 测试用：清掉记忆化缓存 */
export function _resetModelGroupsCacheForTest(): void {
  cacheKey = ''
  cacheGroups = []
}

/** 扫模型 → 找到 soul 指向的那个 → 读 model3.json 的 FileReferences.Motions key */
function readMotionGroups(dir: string, file: string): string[] {
  const models = scanModels()
  const hit =
    models.find((m) => m.dir === dir && (!file || m.model_file === file)) ??
    models.find((m) => m.dir === dir)
  if (!hit || hit.cubism !== 'cubism4') return []
  const raw = JSON.parse(readFileSync(hit.absolute_path, 'utf-8')) as {
    FileReferences?: { Motions?: Record<string, unknown> }
  }
  const motions = raw.FileReferences?.Motions ?? {}
  return Object.entries(motions)
    .filter(([, v]) => Array.isArray(v) && v.length > 0)
    .map(([k]) => k)
}
