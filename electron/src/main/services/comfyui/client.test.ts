/**
 * ComfyClient 单测 — global fetch 打桩,不碰网络、不 mock electron
 * (config-store 打桩绕开 paths → electron 链)。
 *
 * 覆盖:
 *   - SaveVideo 的输出(mp4 落在 history outputs 的 images 键)被完整收集
 *   - 「任务完成但 0 输出」不再静默返回空数组,而是抛带诊断串的 ComfyError
 *   - submit 返回 node_errors 时快速失败
 *   - 端点解析:video 未单独配置 → 回落 image;两个用途各自缓存单例
 *   - cancelPrompt:只打断**自己**的 prompt(running → /interrupt {prompt_id};
 *     pending → /queue {delete:[pid]};查不到 → 一个中断请求都不发)
 *   - promptState:LB 粘性 /queue/{pid} 优先,直连 ComfyUI 回落 /queue 列表
 *   - downloadImage:拼 /view 查询串 + 落盘
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../config-store', () => ({
  loadConfig: () => ({ comfyui_endpoint: 'http://mock:8188' }),
}))

const { ComfyClient, ComfyError, resolveComfyEndpoint, getSharedComfyClient, _resetSharedComfyClientForTest } =
  await import('./client')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

let historyBody: unknown = {}

function installFetch(opts: { promptBody?: unknown } = {}): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/system_stats')) return jsonResponse({ ok: true })
      if (url.endsWith('/prompt')) return jsonResponse(opts.promptBody ?? { prompt_id: 'pid-1', number: 1 })
      if (url.includes('/history/')) return jsonResponse(historyBody)
      throw new Error('unexpected fetch ' + url)
    }),
  )
}

interface Recorded {
  url: string
  method: string
  body: string | null
}

/** 记录所有请求(用于断言「哪些中断请求发了 / 没发」) */
function installRecordingFetch(handler: (url: string) => Response): Recorded[] {
  const calls: Recorded[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : null,
      })
      return handler(url)
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
  _resetSharedComfyClientForTest()
})

describe('ComfyClient.generate', () => {
  it('SaveVideo 输出(images 键,.mp4)被完整收集且带 /view URL', async () => {
    historyBody = {
      'pid-1': {
        status: { completed: true, status_str: 'success' },
        outputs: {
          '2': { images: [{ filename: 'ComfyUI_00001.mp4', subfolder: 'video', type: 'output' }] },
        },
      },
    }
    installFetch()
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const r = await client.generate({ '1': {} })
    expect(r.promptId).toBe('pid-1')
    expect(r.images).toHaveLength(1)
    const video = r.images[0]!
    expect(video.filename).toBe('ComfyUI_00001.mp4')
    expect(video.subfolder).toBe('video')
    expect(video.type).toBe('output')
    expect(video.viewUrl).toContain('http://mock:8188/view?')
    expect(video.viewUrl).toContain('filename=')
  })

  it('完成但 0 输出 → ComfyError 带 status_str / outputs 摘要 / execution_error 明细', async () => {
    historyBody = {
      'pid-1': {
        status: {
          completed: true,
          status_str: 'error',
          messages: [['execution_error', { node_type: 'KSampler', exception_message: 'cusolver error: boom' }]],
        },
        outputs: {},
      },
    }
    installFetch()
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const err = await client.generate({ '1': {} }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ComfyError)
    const msg = (err as Error).message
    expect(msg).toContain('没有输出文件')
    expect(msg).toContain('status_str=error')
    expect(msg).toContain('outputs{空}')
    expect(msg).toContain('KSampler')
    expect(msg).toContain('cusolver error: boom')
  })

  it('submit 返回 node_errors → 快速失败,不进入轮询', async () => {
    installFetch({
      promptBody: {
        prompt_id: 'pid-1',
        number: 1,
        node_errors: { '1': { errors: [{ type: 'required_input_missing' }] } },
      },
    })
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    await expect(client.generate({ '1': {} })).rejects.toThrow(/workflow 节点错误/)
  })

  it('submit 后 lastPrompt 记下自己的 prompt_id（取消时只打断它）', async () => {
    installFetch()
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    expect(client.lastPrompt).toBeNull()
    await client.submit({ '1': {} })
    expect(client.lastPrompt).toBe('pid-1')
  })
})

describe('resolveComfyEndpoint / getSharedComfyClient', () => {
  it('video 未单独配置 → 回落图像端点', () => {
    expect(resolveComfyEndpoint({ comfyui_endpoint: 'http://a:1' }, 'video')).toBe('http://a:1')
  })

  it('video 单独配置 → 出片走出片端点,出图仍走图像端点', () => {
    const cfg = { comfyui_endpoint: 'http://a:1', comfyui_video_endpoint: 'http://b:2' }
    expect(resolveComfyEndpoint(cfg, 'image')).toBe('http://a:1')
    expect(resolveComfyEndpoint(cfg, 'video')).toBe('http://b:2')
  })

  it('空白字符串等同未配置(video 空白 → 回落 image)', () => {
    const cfg = { comfyui_endpoint: 'http://a:1', comfyui_video_endpoint: '   ' }
    expect(resolveComfyEndpoint(cfg, 'video')).toBe('http://a:1')
  })

  it('两个都没配 → 抛明确错误(不猜 localhost)', () => {
    expect(() => resolveComfyEndpoint({}, 'image')).toThrow(/endpoint 未配置/)
    expect(() => resolveComfyEndpoint({ comfyui_endpoint: '   ' }, 'video')).toThrow(/endpoint 未配置/)
  })

  it('两个用途各自缓存单例', () => {
    const img = getSharedComfyClient('image')
    const vid = getSharedComfyClient('video')
    expect(getSharedComfyClient('image')).toBe(img)
    expect(getSharedComfyClient('video')).toBe(vid)
    expect(img.endpoint).toBe('http://mock:8188')
    expect(vid.endpoint).toBe('http://mock:8188')
  })
})

describe('cancelPrompt（只打断自己的 prompt）', () => {
  it('没提交过任务 → 一个请求都不发', async () => {
    const calls = installRecordingFetch(() => jsonResponse({}))
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const r = await client.cancelPrompt()
    expect(r.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('running → POST /interrupt {prompt_id}', async () => {
    const calls = installRecordingFetch((url) => {
      if (url.includes('/queue/')) return jsonResponse({ state: 'running' })
      if (url.endsWith('/interrupt')) return jsonResponse({ interrupted: true })
      return jsonResponse({})
    })
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const r = await client.cancelPrompt('pid-9')
    expect(r.ok).toBe(true)
    const interrupt = calls.find((c) => c.url.endsWith('/interrupt'))
    expect(interrupt?.method).toBe('POST')
    expect(JSON.parse(interrupt?.body ?? '{}')).toEqual({ prompt_id: 'pid-9' })
  })

  it('pending → POST /queue {delete:[pid]}(不发 interrupt)', async () => {
    const calls = installRecordingFetch((url) => {
      if (url.includes('/queue/')) return jsonResponse({ state: 'pending' })
      return jsonResponse({ ok: true })
    })
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const r = await client.cancelPrompt('pid-9')
    expect(r.ok).toBe(true)
    expect(calls.some((c) => c.url.endsWith('/interrupt'))).toBe(false)
    const del = calls.find((c) => c.url.endsWith('/queue') && c.method === 'POST')
    expect(JSON.parse(del?.body ?? '{}')).toEqual({ delete: ['pid-9'] })
  })

  it.each(['absent', 'unknown'])('state=%s → 不发任何中断请求(避免误伤同端点其它任务)', async (state) => {
    const calls = installRecordingFetch((url) => {
      if (url.includes('/queue/')) return jsonResponse({ state })
      return jsonResponse({})
    })
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const r = await client.cancelPrompt('pid-9')
    expect(r.ok).toBe(false)
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('直连 ComfyUI(无粘性 /queue/{pid})→ 回落 /queue 列表自己找', async () => {
    installRecordingFetch((url) => {
      if (url.includes('/queue/pid-9')) return new Response('not found', { status: 404 })
      if (url.endsWith('/queue')) {
        return jsonResponse({ queue_running: [[1, 'someone-else']], queue_pending: [[2, 'pid-9']] })
      }
      return jsonResponse({})
    })
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    expect(await client.promptState('pid-9')).toBe('pending')
  })
})

describe('downloadImage', () => {
  it('拼 /view 查询串并落盘', async () => {
    const payload = Buffer.from([1, 2, 3, 4])
    const calls = installRecordingFetch(() => new Response(new Uint8Array(payload), { status: 200 }))
    const dest = join(tmpdir(), 'luvu-client-test-' + Date.now() + '.mp4')
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    try {
      await client.downloadImage('a b.mp4', 'video', 'output', dest)
      expect(readFileSync(dest)).toEqual(payload)
      const url = calls[0]?.url ?? ''
      expect(url).toContain('/view?')
      expect(url).toContain('filename=a+b.mp4')
      expect(url).toContain('subfolder=video')
      expect(url).toContain('type=output')
    } finally {
      rmSync(dest, { force: true })
    }
  })

  it('body 中途断链(undici terminated)→ 自动重试后成功落盘', async () => {
    const payload = Buffer.from([9, 9, 9])
    let n = 0
    const calls = installRecordingFetch(() => {
      n++
      if (n === 1) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error('terminated'))
            },
          }),
          { status: 200 },
        )
      }
      return new Response(new Uint8Array(payload), { status: 200 })
    })
    const dest = join(tmpdir(), 'luvu-client-retry-' + Date.now() + '.mp4')
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    try {
      await client.downloadImage('a.mp4', '', 'output', dest)
      expect(readFileSync(dest)).toEqual(payload)
      expect(calls.length).toBe(2)
    } finally {
      rmSync(dest, { force: true })
    }
  })

  it('连续 3 次 body 失败 → 抛明确错误（不静默成功、不留半个文件）', async () => {
    const calls = installRecordingFetch(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error('terminated'))
            },
          }),
          { status: 200 },
        ),
    )
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    const dest = join(tmpdir(), 'luvu-client-fail-' + Date.now() + '.mp4')
    await expect(client.downloadImage('a.mp4', '', 'output', dest)).rejects.toThrow(/重试 3 次/)
    expect(calls.length).toBe(3)
    expect(existsSync(dest)).toBe(false)
  })

  it('HTTP 404 → 立刻失败不重试', async () => {
    const calls = installRecordingFetch(() => new Response('nope', { status: 404 }))
    const client = new ComfyClient({ endpoint: 'http://mock:8188' })
    await expect(
      client.downloadImage('missing.mp4', '', 'output', join(tmpdir(), 'luvu-client-404.mp4')),
    ).rejects.toThrow(/下载失败 HTTP 404/)
    expect(calls.length).toBe(1)
  })
})
