/**
 * Host 半截图的替身测试：真的 Chromium 由端到端验证覆盖，这里只锁住协议序列与失败映射。
 * spawn / fs 用模块替身，WebSocket 与 fetch 用全局替身，断言只看契约：命令顺序、注入内容、尺寸、
 * 错误阶段，以及成功、失败、取消三条路径都释放进程与临时目录。
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShareHostOptions } from '../src/host.ts'

const fakes = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void

  class FakeChild {
    pid = 4242
    exitCode: number | null = null
    signalCode: NodeJS.Signals | null = null
    readonly killSignals: string[] = []
    private readonly listeners = new Map<string, Set<Listener>>()

    on(event: string, listener: Listener): this {
      const set = this.listeners.get(event) ?? new Set<Listener>()
      set.add(listener)
      this.listeners.set(event, set)
      return this
    }

    once(event: string, listener: Listener): this {
      const wrapped: Listener = (...args) => {
        this.off(event, wrapped)
        listener(...args)
      }
      return this.on(event, wrapped)
    }

    off(event: string, listener: Listener): this {
      this.listeners.get(event)?.delete(listener)
      return this
    }

    kill(signal: string): boolean {
      this.killSignals.push(signal)
      return true
    }

    emit(event: string, ...args: unknown[]): void {
      if (event === 'exit') this.exitCode = 0
      for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
    }
  }

  return {
    FakeChild,
    state: {
      children: [] as FakeChild[],
      devtoolsPort: undefined as string | undefined,
      directories: new Set<string>(),
      entries: [] as string[],
      executables: new Set<string>(),
      launches: [] as Array<{ args: string[], command: string, env: Record<string, string | undefined> }>,
      profiles: 0,
      removed: [] as string[],
    },
  }
})

vi.mock('node:child_process', () => ({
  spawn: (command: string, args: string[], options: { env: Record<string, string | undefined> }) => {
    fakes.state.launches.push({ args, command, env: options.env })
    const child = new fakes.FakeChild()
    fakes.state.children.push(child)
    return child
  },
}))

vi.mock('node:fs/promises', () => ({
  // constants.X_OK 是 1，constants.R_OK 是 4；替身只关心「这个路径在不在」。
  access: async (path: string, mode?: number) => {
    const known = mode === 1 ? fakes.state.executables.has(path) : fakes.state.directories.has(path)
    if (!known) throw Object.assign(new Error(`ENOENT: no such file or directory, ${path}`), { code: 'ENOENT' })
  },
  mkdtemp: async (prefix: string) => `${prefix}${String(++fakes.state.profiles)}`,
  readdir: async () => fakes.state.entries,
  readFile: async () => {
    if (fakes.state.devtoolsPort === undefined) throw new Error('DevToolsActivePort is not ready')
    return fakes.state.devtoolsPort
  },
  rm: async (path: string) => {
    fakes.state.removed.push(path)
  },
}))

const { Config, apply } = await import('../src/index.ts')
const { applyShareHost } = await import('../src/host.ts')

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PNG_BASE64 = Buffer.concat([Buffer.from(PNG_MAGIC), Buffer.from('archive page body')]).toString('base64')
const PAGE_URL = 'http://127.0.0.1:9222/devtools/page/page-1'
const PROFILE = join(tmpdir(), 'dsh-share-1')

interface Command {
  id: number
  method: string
  params: Record<string, unknown>
}

type Script = Record<string, (params: Record<string, unknown>) => unknown>

/** 脚本返回它就表示「这条命令永不应答」，用来模拟崩溃或挂死。 */
const PENDING = Symbol('pending')

const sockets: FakeSocket[] = []
let script: Script
let kill: ReturnType<typeof vi.spyOn>
let warn: ReturnType<typeof vi.spyOn>

class FakeSocket {
  readonly commands: Command[] = []
  closed = false
  private readonly listeners = new Map<string, Set<(event: { data?: string }) => void>>()

  constructor(readonly url: string) {
    sockets.push(this)
    queueMicrotask(() => {
      this.emit('open', {})
    })
  }

  addEventListener(event: string, listener: (payload: { data?: string }) => void): void {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
  }

  removeEventListener(event: string, listener: (payload: { data?: string }) => void): void {
    this.listeners.get(event)?.delete(listener)
  }

  send(text: string): void {
    const command = JSON.parse(text) as Command
    this.commands.push(command)
    const handler = script[command.method]
    if (handler === undefined) {
      this.reply({ error: { code: -32601, message: `unknown method ${command.method}` }, id: command.id })
      return
    }
    try {
      const result = handler(command.params)
      if (result === PENDING) return
      this.reply({ id: command.id, result })
    } catch (error: unknown) {
      this.reply({ error: { code: -32000, message: messageOf(error) }, id: command.id })
    }
  }

  close(): void {
    this.closed = true
    queueMicrotask(() => {
      this.emit('close', {})
    })
  }

  /** 注入一条 DevTools 事件（没有 id 的应答）。 */
  event(method: string): void {
    const data = JSON.stringify({ method, params: {} })
    queueMicrotask(() => {
      this.emit('message', { data })
    })
  }

  methods(): string[] {
    return this.commands.map(command => command.method)
  }

  paramsOf(method: string): Record<string, unknown> {
    const command = this.commands.find(item => item.method === method)
    if (command === undefined) throw new Error(`${method} was not sent`)
    return command.params
  }

  private reply(message: Record<string, unknown>): void {
    const data = JSON.stringify(message)
    queueMicrotask(() => {
      this.emit('message', { data })
    })
  }

  private emit(event: string, payload: { data?: string }): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(payload)
  }
}

interface FakeRoute {
  path: string
  methods: readonly string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

function mount(options: ShareHostOptions = {}): FakeRoute[] {
  const routes: FakeRoute[] = []
  const ctx = {
    effect: (run: () => unknown) => run(),
    get: (name: string) => name === 'connection'
      ? {
          fetch: {
            register: (route: FakeRoute) => {
              routes.push(route)
              return async () => {}
            },
          },
        }
      : undefined,
  }
  applyShareHost(ctx as never, options)
  return routes
}

function screenshotRoute(options: ShareHostOptions = {}): FakeRoute {
  const routes = mount(options)
  const route = routes[1]
  if (route === undefined) throw new Error('screenshot route was not registered')
  return route
}

function post(body: string, signal?: AbortSignal): Request {
  return new Request('http://host/api/share.screenshot', {
    body,
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    ...signal === undefined ? {} : { signal },
  })
}

function defaultScript(overrides: Script = {}): Script {
  return {
    'Emulation.setDeviceMetricsOverride': () => ({}),
    'Page.captureScreenshot': () => ({ data: PNG_BASE64 }),
    'Page.enable': () => ({}),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'root-frame' } } }),
    'Page.getLayoutMetrics': () => ({ cssContentSize: { height: 600, width: 800 } }),
    'Page.setDocumentContent': () => ({}),
    'Runtime.evaluate': params => String(params['expression']).includes('scrollHeight')
      ? { result: { value: { height: 4000, width: 900 } } }
      : { result: { value: true } },
    ...overrides,
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

beforeEach(() => {
  vi.clearAllMocks()
  fakes.state.children.length = 0
  fakes.state.devtoolsPort = '9222\n/devtools/browser/browser-1'
  fakes.state.directories.clear()
  fakes.state.entries.length = 0
  fakes.state.executables.clear()
  fakes.state.launches.length = 0
  fakes.state.profiles = 0
  fakes.state.removed.length = 0
  fakes.state.executables.add('/fake/bin/chrome-headless-shell')
  process.env['PATH'] = '/fake/bin'
  sockets.length = 0
  script = defaultScript()
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: PAGE_URL }])))
  vi.stubGlobal('WebSocket', FakeSocket)
  // 失败路径本来就会写一条宿主日志，测试里收掉它，输出只留断言结果。
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  // 结束进程树走进程组信号：替身按信号立刻报 exit，免得每条用例都等满 SIGTERM→SIGKILL 的宽限。
  kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
    for (const child of fakes.state.children) {
      if (-child.pid === pid) child.emit('exit', null, signal)
    }
    return true
  }) as typeof process.kill)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('截图路由契约', () => {
  it('注册 POST /api/share.screenshot 并保持 transcript 路由在前', () => {
    const routes = mount()

    expect(routes.map(route => route.path)).toEqual(['/api/share.transcript', '/api/share.screenshot'])
    expect(routes[1]?.methods).toEqual(['POST'])
    expect(routes[1]?.requestBody).toBe('buffered')
  })

  it('非法 JSON、缺 html 与空白 html 都按 400 失败且不启动 Chromium', async () => {
    const route = screenshotRoute()
    const cases = ['not json', '{}', JSON.stringify({ html: '   ' }), JSON.stringify({ html: 42 })]

    for (const body of cases) {
      const response = await route.fetch(post(body))
      const text = await response.text()
      expect(response.status).toBe(400)
      expect(text).toContain('stage: parse-request')
      expect(text).not.toContain('/fake')
    }
    expect(fakes.state.children).toHaveLength(0)
  })

  it('渲染归档页并按滚动尺寸出图', async () => {
    const route = screenshotRoute()
    const html = '<!doctype html><html><body><main>归档页</main></body></html>'

    const response = await route.fetch(post(JSON.stringify({ html })))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect([...bytes.subarray(0, 8)]).toEqual(PNG_MAGIC)
    expect(warn).not.toHaveBeenCalled()

    const socket = sockets[0]
    if (socket === undefined) throw new Error('the DevTools socket was not opened')
    expect(socket.url).toBe(PAGE_URL)
    expect(socket.methods()).toEqual([
      'Page.enable',
      'Page.getFrameTree',
      'Page.setDocumentContent',
      'Runtime.evaluate',
      'Page.getLayoutMetrics',
      'Runtime.evaluate',
      'Emulation.setDeviceMetricsOverride',
      'Page.captureScreenshot',
    ])
    expect(socket.paramsOf('Page.setDocumentContent')).toEqual({ frameId: 'root-frame', html })
    // 内容高度取滚动尺寸：`cssContentSize` 只给到视口大小，用它会把长页面截成一屏。
    expect(socket.paramsOf('Emulation.setDeviceMetricsOverride')).toEqual({
      deviceScaleFactor: 2,
      height: 4000,
      mobile: false,
      width: 900,
    })
    expect(socket.paramsOf('Page.captureScreenshot')).toEqual({ captureBeyondViewport: true, format: 'png' })
  })

  it('启动 headless 实例时带调试端口、独立 profile 与共享内存规避', async () => {
    const route = screenshotRoute({ chromiumLibPath: '/fake/libs', chromiumPath: '/fake/chrome' })
    fakes.state.executables.add('/fake/chrome')
    fakes.state.directories.add('/fake/libs')

    await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    const launch = fakes.state.launches[0]
    if (launch === undefined) throw new Error('chromium was not spawned')
    expect(launch.command).toBe('/fake/chrome')
    expect(launch.args).toEqual([
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--remote-debugging-port=0',
      `--user-data-dir=${PROFILE}`,
      'about:blank',
    ])
    expect(launch.env['LD_LIBRARY_PATH']).toContain('/fake/libs')
  })

  it('未配置可执行文件时按 PATH 自动探测', async () => {
    const route = screenshotRoute()

    await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(fakes.state.launches[0]?.command).toBe('/fake/bin/chrome-headless-shell')
  })

  it('配置的设备像素比透传到尺寸覆盖', async () => {
    const route = screenshotRoute({ deviceScaleFactor: 1 })

    await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(sockets[0]?.paramsOf('Emulation.setDeviceMetricsOverride')).toMatchObject({ deviceScaleFactor: 1 })
  })
})

describe('截图失败映射', () => {
  it('长图超过 Chromium 单边上限时显式失败并给出内容高度', async () => {
    script = defaultScript({
      'Runtime.evaluate': () => ({ result: { value: { height: 40_000, width: 900 } } }),
    })
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(500)
    const text = await response.text()
    expect(text).toContain('stage: measure-page')
    expect(text).not.toContain('/fake')
    expect(sockets[0]?.methods()).not.toContain('Page.captureScreenshot')
  })

  it('CDP 命令报错按阶段失败', async () => {
    script = defaultScript({
      'Page.getLayoutMetrics': () => {
        throw new Error('Inspector is not attached to any target')
      },
    })
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: measure-page')
  })

  it('renderer 崩溃时立刻按阶段失败，不等总时限', async () => {
    script = defaultScript({ 'Page.captureScreenshot': () => PENDING })
    const route = screenshotRoute({ timeoutMs: 30_000 })
    const pending = route.fetch(post(JSON.stringify({ html: '<html></html>' })))
    await vi.waitFor(() => {
      expect(sockets[0]?.methods()).toContain('Page.captureScreenshot')
    })
    sockets[0]?.event('Inspector.targetCrashed')

    const response = await pending
    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: renderer-crashed')
  })

  it('Chromium 起不来时按启动阶段失败', async () => {
    // 进程压根没起来：既不会有 DevToolsActivePort，也等不到任何页面。
    fakes.state.devtoolsPort = undefined
    const route = screenshotRoute()
    const pending = route.fetch(post(JSON.stringify({ html: '<html></html>' })))
    await vi.waitFor(() => {
      expect(fakes.state.children).toHaveLength(1)
    })
    const child = fakes.state.children[0]
    if (child === undefined) throw new Error('chromium was not spawned')
    child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))

    const response = await pending
    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: launch-chromium')
  })

  it('调试端口等不到时按超时失败', async () => {
    fakes.state.devtoolsPort = undefined
    const route = screenshotRoute({ timeoutMs: 60 })

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: timeout')
    expect(sockets).toHaveLength(0)
  })

  it('DevTools 回的不是 PNG 时按截图阶段失败', async () => {
    script = defaultScript({ 'Page.captureScreenshot': () => ({ data: Buffer.from('not a png').toString('base64') }) })
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: capture')
  })

  it('没配到可执行文件时按运行时解析阶段失败', async () => {
    fakes.state.executables.clear()
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: resolve-runtime')
  })
})

describe('截图资源释放', () => {
  it('成功后结束进程组、关闭连接并删掉临时 profile', async () => {
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(200)
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM')
    expect(sockets[0]?.closed).toBe(true)
    expect(fakes.state.removed).toEqual([PROFILE])
  })

  it('失败后同样结束进程并删除临时 profile', async () => {
    script = defaultScript({ 'Page.captureScreenshot': () => ({ data: '' }) })
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(response.status).toBe(500)
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM')
    expect(fakes.state.removed).toEqual([PROFILE])
  })

  it('请求已取消时不再启动 Chromium', async () => {
    const controller = new AbortController()
    controller.abort()
    const route = screenshotRoute()

    const response = await route.fetch(post(JSON.stringify({ html: '<html></html>' }), controller.signal))

    expect(response.status).toBe(500)
    expect(await response.text()).toContain('stage: cancelled')
    expect(fakes.state.children).toHaveLength(0)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('插件配置', () => {
  it('接受可调值并原样透传', () => {
    const result = Config['~standard'].validate({
      chromiumLibPath: '/opt/chromium-libs',
      chromiumPath: '/opt/chrome',
      deviceScaleFactor: 1,
      timeoutMs: 5000,
    })

    expect(result).toEqual({
      value: {
        chromiumLibPath: '/opt/chromium-libs',
        chromiumPath: '/opt/chrome',
        deviceScaleFactor: 1,
        timeoutMs: 5000,
      },
    })
  })

  it('省略配置时返回空覆盖，缺省值留在截图模块', () => {
    expect(Config['~standard'].validate(undefined)).toEqual({ value: {} })
    expect(Config['~standard'].validate(null)).toEqual({ value: {} })
  })

  it('拒绝非法类型与越界值', () => {
    const result = Config['~standard'].validate({
      chromiumPath: 3,
      deviceScaleFactor: 0,
      timeoutMs: 1.5,
    }) as { issues?: Array<{ message: string, path: string[] }> }

    expect(result.issues?.map(issue => issue.path)).toEqual([['chromiumPath'], ['deviceScaleFactor'], ['timeoutMs']])
  })

  it('apply 把配置交给截图路由', async () => {
    const route = screenshotRoute({ deviceScaleFactor: 3, timeoutMs: 9000 })

    await route.fetch(post(JSON.stringify({ html: '<html></html>' })))

    expect(sockets[0]?.paramsOf('Emulation.setDeviceMetricsOverride')).toMatchObject({ deviceScaleFactor: 3 })
  })

  it('apply 的缺省参数可直接注册两条路由', () => {
    const routes: FakeRoute[] = []
    apply({
      effect: (run: () => unknown) => run(),
      get: (name: string) => name === 'connection'
        ? {
            fetch: {
              register: (route: FakeRoute) => {
                routes.push(route)
                return async () => {}
              },
            },
          }
        : undefined,
    } as never)

    expect(routes.map(route => route.path)).toEqual(['/api/share.transcript', '/api/share.screenshot'])
  })
})
