#!/usr/bin/env node
/**
 * 开发期下载 three-vrm 仓库自带的 MIT 示例 VRM（VRM 1.0）到 e2e/.fixtures/（.gitignore 排除，不入库）。
 *
 * 用途：本地跑 VRM 3D 舞台 e2e 验收：
 *   pnpm -F luvu-electron fetch-vrm-sample
 *   pnpm -F luvu-electron e2e
 *
 * 许可：pixiv/three-vrm 仓库为 MIT，示例模型 VRM1_Constraint_Twist_Sample.vrm（© pixiv Inc.）
 * 随仓库示例提供；仅下载到本地验证用，不提交进 LUVU 仓库。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'e2e', '.fixtures', 'VRM1_Constraint_Twist_Sample.vrm')
const SAMPLE_PATH = 'packages/three-vrm/examples/models/VRM1_Constraint_Twist_Sample.vrm'
// jsDelivr 的 GitHub 地址是 /gh/user/repo@branch/path；raw.githubusercontent 是 /user/repo/branch/path
const URLS = [
  `https://cdn.jsdelivr.net/gh/pixiv/three-vrm@dev/${SAMPLE_PATH}`,
  `https://fastly.jsdelivr.net/gh/pixiv/three-vrm@dev/${SAMPLE_PATH}`,
  `https://gcore.jsdelivr.net/gh/pixiv/three-vrm@dev/${SAMPLE_PATH}`,
  `https://raw.githubusercontent.com/pixiv/three-vrm/dev/${SAMPLE_PATH}`,
]

/** 校验 GLB 头部：magic=glTF、声明长度 == 实际字节数、JSON chunk 含 VRMC_vrm 扩展 */
function isValidVrm(buf) {
  if (buf.length < 20 || buf.subarray(0, 4).toString('ascii') !== 'glTF') return false
  const declared = buf.readUInt32LE(8)
  if (declared !== buf.length) return false
  const jsonLen = buf.readUInt32LE(12)
  if (jsonLen <= 0 || 20 + jsonLen > buf.length) return false
  try {
    const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
    return !!json?.extensions?.VRMC_vrm
  } catch {
    return false
  }
}

let ok = false
for (const url of URLS) {
  console.log(`[fetch-vrm-sample] trying ${url}`)
  try {
    // 注意：不要自定义 User-Agent —— jsDelivr 会对非常规 UA 返回 404
    const res = await fetch(url, { signal: AbortSignal.timeout(90_000) })
    if (!res.ok) {
      console.warn(`  HTTP ${res.status}`)
      continue
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (!isValidVrm(buf)) {
      console.warn(`  invalid/truncated (${buf.length} bytes)`)
      continue
    }
    mkdirSync(dirname(OUT), { recursive: true })
    writeFileSync(OUT, buf)
    console.log(`[fetch-vrm-sample] saved ${OUT} (${(buf.length / 1024 / 1024).toFixed(2)} MB) from ${url}`)
    ok = true
    break
  } catch (e) {
    console.warn(`  failed: ${String(e).slice(0, 120)}`)
  }
}

if (!ok) {
  console.error('[fetch-vrm-sample] all mirrors failed — download VRM1_Constraint_Twist_Sample.vrm manually from pixiv/three-vrm')
  process.exit(1)
}
