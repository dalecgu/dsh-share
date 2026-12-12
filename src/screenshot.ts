/**
 * Host 侧截图：用真实 Chromium 渲染 Client 传来的自包含归档页，整页取成一张 PNG。
 *
 * 归档页保留宿主同一次构建的 DOM 与样式，只有真实渲染引擎才能给出与导出 HTML 一致的结果，
 * 所以 Host 自己起一个无头实例，全程走 DevTools 协议，不写临时 HTML 文件：
 * 启动 → 读 `DevToolsActivePort` → `/json/list` → WebSocket → `Page.setDocumentContent`
 * → 字体与排版就绪 → 量出内容宽高 → `Emulation.setDeviceMetricsOverride` → `Page.captureScreenshot`。
 *
 * 每一步失败都带阶段显式抛出 {@link ScreenshotError}：截图是重操作，静默产出空图或半张图
 * 会让用户拿到坏产物还以为是成功。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

/** 单边设备像素上限：超过它 Chromium 无法整页出图，只能显式失败。 */
const MAX_SIDE_DEVICE_PIXELS = 32768

/** 等 `DevToolsActivePort` 出现的轮询间隔；端口一般在几百毫秒内写好。 */
const DEVTOOLS_POLL_INTERVAL_MS = 20

/** 结束进程树时给 SIGTERM 的宽限。 */
const TERMINATION_GRACE_MS = 2000

/** PNG 文件头，用来确认 DevTools 回的是图片而不是错误文本。 */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

/** PATH 里可能出现的 Chromium 可执行文件名。 */
const EXECUTABLE_NAMES = ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']

/** 截图的默认设备像素比：导出图要能看清 2 倍屏上的文字与图标。 */
export const DEFAULT_DEVICE_SCALE_FACTOR = 2

/**
 * 默认总时限。浏览器侧的请求超时是 60 秒，这里留出余量，
 * 让「宿主渲染超时」先以阶段化失败返回，而不是让浏览器先放弃。
 */
export const DEFAULT_TIMEOUT_MS = 30_000

/** 失败阶段；浏览器侧把它直接写进状态行，用来区分是环境问题还是页面问题。 */
export type ScreenshotStage =
  | 'resolve-runtime'
  | 'launch-chromium'
  | 'connect-devtools'
  | 'inject-document'
  | 'measure-page'
  | 'capture'
  | 'renderer-crashed'
  | 'timeout'
  | 'cancelled'

export class ScreenshotError extends Error {
  readonly stage: ScreenshotStage

  constructor(stage: ScreenshotStage, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ScreenshotError'
    this.stage = stage
  }
}

export interface ScreenshotOptions {
  html: string
  /** Chromium 可执行文件；缺省按 ms-playwright 缓存与 PATH 自动探测。 */
  chromiumPath?: string
  /** 额外的共享库目录（缺 libgbm 之类时用）；缺省用 `~/.dsh/tools/chromium-libs`，不存在就不动 `LD_LIBRARY_PATH`。 */
  chromiumLibPath?: string
  /** 设备像素比：图片像素 = 内容 CSS 像素 × 该值。 */
  deviceScaleFactor: number
  /** 整条链路的总时限，含启动与渲染。 */
  timeoutMs: number
  /** 请求取消信号：浏览器断开后不再白跑一次渲染。 */
  signal?: AbortSignal
}

type JsonRecord = Readonly<Record<string, unknown>>

/**
 * 把归档页 HTML 渲染成 PNG 字节。
 * @param options - 归档页、渲染参数与取消信号。
 * @returns PNG 字节；尺寸与内容不符、Chromium 报错或超时都会抛出 {@link ScreenshotError}。
 */
export async function captureScreenshot(options: ScreenshotOptions): Promise<Buffer> {
  const guard = new AbortController()
  const timer = setTimeout(() => {
    guard.abort(new ScreenshotError('timeout', `screenshot did not finish within ${options.timeoutMs}ms`))
  }, options.timeoutMs)
  const cancel = (): void => {
    guard.abort(new ScreenshotError('cancelled', 'the screenshot request was cancelled'))
  }
  options.signal?.addEventListener('abort', cancel, { once: true })
  if (options.signal?.aborted === true) cancel()

  let child: ChildProcess | undefined
  let client: DevToolsClient | undefined
  let profile: string | undefined
  try {
    // 浏览器在发起前就断开时不必再拉起任何进程。
    if (guard.signal.aborted) throw guard.signal.reason
    const runtime = await resolveRuntime(options)
    profile = await mkdtemp(join(tmpdir(), 'dsh-share-')).catch((error: unknown) => {
      throw new ScreenshotError('launch-chromium', 'failed to create the temporary Chromium profile', { cause: error })
    })
    child = launchChromium(runtime, profile)
    const port = await readDevToolsPort(profile, child, guard)
    client = await connectDevTools(port, guard)
    return await renderScreenshot(client, options, guard)
  } finally {
    try {
      client?.close()
    } finally {
      // 关连接失败也必须结束进程与临时目录，否则会漏下跑着的 Chromium。
      if (child !== undefined) await terminate(child)
      if (profile !== undefined) await removeProfile(profile)
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', cancel)
    }
  }
}

interface ChromiumRuntime {
  executable: string
  libraryPath: string | undefined
}

async function resolveRuntime(options: ScreenshotOptions): Promise<ChromiumRuntime> {
  return {
    executable: await resolveChromium(options.chromiumPath),
    libraryPath: await resolveLibraryPath(options.chromiumLibPath),
  }
}

/**
 * 定位 Chromium：显式配置优先，其次 Playwright 的版本缓存目录，最后 PATH。
 * 只内置常见布局，其余平台上的安装位置靠 `chromiumPath` 配置。
 */
async function resolveChromium(configured: string | undefined): Promise<string> {
  if (configured !== undefined && configured !== '') {
    if (!await isExecutable(configured)) {
      throw new ScreenshotError('resolve-runtime', 'the configured chromiumPath is not an executable file')
    }
    return configured
  }
  for (const candidate of await playwrightCandidates()) {
    if (await isExecutable(candidate)) return candidate
  }
  for (const name of EXECUTABLE_NAMES) {
    const found = await findByPath(name)
    if (found !== undefined) return found
  }
  throw new ScreenshotError('resolve-runtime', 'no Chromium executable found; set chromiumPath in the plugin config')
}

/**
 * Playwright 缓存里的 Chromium，headless shell 优先：它启动更快，渲染结果与完整版一致。
 * 同一种布局下按版本号倒序，取最新安装的那份。
 */
async function playwrightCandidates(): Promise<string[]> {
  const root = join(homedir(), '.cache', 'ms-playwright')
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return []
  }
  const layouts = [
    { pattern: /^chromium_headless_shell-(\d+)$/, relative: ['chrome-headless-shell-linux64', 'chrome-headless-shell'] },
    { pattern: /^chromium-(\d+)$/, relative: ['chrome-linux64', 'chrome'] },
  ]
  const found: Array<{ path: string, preference: number, version: number }> = []
  for (const entry of entries) {
    for (const [preference, layout] of layouts.entries()) {
      const matched = layout.pattern.exec(entry)
      if (matched === null) continue
      found.push({ path: join(root, entry, ...layout.relative), preference, version: Number(matched[1]) })
    }
  }
  found.sort((left, right) => right.version - left.version || left.preference - right.preference)
  return found.map(candidate => candidate.path)
}

async function resolveLibraryPath(configured: string | undefined): Promise<string | undefined> {
  if (configured !== undefined && configured !== '') {
    if (!await isDirectory(configured)) {
      throw new ScreenshotError('resolve-runtime', 'the configured chromiumLibPath is not a directory')
    }
    return configured
  }
  const fallback = join(homedir(), '.dsh', 'tools', 'chromium-libs')
  return await isDirectory(fallback) ? fallback : undefined
}

function launchChromium(runtime: ChromiumRuntime, profile: string): ChildProcess {
  const environment = { ...process.env }
  if (runtime.libraryPath !== undefined) {
    const existing = environment['LD_LIBRARY_PATH']
    environment['LD_LIBRARY_PATH'] = existing === undefined || existing === ''
      ? runtime.libraryPath
      : `${runtime.libraryPath}${delimiter}${existing}`
  }
  // 独立进程组：结束时按组发信号，Chromium 拉起的 renderer 与 GPU 子进程一起回收。
  return spawn(runtime.executable, [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    // 容器的 /dev/shm 常常只有 64MB，大图取帧会让 renderer 直接崩在这个共享内存上。
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    'about:blank',
  ], {
    detached: true,
    env: environment,
    // 启动期的 dbus/OOM/vaapi 告警是无害噪音；不读也不会让子进程写满管道。
    stdio: ['ignore', 'ignore', 'ignore'],
  })
}

/**
 * 读 Chromium 写下的调试端口。
 * 文件出现前也可能直接等到进程退出或启动失败，这两种情况立刻显式失败，不空等到总时限。
 */
async function readDevToolsPort(profile: string, child: ChildProcess, guard: AbortController): Promise<number> {
  const file = join(profile, 'DevToolsActivePort')
  let failure: Error | undefined
  const onError = (error: Error): void => {
    failure = error
  }
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    failure = new Error(
      `chromium exited before the DevTools port appeared (code ${String(code)}, signal ${String(signal)})`,
    )
  }
  child.once('error', onError)
  child.once('exit', onExit)
  try {
    for (;;) {
      if (guard.signal.aborted) throw guard.signal.reason
      if (failure !== undefined) {
        throw new ScreenshotError('launch-chromium', `chromium could not be started: ${failure.message}`, {
          cause: failure,
        })
      }
      const port = await readPort(file)
      if (port !== undefined) return port
      await delay(DEVTOOLS_POLL_INTERVAL_MS)
    }
  } finally {
    child.off('error', onError)
    child.off('exit', onExit)
  }
}

async function readPort(file: string): Promise<number | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return undefined
  }
  const port = Number(text.split('\n', 1)[0]?.trim())
  return Number.isSafeInteger(port) && port > 0 ? port : undefined
}

/** 连到页面 target：`/json/list` 里挑一个 page，拿它的 WebSocket 地址。 */
async function connectDevTools(port: number, guard: AbortController): Promise<DevToolsClient> {
  const targets = await step(guard, 'connect-devtools', 'the DevTools target list', fetchTargets(port))
  const target = targets.find(item => item['type'] === 'page' && typeof item['webSocketDebuggerUrl'] === 'string')
    ?? targets.find(item => typeof item['webSocketDebuggerUrl'] === 'string')
  if (target === undefined) {
    throw new ScreenshotError('connect-devtools', 'Chromium exposed no page target to attach to')
  }
  return DevToolsClient.open(target['webSocketDebuggerUrl'] as string, guard)
}

async function fetchTargets(port: number): Promise<JsonRecord[]> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  if (!response.ok) throw new Error(`the DevTools target list answered ${String(response.status)}`)
  const body: unknown = await response.json()
  return Array.isArray(body) ? body.filter(isRecord) : []
}

/**
 * 一次页面的最小 CDP 流程。
 * 归档页无脚本、无远程资源，需要的只有注入、等字体、量尺寸、取图这四步。
 */
async function renderScreenshot(
  client: DevToolsClient,
  options: ScreenshotOptions,
  guard: AbortController,
): Promise<Buffer> {
  await step(guard, 'inject-document', 'Page.enable', client.send('Page.enable'))
  const tree = await step(guard, 'inject-document', 'Page.getFrameTree', client.send('Page.getFrameTree'))
  const frameId = recordOf(recordOf(tree['frameTree'])?.['frame'])?.['id']
  if (typeof frameId !== 'string') {
    throw new ScreenshotError('inject-document', 'DevTools reported no root frame to inject into')
  }
  await step(guard, 'inject-document', 'Page.setDocumentContent', client.send('Page.setDocumentContent', {
    frameId,
    html: options.html,
  }))
  await settleDocument(client, guard)
  const size = await measurePage(client, guard, options.deviceScaleFactor)
  await step(guard, 'measure-page', 'Emulation.setDeviceMetricsOverride', client.send('Emulation.setDeviceMetricsOverride', {
    deviceScaleFactor: options.deviceScaleFactor,
    height: size.height,
    mobile: false,
    width: size.width,
  }))
  const capture = await step(guard, 'capture', 'Page.captureScreenshot', client.send('Page.captureScreenshot', {
    captureBeyondViewport: true,
    format: 'png',
  }))
  const data = capture['data']
  if (typeof data !== 'string' || data === '') {
    throw new ScreenshotError('capture', 'Chromium returned no screenshot data')
  }
  const bytes = Buffer.from(data, 'base64')
  assertPng(bytes)
  return bytes
}

/**
 * 等字体与首轮排版稳定。
 * 用定时器而不是 `requestAnimationFrame`：无头 shell 不保证推进帧调度，定时器一定会跑。
 * 归档页的字体与图片都是 data URI，所以这里不需要等任何网络。
 */
async function settleDocument(client: DevToolsClient, guard: AbortController): Promise<void> {
  await step(guard, 'inject-document', 'document.fonts.ready', client.send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(() => {
  const ready = typeof document.fonts?.ready?.then === 'function' ? document.fonts.ready : Promise.resolve()
  return ready.then(() => new Promise(resolve => setTimeout(() => setTimeout(resolve, 0), 0))).then(() => true)
})()`,
    returnByValue: true,
  }))
}

/**
 * 量整页内容尺寸。
 * `Page.getLayoutMetrics` 的 `cssContentSize` 在内容不足一屏时给的是视口尺寸，所以再读一次滚动尺寸；
 * 两个来源取较大值，长归档页既不会只截一屏，也不会缩到视口大小。
 */
async function measurePage(
  client: DevToolsClient,
  guard: AbortController,
  scale: number,
): Promise<{ width: number, height: number }> {
  const metrics = await step(guard, 'measure-page', 'Page.getLayoutMetrics', client.send('Page.getLayoutMetrics'))
  const css = recordOf(metrics['cssContentSize'])
  const scroll = await step(guard, 'measure-page', 'the document scroll size', client.send('Runtime.evaluate', {
    expression: `(() => {
  const root = document.documentElement
  const body = document.body
  return {
    height: Math.ceil(Math.max(root ? root.scrollHeight : 0, body ? body.scrollHeight : 0)),
    width: Math.ceil(Math.max(root ? root.scrollWidth : 0, body ? body.scrollWidth : 0)),
  }
})()`,
    returnByValue: true,
  }))
  const scrolled = recordOf(recordOf(scroll['result'])?.['value'])
  const width = Math.max(1, Math.ceil(Math.max(numberOf(css?.['width']), numberOf(scrolled?.['width']))))
  const height = Math.max(1, Math.ceil(Math.max(numberOf(css?.['height']), numberOf(scrolled?.['height']))))
  for (const [axis, cssPixels] of [['width', width], ['height', height]] as const) {
    const pixels = Math.ceil(cssPixels * scale)
    if (pixels > MAX_SIDE_DEVICE_PIXELS) {
      throw new ScreenshotError(
        'measure-page',
        `${axis} would be ${String(pixels)} device pixels, above the Chromium limit of ${String(MAX_SIDE_DEVICE_PIXELS)} `
        + `(content ${String(cssPixels)} CSS px at scale ${String(scale)})`,
      )
    }
  }
  return { height, width }
}

function assertPng(bytes: Buffer): void {
  const matched = bytes.byteLength > PNG_SIGNATURE.length
    && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
  if (!matched) {
    throw new ScreenshotError('capture', `Chromium returned ${String(bytes.byteLength)} bytes that are not a PNG`)
  }
}

/** 一条命令或一次等待，超时与取消都换成带阶段或取消原因的错误。 */
function step<T>(guard: AbortController, stage: ScreenshotStage, what: string, work: Promise<T>): Promise<T> {
  if (guard.signal.aborted) return Promise.reject(guard.signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(guard.signal.reason)
    guard.signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        guard.signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        guard.signal.removeEventListener('abort', onAbort)
        reject(error instanceof ScreenshotError
          ? error
          : new ScreenshotError(stage, `${what} failed: ${messageOf(error)}`, { cause: error }))
      },
    )
  })
}

interface PendingCommand {
  resolve: (result: JsonRecord) => void
  reject: (error: unknown) => void
}

/** 极简 CDP 客户端：自增 id、待决表、错误应答转成失败。 */
class DevToolsClient {
  private readonly pending = new Map<number, PendingCommand>()
  private nextId = 1
  private closed: ScreenshotError | undefined

  private constructor(private readonly socket: WebSocket) {}

  static async open(url: string, guard: AbortController): Promise<DevToolsClient> {
    const socket = new WebSocket(url)
    const client = new DevToolsClient(socket)
    socket.addEventListener('message', (event) => {
      client.receive(event.data)
    })
    socket.addEventListener('close', () => {
      client.fail(new ScreenshotError('connect-devtools', 'the DevTools connection closed unexpectedly'))
    })
    await step(guard, 'connect-devtools', 'the DevTools WebSocket', new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => {
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        reject(new Error('the DevTools WebSocket could not be opened'))
      }, { once: true })
    }))
    return client
  }

  send(method: string, params: JsonRecord = {}): Promise<JsonRecord> {
    if (this.closed !== undefined) return Promise.reject(this.closed)
    const id = this.nextId++
    return new Promise<JsonRecord>((resolve, reject) => {
      this.pending.set(id, { reject, resolve })
      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (error: unknown) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  close(): void {
    this.fail(new ScreenshotError('connect-devtools', 'the DevTools connection was closed'))
    this.socket.close()
  }

  private fail(error: ScreenshotError): void {
    this.closed ??= error
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      pending.reject(error)
    }
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    const record = recordOf(message)
    const id = record?.['id']
    if (typeof id !== 'number') {
      // 事件消息没有 id：renderer 崩掉时命令永远不会应答，这里立刻失败，不空等到总时限。
      if (record?.['method'] === 'Inspector.targetCrashed') {
        this.fail(new ScreenshotError('renderer-crashed', 'the Chromium renderer crashed while rendering the archive page'))
      }
      return
    }
    const pending = this.pending.get(id)
    if (pending === undefined) return
    this.pending.delete(id)
    const error = recordOf(record?.['error'])
    if (error !== undefined) {
      pending.reject(new Error(
        `${String(error['message'] ?? 'DevTools command failed')} (${String(error['code'] ?? 'unknown')})`,
      ))
      return
    }
    pending.resolve(recordOf(record?.['result']) ?? {})
  }
}

/** 终止 Chromium 进程树：先 SIGTERM 给有界宽限，进程忽略它再 SIGKILL。 */
async function terminate(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve()
    })
  })
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      // 负 pid 表示整个进程组：Chromium 的 renderer 与 GPU 子进程一起结束。
      process.kill(-pid, signal)
    } catch {
      child.kill(signal)
    }
    if (await settledWithin(exited, TERMINATION_GRACE_MS)) return
  }
}

function settledWithin(done: Promise<void>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false)
    }, ms)
    void done.then(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

async function removeProfile(profile: string): Promise<void> {
  // 清理失败不覆盖原始错误：残留一个临时目录，比让用户看到一条被掩盖的导出失败要好。
  await rm(profile, { force: true, maxRetries: 3, recursive: true }).catch(() => {})
}

async function isExecutable(path: string): Promise<boolean> {
  return access(path, constants.X_OK).then(() => true, () => false)
}

async function isDirectory(path: string): Promise<boolean> {
  return access(path, constants.R_OK).then(() => true, () => false)
}

async function findByPath(name: string): Promise<string | undefined> {
  for (const directory of (process.env['PATH'] ?? '').split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    if (await isExecutable(candidate)) return candidate
  }
  return undefined
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null
}

function recordOf(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
