/**
 * 保真归档页：把宿主同一次构建渲染出的会话 DOM、样式表、字体与图标原样搬进一个静态 HTML。
 *
 * 宿主侧没有渲染引擎，也不能回落到别的字体，所以归档页只负责搬运与内联：
 * - 消息节点保留原类名（含 CSS Module 哈希）、`data-plugin` 锚点链和内联样式；
 * - 样式表按宿主注入顺序整体内联，级联顺序不变；
 * - 页面级状态（主题、平台、字号、宽度轴）原样复制，脱离宿主后配色与列宽一致；
 * - 图标 sprite、字体、图片内联为 data URI，`blob:` 图片在页面内读成 data URI；
 * - 归档页不带脚本、不加载远程资源，交互控件用 `inert` 关掉而不改布局。
 */
import type { ShareMessage } from './content.ts'
import type { ShareSettings } from './settings.ts'
import { ARCHIVE_STYLE } from './html-style.ts'
import { cloneForArchive, visibleAssistantElements } from './message.ts'
import { STYLE_ID } from './styles.ts'

/** 单个内嵌资源上限。 */
const MAX_RESOURCE_BYTES = 8 * 1024 * 1024
/** 一次导出的资源总量上限。 */
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
/** 一次导出的资源数量上限。 */
const MAX_RESOURCES = 100
/** 一次导出的资源读取总时限。 */
const RESOURCE_DEADLINE_MS = 30000
/** 单个请求的时限。 */
const MAX_FETCH_MS = 10000
/** 取不到的引用替换成空数据 URI：既不留远程地址，也不改变声明的形状。 */
const BLANK_RESOURCE = 'url(data:,)'
const IMAGE_TYPE = /^image\/(?:png|jpeg|gif|webp|avif)$/
const FONT_TYPE = /^(?:font\/[\w.+-]+|application\/(?:font[\w.+-]*|vnd\.ms-fontobject|x-font[\w.+-]*))$/
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi
const RESOURCE_PROTOCOL = /^(?:https?|blob|dsh-app):$/
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  avif: 'image/avif',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  otf: 'font/otf',
  png: 'image/png',
  ttf: 'font/ttf',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
}
/** 宿主写在祖先内联样式里的宽度轴与字号：脱离宿主后由归档页自己钉住。 */
const LAYOUT_PROPERTIES = [
  '--dsh-chat-content-width',
  '--dsh-chat-end-inset',
  '--dsh-composer-height',
  '--dsh-composer-side-clearance',
  '--dsh-code-font-size',
  '--dsh-content-font-size',
  '--dsh-conversation-viewport-height',
  '--dsh-conversation-viewport-width',
  '--dsh-scrollbar-width',
  '--dsh-terminal-font-size',
]
/** CSS 自定义属性值里不接受的内容。 */
const UNSAFE_VALUE = /[;{}<>\\]|url\s*\(|expression\s*\(/i

interface Budget {
  bytes: number
  count: number
  deadline: number
  missing: number
}

interface StyleSource {
  /** 该样式表里相对 URL 的解析基准。 */
  base: string
  text: string
}

function createBudget(): Budget {
  return { bytes: 0, count: 0, deadline: Date.now() + RESOURCE_DEADLINE_MS, missing: 0 }
}

/** 解析相对引用；片段、空值和不可内联的协议返回 undefined。 */
function resolveResource(value: string, base: string): string | undefined {
  const target = value.trim()
  if (!target || target.startsWith('#')) return undefined
  if (target.startsWith('data:')) return target
  try {
    const url = new URL(target, base)
    if (!RESOURCE_PROTOCOL.test(url.protocol) || url.username || url.password) return undefined
    return url.href
  } catch {
    return undefined
  }
}

/** 静态服务可能把字体报成 octet-stream 或干脆不报类型，此时按扩展名判定真实类型。 */
function resolveType(href: string, declared: string): string {
  if (declared && !/^(?:application|binary)\/octet-stream$/.test(declared)) return declared
  const extension = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(href)?.[1]?.toLowerCase() ?? ''
  // 类型不明又不认识扩展名：当成不认识的资源，计入缺失而不是塞进 data URI 冒充字体。
  return MIME_BY_EXTENSION[extension] ?? ''
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { resolve(String(reader.result)) }
    reader.onerror = () => { reject(new Error('resource encoding failed')) }
    reader.readAsDataURL(blob)
  })
}

/** 限时限量读取一个资源；失败返回 undefined，由调用方计入缺失。 */
async function readResource(href: string, budget: Budget): Promise<string | undefined> {
  const remaining = budget.deadline - Date.now()
  if (remaining <= 0 || budget.count >= MAX_RESOURCES) return undefined
  budget.count++
  try {
    const response = await fetch(href, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(Math.min(MAX_FETCH_MS, remaining)),
    })
    const type = resolveType(href, (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase())
    if (!response.ok || !response.body || !(IMAGE_TYPE.test(type) || FONT_TYPE.test(type))) return undefined
    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_RESOURCE_BYTES || budget.bytes + size > MAX_TOTAL_BYTES) return undefined
        chunks.push(new Uint8Array(value))
      }
    } finally {
      await reader.cancel()
    }
    const data = await toDataUrl(new Blob(chunks, { type }))
    budget.bytes += size
    return data
  } catch {
    return undefined
  }
}

/** 同一地址只读一次；失败也只计一次缺失。 */
function embed(
  href: string,
  budget: Budget,
  cache: Map<string, Promise<string | undefined>>,
): Promise<string | undefined> {
  if (href.startsWith('data:')) return Promise.resolve(href)
  const cached = cache.get(href)
  if (cached) return cached
  const pending = readResource(href, budget).then((data) => {
    if (!data) budget.missing++
    return data
  })
  cache.set(href, pending)
  return pending
}

/** 把一段 CSS 里的引用逐个内联；取不到的换成空资源，绝不留下远程地址。 */
async function inlineCssResources(
  css: string,
  base: string,
  budget: Budget,
  cache: Map<string, Promise<string | undefined>>,
): Promise<string> {
  const parts: string[] = []
  const pending: Promise<void>[] = []
  let cursor = 0
  for (const match of css.matchAll(CSS_URL)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (!raw || raw.startsWith('#') || raw.startsWith('data:')) continue
    parts.push(css.slice(cursor, match.index))
    cursor = match.index + match[0].length
    const slot = parts.length
    parts.push('')
    const target = resolveResource(raw, base)
    if (!target) {
      budget.missing++
      parts[slot] = BLANK_RESOURCE
      continue
    }
    pending.push(embed(target, budget, cache).then((data) => {
      parts[slot] = data ? `url("${data}")` : BLANK_RESOURCE
    }))
  }
  parts.push(css.slice(cursor))
  await Promise.all(pending)
  return parts.join('')
}

/** 读出宿主已加载样式表的规则文本；跨源表读不到时退回原始字节。 */
function serializeSheet(link: HTMLLinkElement): string | undefined {
  const sheet = link.sheet
  if (!sheet) return undefined
  try {
    return [...sheet.cssRules].map(rule => rule.cssText).join('\n')
  } catch {
    return undefined
  }
}

async function fetchSheet(href: string): Promise<string | undefined> {
  try {
    const response = await fetch(href, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(MAX_FETCH_MS),
    })
    return response.ok ? await response.text() : undefined
  } catch {
    return undefined
  }
}

/**
 * 按文档顺序收集宿主样式：插件注入的 `<style data-plugin>` 以 `document.baseURI` 为基准，
 * 壳层 `<link rel=stylesheet>` 以样式表自身地址为基准，两者的相对 URL 不能混用。
 */
async function collectStyles(document: Document, budget: Budget): Promise<StyleSource[]> {
  const sources: StyleSource[] = []
  const base = document.baseURI
  // 串行读取：级联顺序就是文档顺序，宿主的 `<link>` 最多一两个，退化为 fetch 的代价可以忽略。
  for (const node of document.head.querySelectorAll('style, link[rel~="stylesheet"]')) {
    if (node.localName === 'style') {
      const element = node as HTMLStyleElement
      // 插件自己的选择界面样式属于宿主交互，不进归档页。
      if (element.id === STYLE_ID) continue
      const text = element.textContent ?? ''
      if (text.trim()) sources.push({ base, text })
      continue
    }
    const link = node as HTMLLinkElement
    const href = link.href
    if (!href) continue
    const text = serializeSheet(link) ?? await fetchSheet(href)
    if (text?.trim()) sources.push({ base: href, text })
    else budget.missing++
  }
  return sources
}

/**
 * 找出会话正文的祖先链（正文容器 → … → 消息流容器），用来保留宿主哈希类名的排版上下文。
 * 一轮问答的兄弟节点（提问、回答、过程分组、turn-tail）都挂在同一个消息流容器下，
 * 以 turn-tail 作锚点最稳；过程分组里的成员不可能是这条链的终点。
 */
function conversationChain(source: Document): Element[] {
  const content = source.querySelector('[data-conversation-content]')
  if (!content) return []
  const flow = content.querySelector('[data-chat-flow-kind="turn-tail"]') ?? content.querySelector('[data-chat-flow-kind]')
  const container = flow?.parentElement
  if (!container || !content.contains(container)) return []
  const chain: Element[] = []
  for (let node: Element | null = container; node; node = node.parentElement) {
    if (node === content) {
      chain.unshift(node)
      return chain
    }
    if (node === source.documentElement) return []
    chain.unshift(node)
  }
  return []
}

/** 直接把宿主的祖先链克隆成只有属性没有子节点的骨架。 */
function cloneChain(chain: readonly Element[], output: Document, root: Element): Element {
  let container = root
  for (const element of chain) {
    const clone = output.importNode(element, false) as Element
    for (const name of clone.getAttributeNames()) {
      if (/^on/i.test(name) || name === 'contenteditable' || name === 'inert' || name === 'tabindex'
        || name === 'data-conversation-session') clone.removeAttribute(name)
    }
    container.append(clone)
    container = clone
  }
  return container
}

/** 复制页面级状态：主题、平台、语言、输入模态与 body 上的全部内联变量。 */
function copyPageState(source: Document, output: Document, locale: 'zh' | 'en'): void {
  const fromHtml = source.documentElement
  const toHtml = output.documentElement
  for (const name of ['lang', 'dir', 'color-scheme', 'style']) {
    const value = fromHtml.getAttribute(name)
    if (value) toHtml.setAttribute(name, value)
  }
  for (const { name, value } of fromHtml.attributes) {
    if (name.startsWith('data-')) toHtml.setAttribute(name, value)
  }
  // 宿主还没写 lang 时按导出语言给一个，字体回落不至于落到别的语言上。
  if (!toHtml.hasAttribute('lang')) toHtml.setAttribute('lang', locale === 'zh' ? 'zh-CN' : 'en')
  for (const { name, value } of source.body.attributes) {
    if (name === 'style' || name.startsWith('data-')) output.body.setAttribute(name, value)
  }
}

/**
 * 读出宽度轴与字号在消息节点上的真实值，钉在归档页上，使列宽不依赖宿主的测量脚本。
 * 从最近消息的一层祖先往外收，第一个有值的祖先即宿主最终继承给消息的取值。
 */
function readLayoutState(source: Document, chain: readonly Element[]): ReadonlyArray<readonly [string, string]> {
  const view = source.defaultView
  if (!view || chain.length === 0) return []
  const styles = [...chain].reverse().map(element => view.getComputedStyle(element))
  const state: Array<readonly [string, string]> = []
  for (const name of LAYOUT_PROPERTIES) {
    for (const style of styles) {
      const value = style.getPropertyValue(name).trim()
      if (!value || value === 'initial') continue
      if (UNSAFE_VALUE.test(value)) break
      state.push([name, value])
      break
    }
  }
  return state
}

/** 图标以 `<use href="#symbol">` 引用文档级 sprite，归档页必须带上同一份 sprite。 */
function importIconSprite(source: Document, output: Document): void {
  const sprite = source.querySelector('svg[data-dsh-icon-sprite]')
  if (!sprite) return
  const clone = output.importNode(sprite, true)
  for (const element of [clone, ...clone.querySelectorAll('*')]) {
    for (const name of element.getAttributeNames()) {
      if (/^on/i.test(name)) element.removeAttribute(name)
    }
  }
  output.body.prepend(clone)
}

/** 内联归档 DOM 里的图片与内联样式引用；取不到的图片留可见占位。 */
async function inlineDomResources(
  root: ParentNode,
  base: string,
  output: Document,
  locale: 'zh' | 'en',
  budget: Budget,
  cache: Map<string, Promise<string | undefined>>,
): Promise<void> {
  const missingLabel = locale === 'zh' ? '[图片未能内嵌]' : '[Image could not be embedded]'
  await Promise.all([...root.querySelectorAll('img')].map(async (image) => {
    const raw = image.getAttribute('src') ?? ''
    if (!raw.trim()) return
    const target = resolveResource(raw, base)
    const data = target ? await embed(target, budget, cache) : undefined
    if (data) {
      image.setAttribute('src', data)
      return
    }
    if (!target) budget.missing++
    const placeholder = output.createElement('span')
    placeholder.setAttribute('data-dsh-archive-missing', '')
    placeholder.setAttribute('role', 'img')
    placeholder.setAttribute('aria-label', missingLabel)
    placeholder.textContent = missingLabel
    for (const name of ['class', 'style', 'width', 'height']) {
      const value = image.getAttribute(name)
      if (value) placeholder.setAttribute(name, value)
    }
    image.replaceWith(placeholder)
  }))
  const styled = [...root.querySelectorAll('[style]')].filter(element => element.getAttribute('style')!.includes('url('))
  await Promise.all(styled.map(async (element) => {
    const style = element.getAttribute('style') ?? ''
    element.setAttribute('style', await inlineCssResources(style, base, budget, cache))
  }))
}

/** 生成无脚本、无远程依赖、与原会话视图一致的静态归档页。 */
export async function createArchiveHtml(
  document: Document,
  messages: readonly ShareMessage[],
  locale: 'zh' | 'en',
  settings: ShareSettings,
): Promise<{ html: string, missingImages: number }> {
  const budget = createBudget()
  const cache = new Map<string, Promise<string | undefined>>()
  // 异步读取前固定选择内容：宿主后续滚动或更新不再影响导出结果。
  const snapshots = messages.map((message) => {
    const visible = message.role === 'assistant'
      ? visibleAssistantElements(message.elements, settings.hideProcess)
      : message.elements
    const hideReasoning = message.role === 'assistant' && settings.hideProcess
    return {
      elements: visible.map(element => cloneForArchive(element, { hideReasoning })),
      omittedBefore: message.omittedBefore,
      role: message.role,
    }
  })
  const chain = conversationChain(document)
  const layout = readLayoutState(document, chain)
  const styleSources = await collectStyles(document, budget)

  const output = document.implementation.createHTMLDocument(locale === 'zh' ? '对话分享' : 'Shared conversation')
  copyPageState(document, output, locale)
  output.documentElement.setAttribute('data-dsh-archive', '')
  for (const [name, value] of layout) output.documentElement.style.setProperty(name, value)

  const charset = output.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  const viewport = output.createElement('meta')
  viewport.setAttribute('name', 'viewport')
  viewport.setAttribute('content', 'width=device-width, initial-scale=1')
  // 内联样式与 data URI 可用，脚本、网络与表单一律不允许：万有一处漏改也不会去加载远程资源。
  const policy = output.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
  output.head.append(charset, viewport, policy)
  for (const source of styleSources) {
    const style = output.createElement('style')
    style.setAttribute('data-dsh-archive-host', '')
    style.textContent = await inlineCssResources(source.text, source.base, budget, cache)
    output.head.append(style)
  }
  const archiveStyle = output.createElement('style')
  archiveStyle.setAttribute('data-dsh-archive-style', '')
  archiveStyle.textContent = ARCHIVE_STYLE
  output.head.append(archiveStyle)

  importIconSprite(document, output)
  const root = output.createElement('main')
  root.setAttribute('data-dsh-archive-root', '')
  // 静态阅读物：控件不可交互、不可聚焦，但不参与任何布局计算。
  root.setAttribute('inert', '')
  const container = cloneChain(chain, output, root)
  if (chain.length === 0) root.setAttribute('data-dsh-archive-plain', '')
  output.body.append(root)

  for (const message of snapshots) {
    if (message.omittedBefore > 0) {
      const omission = output.createElement('p')
      omission.setAttribute('data-dsh-archive-omitted', '')
      omission.textContent = locale === 'zh'
        ? `中间省略 ${message.omittedBefore} 组对话`
        : `${message.omittedBefore} conversation groups omitted`
      container.append(omission)
    }
    for (const element of message.elements) container.append(output.importNode(element, true))
  }

  await inlineDomResources(root, document.baseURI, output, locale, budget, cache)
  // 页面级内联变量同样可能带引用，逐个内联后再序列化。
  for (const element of [output.documentElement, output.body]) {
    const style = element.getAttribute('style')
    if (style?.includes('url(')) {
      element.setAttribute('style', await inlineCssResources(style, document.baseURI, budget, cache))
    }
  }
  // 内嵌结束后才知道总缺失数；缺失必须显式可见，不能静默降级还报成功。
  if (budget.missing > 0) {
    const notice = output.createElement('p')
    notice.setAttribute('data-dsh-archive-notice', '')
    notice.textContent = locale === 'zh'
      ? `有 ${budget.missing} 项资源未能内嵌`
      : `${budget.missing} resource${budget.missing === 1 ? '' : 's'} could not be embedded`
    root.prepend(notice)
  }
  output.title = locale === 'zh' ? '对话分享' : 'Shared conversation'
  return { html: `<!doctype html>\n${output.documentElement.outerHTML}`, missingImages: budget.missing }
}
