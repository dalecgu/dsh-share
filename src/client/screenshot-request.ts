/**
 * 归档页截图链路：把保真归档页的 HTML 交给宿主的截图路由，由宿主侧的 Chromium 渲染成一张 PNG 回传。
 * 浏览器端只负责发请求和校验产物，不再抓取屏幕，也不再依赖 Region Capture 之类的选区能力。
 */

import { SHARE_SCREENSHOT_ROUTE } from './host-route.ts'

/** 宿主启动 Chromium 并渲染整页是重操作，单次请求给足时间。 */
const REQUEST_TIMEOUT_MS = 60_000

/**
 * 一次截图可能连带着拉起浏览器：只对网络错误、5xx 与 429 重试一次，4xx 立即失败。
 * 超时不重试——重试只会让用户多等一个超时周期，Chromium 卡住时重发也不会自愈。
 */
const REQUEST_ATTEMPTS = 2

const RETRY_BASE_DELAY_MS = 500

/** PNG 文件头，用来确认响应真的是图片，而不是 JSON 错误体或代理页。 */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** 失败阶段：`fetch` 网络层，`http` 非 2xx，`payload` 不是 PNG，`timeout` 超时，`abort` 导出已取消。 */
export type ShareScreenshotStage = 'fetch' | 'http' | 'payload' | 'timeout' | 'abort'

/**
 * 截图失败。
 * `message` 自带阶段、尝试次数与 HTTP 状态，状态行直接显示即可定位。
 */
export class ShareScreenshotError extends Error {
  readonly details: {
    attempts: number
    stage: ShareScreenshotStage
    status?: number
  }

  constructor(reason: string, details: ShareScreenshotError['details']) {
    super(`${reason}（阶段 ${details.stage}，尝试 ${details.attempts} 次）`)
    this.name = 'ShareScreenshotError'
    this.details = details
  }
}

/**
 * 把归档页 HTML 渲染成 PNG。
 * @param html - 归档页完整 HTML；Host 用它启动渲染，不需要浏览器再拼一份。
 * @param signal - 导出取消信号。
 * @returns 宿主回传的 PNG 字节。
 */
export async function requestShareScreenshot(html: string, signal?: AbortSignal): Promise<Blob> {
  let lastReason = ''
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal, attempt - 1)
    let timedOut = false
    const timeout = new AbortController()
    const timeoutId = setTimeout(() => {
      timedOut = true
      timeout.abort()
    }, REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(SHARE_SCREENSHOT_ROUTE, {
        body: JSON.stringify({ html }),
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        signal: signal === undefined ? timeout.signal : AbortSignal.any([signal, timeout.signal]),
      })
    } catch (error: unknown) {
      clearTimeout(timeoutId)
      if (timedOut) {
        throw new ShareScreenshotError(
          `等待宿主渲染超过 ${REQUEST_TIMEOUT_MS / 1000} 秒`,
          { attempts: attempt, stage: 'timeout' },
        )
      }
      throwIfAborted(signal, attempt)
      lastReason = `请求失败：${messageOf(error)}`
      if (attempt < REQUEST_ATTEMPTS) {
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), signal)
        continue
      }
      throw new ShareScreenshotError(lastReason, { attempts: attempt, stage: 'fetch' })
    }
    clearTimeout(timeoutId)
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim()
      lastReason = `HTTP ${response.status}${detail === '' ? '' : ` ${detail}`}`
      // 4xx 是请求本身的问题，重试不会改变结果；5xx 与 429 视为瞬时故障。
      if (response.status < 500 && response.status !== 429) {
        throw new ShareScreenshotError(lastReason, {
          attempts: attempt,
          stage: 'http',
          status: response.status,
        })
      }
      if (attempt < REQUEST_ATTEMPTS) {
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), signal)
        continue
      }
      throw new ShareScreenshotError(lastReason, {
        attempts: attempt,
        stage: 'http',
        status: response.status,
      })
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!isPng(bytes)) {
      // 出错时回一份 HTML 或 JSON 的 200 响应不会重试：再跑一次 Chromium 也只会拿到同一份产物。
      throw new ShareScreenshotError(
        `响应不是 PNG（content-type: ${response.headers.get('content-type') ?? '缺失'}，${bytes.byteLength} 字节）`,
        { attempts: attempt, stage: 'payload' },
      )
    }
    return new Blob([bytes], { type: 'image/png' })
  }
  // 循环内每条失败分支都已抛出，这里只为满足控制流收口。
  throw new ShareScreenshotError(lastReason === '' ? '未知失败' : lastReason, {
    attempts: REQUEST_ATTEMPTS,
    stage: 'fetch',
  })
}

function isPng(bytes: Uint8Array): boolean {
  return PNG_MAGIC.every((byte, index) => bytes[index] === byte)
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  // 取消时立即结束等待，由循环顶部的 throwIfAborted 统一抛出取消错误。
  return new Promise((resolve) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      resolve()
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function throwIfAborted(signal: AbortSignal | undefined, attempt: number): void {
  if (signal?.aborted !== true) return
  throw new ShareScreenshotError('导出已取消', { attempts: attempt, stage: 'abort' })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
