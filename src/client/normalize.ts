/**
 * 归档采集前的宿主状态归一。
 *
 * 保真归档页搬运的是宿主当下 DOM 的克隆，而宿主的渲染是有保留的：
 * - 历史按页加载，没加载过的轮次根本不在页面上；
 * - 长代码、长输出与搜索结果只画首尾各 8 行，中段被折叠控件取代；
 * - 代码高亮受视口门控，没滚到过的代码块仍是纯文本。
 * 这里把「当前屏幕状态」补齐成「完整、展开、已高亮」的冻结态，并在采集后还原宿主状态。
 */

import {
  FOLD_CARD_SELECTOR,
  FOLD_TOGGLE_SELECTOR,
  HIGHLIGHT_BLOCK_SELECTOR,
} from './dom.ts'

/** 补载历史：宿主连续给不出更早的轮次时，退避重试的次数。 */
const HISTORY_ATTEMPTS = 3
/** 一页历史落到页面上的等待上限。 */
const HISTORY_SETTLE_MS = 5000
/** 整段补载的总时限；超过就显式失败，不产出半成品。 */
const HISTORY_DEADLINE_MS = 60000
/** 退避基数。 */
const RETRY_BASE_DELAY_MS = 300
/** 把一块代码送进视口后，等宿主完成高亮提交的次数。 */
const HIGHLIGHT_ATTEMPTS = 2

/**
 * 归一失败的类型化原因。
 * `stage` 区分「宿主历史加载」与「内容整理」，`attempts` 是已重试次数。
 */
export class ShareNormalizeError extends Error {
  readonly stage: 'history' | 'content'
  readonly attempts: number

  constructor(message: string, details: { stage: 'history' | 'content', attempts: number }) {
    super(message)
    this.name = 'ShareNormalizeError'
    this.stage = details.stage
    this.attempts = details.attempts
  }
}

/**
 * 宿主会话历史的加载入口：对应 `ISession.loadOlder` 与 `SessionSnapshot` 的两个字段。
 * 宿主自己有串行约束（同时只能一页在飞），这里只按页推进并检查结果。
 */
export interface ShareHistory {
  /** 页面之上还有没加载的历史。 */
  hasMore(): boolean
  /** 最近一次加载以失败收场；失败不能被当成「没有更早的历史」。 */
  failed(): boolean
  /** 向前加载一页并发布到页面。 */
  loadOlder(): Promise<void>
}

export interface HistoryHydrationOptions {
  /** 已渲染的轮次数量：每加载一页应当增加，用来确认这一页真的落到了页面上。 */
  renderedTurns(): number
  /** 等宿主完成一次提交与绘制。 */
  settle(): Promise<void>
  signal?: AbortSignal | undefined
  onProgress?: ((pages: number) => void) | undefined
}

export interface NormalizeOptions {
  /** 归一范围：即将导出的内容节点。 */
  roots: readonly HTMLElement[]
  /** 会话滚动容器：高亮门控按视口判定，要把代码块送进视口。 */
  scroll: HTMLElement
  /** 等宿主完成一次提交与绘制。 */
  settle(): Promise<void>
  signal?: AbortSignal | undefined
}

export interface ArchiveNormalization {
  /** 还原展开与滚动位置；幂等。 */
  restore(): void
}

/**
 * 把「全部展开」状态下的历史补进页面：一页一页向前加载，直到宿主报告到达会话开头。
 * @param history - 宿主历史入口。
 * @param options - 页面进度读取、提交等待与取消信号。
 * @returns 实际加载的页数。
 */
export async function hydrateHistory(
  history: ShareHistory,
  options: HistoryHydrationOptions,
): Promise<number> {
  const deadline = Date.now() + HISTORY_DEADLINE_MS
  let pages = 0
  while (history.hasMore()) {
    throwIfAborted(options.signal, 'history', 0)
    if (Date.now() >= deadline) throw timeout(`已加载 ${pages} 页`)
    const before = options.renderedTurns()
    let reason = ''
    let page = 0
    for (let attempt = 1; attempt <= HISTORY_ATTEMPTS; attempt += 1) {
      throwIfAborted(options.signal, 'history', attempt)
      if (Date.now() >= deadline) throw timeout(`已加载 ${pages} 页`)
      if (attempt > 1) await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 2), options.signal)
      reason = await loadPage(history, options, before, attempt)
      if (reason === '') {
        page = 1
        break
      }
    }
    if (page === 0) {
      throw new ShareNormalizeError(
        `补载更早对话失败：${reason}（已重试 ${HISTORY_ATTEMPTS} 次，已加载 ${pages} 页）`,
        { attempts: HISTORY_ATTEMPTS, stage: 'history' },
      )
    }
    pages += 1
    options.onProgress?.(pages)
  }
  return pages
}

/**
 * 采集前把内容补成完整可复现的冻结态：展开折叠中段、把未高亮的代码块送进视口。
 * @param options - 归一范围、滚动容器与提交等待。
 * @returns 采集结束后还原宿主状态的还原器。
 */
export async function normalizeArchiveState(
  options: NormalizeOptions,
): Promise<ArchiveNormalization> {
  const savedScrollTop = options.scroll.scrollTop
  const toggles = expandFolds(options.roots)
  let restored = false
  const restore = (): void => {
    if (restored) return
    restored = true
    for (const toggle of toggles) {
      // 按状态还原而不是按记录反向点一次：用户中途自己收起的块不该被重新展开。
      if (toggle.getAttribute('aria-expanded') === 'true') toggle.click()
    }
    options.scroll.scrollTop = savedScrollTop
  }
  try {
    // 展开是宿主的状态更新，克隆前必须先等它提交到 DOM。
    await options.settle()
    await activateHighlights(options)
    return { restore }
  } catch (error) {
    restore()
    throw error
  }
}

/** 加载一页并确认它落在页面上；成功返回空串，失败返回可定位的原因。 */
async function loadPage(
  history: ShareHistory,
  options: HistoryHydrationOptions,
  before: number,
  attempt: number,
): Promise<string> {
  try {
    await history.loadOlder()
  } catch (error) {
    return messageOf(error)
  }
  if (history.failed()) return '宿主报告该页加载失败'
  const landed = await waitForPage(options, before)
  throwIfAborted(options.signal, 'history', attempt)
  return landed ? '' : `页面在 ${HISTORY_SETTLE_MS}ms 内没有出现更早的轮次`
}

async function waitForPage(options: HistoryHydrationOptions, before: number): Promise<boolean> {
  const deadline = Date.now() + HISTORY_SETTLE_MS
  for (;;) {
    if (options.renderedTurns() > before) return true
    if (Date.now() >= deadline || options.signal?.aborted === true) return false
    await options.settle()
  }
}

/** 点开折叠中段；返回本次点开的控件，供采集后还原。 */
function expandFolds(roots: readonly HTMLElement[]): HTMLElement[] {
  const toggles = new Set<HTMLElement>()
  for (const root of roots) {
    for (const toggle of root.querySelectorAll<HTMLElement>(FOLD_TOGGLE_SELECTOR)) {
      if (toggle.getAttribute('aria-expanded') !== 'false') continue
      if (toggle.closest(FOLD_CARD_SELECTOR) === null) continue
      toggle.click()
      toggles.add(toggle)
    }
  }
  return [...toggles]
}

/**
 * 逐块把未高亮的代码送进视口；宿主在进入视口的那一帧才会生成高亮 DOM。
 * 语言没有语法、或宿主迟迟不给高亮时，内容本身仍是完整的纯文本，不因此判定导出失败。
 */
async function activateHighlights(options: NormalizeOptions): Promise<void> {
  for (const block of collectHighlightBlocks(options.roots)) {
    if (!needsHighlighting(block)) continue
    bringIntoViewport(options.scroll, block)
    for (let attempt = 1; attempt <= HIGHLIGHT_ATTEMPTS; attempt += 1) {
      throwIfAborted(options.signal, 'content', attempt)
      await options.settle()
      if (!needsHighlighting(block)) break
    }
  }
}

function collectHighlightBlocks(roots: readonly HTMLElement[]): Element[] {
  const blocks = new Set<Element>()
  for (const root of roots) {
    for (const block of root.querySelectorAll(HIGHLIGHT_BLOCK_SELECTOR)) blocks.add(block)
  }
  return [...blocks]
}

/**
 * 围栏代码块在没上色时画的是 `<pre>` 纯文本，上色后换成宿主生成的 HTML；
 * diff 行同样是 `<pre>`，但只有上色后才会出现带内联样式的 token。
 * 读文件卡片平时就是文本行，上色后每行变成带内联样式的 span。
 */
function needsHighlighting(block: Element): boolean {
  const content = block.matches('[data-code-block-content]')
    ? block
    : block.querySelector('[data-code-block-content]')
  if (content !== null) {
    const body = content.firstElementChild
    if (body === null || body.localName !== 'pre') return false
    return body.querySelector('span[style]') === null
  }
  return block.querySelector('span[style]') === null
}

/** 用相对位移把块送进视口：不调用 scrollIntoView，避免连带滚动外层文档。 */
function bringIntoViewport(scroll: HTMLElement, block: Element): void {
  const box = scroll.getBoundingClientRect()
  const rect = block.getBoundingClientRect()
  if (rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom) return
  const top = rect.height > box.height ? rect.top : rect.top - (box.height - rect.height) / 2
  const delta = top - box.top
  if (!Number.isFinite(delta) || delta === 0) return
  scroll.scrollTop += delta
}

function timeout(detail: string): ShareNormalizeError {
  return new ShareNormalizeError(
    `补载更早对话超过 ${Math.round(HISTORY_DEADLINE_MS / 1000)} 秒（${detail}）`,
    { attempts: HISTORY_ATTEMPTS, stage: 'history' },
  )
}

function throwIfAborted(
  signal: AbortSignal | undefined,
  stage: 'history' | 'content',
  attempts: number,
): void {
  if (signal?.aborted !== true) return
  throw new ShareNormalizeError('归档采集已取消', { attempts, stage })
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? error.name : `${error.name}: ${error.message}`
  return String(error)
}

/** 取消时立即结束等待，由调用点统一抛出取消错误。 */
function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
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
