// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Fragment } from 'react'
import { IconShareOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  apply,
  createShareRuntime,
  ShareAction,
  ShareConversationAction,
  type ShareActionProps,
  type ShareConversationActionProps,
  type ShareRuntime,
  UNRESOLVED_TURN,
} from '../src/client/index.ts'

const transcript = vi.hoisted(() => ({
  createShareMarkdownFromTranscript: vi.fn(),
  fetchTranscript: vi.fn(),
}))
vi.mock('../src/client/transcript.ts', () => transcript)

interface ConversationFixture {
  column: HTMLElement
  root: HTMLElement
  scroll: HTMLElement
  source: HTMLButtonElement
}

function createMemoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    clear: () => entries.clear(),
    getItem: key => entries.get(key) ?? null,
    key: index => Array.from(entries.keys())[index] ?? null,
    removeItem: key => { entries.delete(key) },
    setItem: (key, value) => { entries.set(key, value) },
  }
}

/** 记录<a download>落地的文件名与创建的 Blob，用于断言三种产物都真的走了下载。 */
function recordDownloads(): { blobs: Blob[], files: string[] } {
  const blobs: Blob[] = []
  const files: string[] = []
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn((blob: Blob) => {
      blobs.push(blob)
      return `blob:dsh-share-${blobs.length}`
    }),
  })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  vi.spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    files.push(this.download)
  })
  return { blobs, files }
}

/** jsdom 的 Blob 没有 text()，用 FileReader 读回导出内容。 */
async function lastArchiveHtml(blobs: readonly Blob[]): Promise<string> {
  const archive = blobs.filter(blob => blob.type.startsWith('text/html')).at(-1)
  if (!archive) throw new Error('没有 HTML 导出')
  return await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { resolve(String(reader.result)) }
    reader.onerror = () => { reject(new Error('读取导出内容失败')) }
    reader.readAsText(archive)
  })
}

/** 一份带 PNG 文件头的字节：截图链路按魔数校验，不能只造个 Blob 类型。 */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x1a, 0x0b, 0x0c])

/**
 * 宿主截图路由的替身：`fetch` 直接回响应，链路里的超时、重试与 PNG 校验都走真实实现。
 * 每次调用的归档页 HTML 都记下来，供断言「送过去的是归档页本身」。
 */
function mockScreenshotRoute(
  respond: (html: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: () => number, sent: string[] } {
  const sent: string[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe('api/share.screenshot')
    expect(init?.method).toBe('POST')
    expect((init?.headers as Record<string, string>)['content-type']).toBe('application/json')
    const body = JSON.parse(String(init?.body)) as { html: string }
    sent.push(body.html)
    return respond(body.html, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls: () => fetchMock.mock.calls.length, sent }
}

function pngResponse(): Response {
  return new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' }, status: 200 })
}

function failureResponse(status: number, body: string): Response {
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' }, status })
}

function createConversation(): ConversationFixture {
  const root = document.createElement('main')
  root.dataset.phase = 'active'
  root.innerHTML = `
    <header><button data-header-share-source type="button">分享</button></header>
    <div data-conversation-scroll>
      <div data-test-chat-column></div>
      <div data-composer-seat><textarea>继续对话</textarea></div>
    </div>`
  document.body.append(root)
  return {
    column: root.querySelector('[data-test-chat-column]') as HTMLElement,
    root,
    scroll: root.querySelector('[data-conversation-scroll]') as HTMLElement,
    source: root.querySelector('[data-header-share-source]') as HTMLButtonElement,
  }
}

function addTurn(
  fixture: ConversationFixture,
  id: string,
  turn: number,
  process = false,
): HTMLElement {
  const container = document.createElement('div')
  container.innerHTML = process
    ? `
      <div data-chat-flow-kind="user"><div data-time-hover-root><p>问题 ${id}</p><div><button>复制</button></div></div></div>
      <div data-chat-flow-kind="assistant-step"><div data-variant="think">Think 中间步骤</div><p>中间说明</p></div>
      <div data-chat-flow-kind="tool-call"><div data-disclosure-row><span>Bash</span><span>pnpm test</span></div></div>
      <div data-chat-flow-kind="assistant-step"><div data-variant="think">Think 最终步骤</div><article><p>最终回答 ${id}</p></article></div>
      <div data-chat-flow-kind="turn-tail"><div data-turn-tail="${turn}"><div><button>复制</button><button>分支</button></div></div></div>`
    : `
      <div data-chat-flow-kind="user"><div data-time-hover-root><p>问题 ${id}</p><div><button>复制</button></div></div></div>
      <div data-chat-flow-kind="assistant-step"><article><p>回答 ${id}</p></article></div>
      <div data-chat-flow-kind="turn-tail"><div data-turn-tail="${turn}"><div><button>复制</button><button>分支</button><span>1 秒</span></div></div></div>`
  fixture.column.append(...Array.from(container.children))
  return fixture.column.querySelector(`[data-turn-tail="${turn}"]`) as HTMLElement
}

function actionProps(
  runtime: ShareRuntime,
  messageId = 'message-1',
  sessionId = 'session-1',
): ShareActionProps {
  const locale = {
    active: runtime.getLocale(),
    locales: [],
    revision: 0,
  } as const
  return {
    messageId,
    sessionId,
    shareRuntime: runtime,
    useShareLocale: selector => selector(locale),
    useShareSelection: () => { throw new Error('ShareAction must not subscribe to selection state') },
    useSessions: selector => selector({ byId: { [sessionId]: { title: '测试对话' } } } as never),
    useSession: () => { throw new Error('ShareAction must not subscribe to the session') },
  } as ShareActionProps
}

function headerProps(runtime: ShareRuntime, sessionId = 'session-1'): ShareConversationActionProps {
  const selection = runtime.selectionFor(sessionId)
  const locale = {
    active: runtime.getLocale(),
    locales: [],
    revision: 0,
  } as const
  return {
    sessionId,
    shareRuntime: runtime,
    useShareLocale: selector => selector(locale),
    useShareSelection: selector => selector(selection.getSnapshot()),
    useSessions: selector => selector({ byId: { [sessionId]: { title: '测试对话' } } } as never),
  } as ShareConversationActionProps
}

function clickHeaderShare(runtime: ShareRuntime, source: HTMLButtonElement): void {
  const tooltip = ShareConversationAction(headerProps(runtime))
  const button = tooltip.props.children
  button.props.onClick({ currentTarget: source })
}

function triggerShareAction(
  tail: HTMLElement,
  runtime: ShareRuntime,
  messageId = 'message-1',
): HTMLButtonElement {
  const button = document.createElement('button')
  button.dataset.dshShareButton = ''
  tail.lastElementChild?.append(button)
  const tooltip = ShareAction(actionProps(runtime, messageId))
  tooltip.props.children.props.onClick({ currentTarget: button })
  return button
}

/** 按真实 DSH 的座位结构追加若干行：每个轮次座位都带 data-chat-turn。 */
function addRows(fixture: ConversationFixture, html: string): void {
  const container = document.createElement('div')
  container.innerHTML = html
  fixture.column.append(...Array.from(container.children))
}

function clickShareAction(button: HTMLButtonElement, runtime: ShareRuntime, messageId = 'message-1'): void {
  const tooltip = ShareAction(actionProps(runtime, messageId))
  tooltip.props.children.props.onClick({ currentTarget: button })
}

beforeEach(() => {
  document.documentElement.lang = 'zh-CN'
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: createMemoryStorage(),
  })
  Object.defineProperty(window.HTMLImageElement.prototype, 'decode', {
    configurable: true,
    value: vi.fn(async () => undefined),
  })
  // 原文链路与取帧能力都由各自的实现方保证，这里只验证运行时接线的契约。
  transcript.fetchTranscript.mockReset()
  transcript.fetchTranscript.mockImplementation(async (_sessionId: string, turns: readonly number[]) =>
    turns.flatMap(turn => [
      { omittedBefore: 0, role: 'user', text: `问题 ${turn}`, turn },
      { omittedBefore: 0, role: 'assistant', text: `回答 ${turn}`, turn },
    ]))
  transcript.createShareMarkdownFromTranscript.mockReset()
  transcript.createShareMarkdownFromTranscript.mockReturnValue('# 分享')
})

afterEach(() => {
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('分享按钮运行时', () => {
  it.each([
    ['消息', 1, false],
    ['消息', 0, true],
    ['Header', 1, false],
    ['Header', 0, true],
  ] as const)('%s 入口 detail=%s 时在打开分享前保留焦点=%s', (entry, detail, keepFocus) => {
    const fixture = createConversation()
    const tail = addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    const source = entry === 'Header' ? fixture.source : document.createElement('button')
    if (entry === '消息') tail.append(source)
    const enter = vi.spyOn(runtime, 'enterSelection').mockImplementation(() => {
      expect(document.activeElement === source).toBe(keepFocus)
    })
    const tooltip = entry === 'Header'
      ? ShareConversationAction(headerProps(runtime))
      : ShareAction(actionProps(runtime))
    source.focus()
    expect(document.activeElement).toBe(source)
    tooltip.props.children.props.onClick({ currentTarget: source, detail })
    expect(enter).toHaveBeenCalledWith('session-1', source, entry === '消息' ? 1 : undefined, '测试对话')
    runtime.dispose()
  })

  it('单轮分享按钮定位不到轮次时保留单轮范围并显式告警', () => {
    const runtime = createShareRuntime(document)
    const button = document.createElement('button')
    button.dataset.dshShareButton = ''
    document.body.append(button)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const enter = vi.spyOn(runtime, 'enterSelection').mockImplementation(() => {})
    const tooltip = ShareAction(actionProps(runtime))
    tooltip.props.children.props.onClick({ currentTarget: button })

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('定位不到所属轮次'),
      expect.objectContaining({ hasTurnRow: false, hasTurnTail: false, sessionId: 'session-1' }),
    )
    // 范围仍是「只这一组」：用 UNRESOLVED_TURN 标记，而不是退回整段选择。
    expect(Number.isNaN(UNRESOLVED_TURN)).toBe(true)
    expect(enter).toHaveBeenCalledWith('session-1', button, UNRESOLVED_TURN, '测试对话')
    warn.mockRestore()
    runtime.dispose()
  })

  it('找不到会话滚动容器时显式告警且不进入选择模式', () => {
    const runtime = createShareRuntime(document)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    runtime.enterSelection('session-missing', document.createElement('button'))

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[data-conversation-scroll]'),
      expect.objectContaining({ sessionId: 'session-missing', hasPhaseRoot: false }),
    )
    expect(runtime.selectionFor('session-missing').getSnapshot().active).toBe(false)
    warn.mockRestore()
    runtime.dispose()
  })

  it('通过官方消息与 Header 插槽注册双入口，并在卸载时清理', () => {
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const disposeRegistration = vi.fn()
    const disposeLocale = vi.fn()
    const injectionDisposers: Array<() => void> = []
    const register = vi.fn(() => disposeRegistration)
    const subscribeLocale = vi.fn(() => disposeLocale)
    const injectSlot = vi.fn((_name: string, callback: () => void | (() => void)) => {
      const dispose = callback()
      if (dispose) injectionDisposers.push(dispose)
    })

    const localeSnapshot = { active: 'zh', locales: [], revision: 0 } as const
    apply({
      locale: {
        getLocale: () => localeSnapshot,
        getSnapshot: () => localeSnapshot,
        subscribe: subscribeLocale,
      },
      slots: { inject: injectSlot, register },
    } as never)

    expect(injectSlot).toHaveBeenCalledWith('conversation.chat.assistant-actions', expect.any(Function))
    expect(injectSlot).toHaveBeenCalledWith('conversation.session.header.utilities', expect.any(Function))
    const actionRegistration = register.mock.calls.find(call =>
      (call[0] as { name: string }).name === 'conversation.chat.assistant-actions')
    const headerRegistration = register.mock.calls.find(call =>
      (call[0] as { name: string }).name === 'conversation.session.header.utilities')
    const [actionOptions, actionComponent] = actionRegistration as unknown as [
      {
        name: string
        id: string
        order: number
        inject(sessionId: string): { shareRuntime: ShareRuntime }
      },
      (props: ShareActionProps) => ReturnType<typeof ShareAction>,
    ]
    expect(actionOptions).toMatchObject({
      name: 'conversation.chat.assistant-actions',
      id: 'share',
      order: 20,
    })

    const runtime = actionOptions.inject('session-one').shareRuntime
    expect(subscribeLocale).not.toHaveBeenCalled()
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()
    const [headerOptions, headerComponent] = headerRegistration as unknown as [
      {
        name: string
        id: string
        order: number
        inject(sessionId: string): { shareRuntime: ShareRuntime }
      },
      (props: ShareConversationActionProps) => ReturnType<typeof ShareConversationAction>,
    ]
    expect(headerOptions).toMatchObject({
      name: 'conversation.session.header.utilities',
      id: 'share-conversation',
      order: -10,
    })
    expect(headerOptions.inject('session-one').shareRuntime).toBe(runtime)
    expect(subscribeLocale).not.toHaveBeenCalled()

    const action = actionComponent(actionProps(runtime, 'message-one'))
    expect(action.type).toBe(Tooltip)
    expect(action.props).toMatchObject({ label: '分享', side: 'bottom' })
    expect(action.props.children.type).toBe('button')
    expect(action.props.children.props).toMatchObject({
      'data-dsh-share-button': '',
      'aria-label': '分享当前问答',
    })
    expect(action.props.children.props.children).toMatchObject({
      type: IconShareOutlineRegular,
      props: { size: 16 },
    })

    const header = headerComponent(headerProps(runtime))
    expect(header.type).toBe(Tooltip)
    expect(header.props).toMatchObject({ label: '分享对话', side: 'bottom' })
    expect(header.props.children.props).toMatchObject({
      'data-dsh-share-conversation': '',
      'aria-label': '分享对话',
    })
    header.props.children.props.onClick({ currentTarget: fixture.source })
    expect(subscribeLocale).toHaveBeenCalledOnce()

    const styleText = document.getElementById('dsh-share-style')?.textContent ?? ''
    expect(styleText).toContain('[data-dsh-share-button] { order: 1; }')
    expect(styleText).toContain('[data-dsh-share-turn-select]')
    expect(styleText).toContain('[data-dsh-share-selection-footer]')
    expect(styleText).toContain('height: 66px')
    // 窄屏多出一行「不展示过程」开关，底栏相应加高。
    expect(styleText).toContain('height: 148px')
    // 生成图片相关的样式随功能一起移除。
    expect(styleText).not.toContain('[data-dsh-share-card]')
    expect(styleText).not.toContain('.dsh-share-dialog__')
    expect(styleText).not.toContain('[data-dsh-share-select]')

    for (const dispose of injectionDisposers) dispose()
    expect(disposeRegistration).toHaveBeenCalledTimes(2)
    expect(disposeLocale).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()
    expect(document.getElementById('dsh-share-style')).toBeNull()
  })

  it('使用 DSH 官方语言状态渲染英文，而不是依赖固定的 HTML lang', () => {
    const fixture = createConversation()
    const tail = addTurn(fixture, 'one', 1)
    let locale: 'zh' | 'en' = 'en'
    const runtime = createShareRuntime(document, {
      getLocale: () => locale,
    })
    const action = ShareAction(actionProps(runtime, 'message-en'))
    const header = ShareConversationAction(headerProps(runtime))

    expect(action.props.label).toBe('Share')
    expect(action.props.children.props['aria-label']).toBe('Share this Q&A')
    expect(header.props.label).toBe('Share conversation')
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()

    locale = 'zh'
    triggerShareAction(tail, runtime)
    const toggleLabel = fixture.scroll.querySelector('[data-dsh-share-selection-hide-process]')
    expect(toggleLabel?.textContent).toBe('不展示过程')

    runtime.dispose()
  })

  it('选择模式打开时跟随 DSH 语言刷新完整操作栏', () => {
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    let locale: 'zh' | 'en' = 'zh'
    let notifyLocale = (): void => undefined
    const disposeLocale = vi.fn()
    const runtime = createShareRuntime(document, {
      getLocale: () => locale,
      subscribeLocale: (listener) => {
        notifyLocale = listener
        return disposeLocale
      },
    })
    clickHeaderShare(runtime, fixture.source)

    locale = 'en'
    notifyLocale()

    const footer = fixture.scroll.querySelector('[data-dsh-share-selection-footer]') as HTMLElement
    const selectAll = footer.querySelector<HTMLButtonElement>('[data-dsh-share-select-all]')
    const cancel = footer.querySelector<HTMLButtonElement>('[data-dsh-share-selection-cancel]')
    const formats = [...footer.querySelectorAll<HTMLButtonElement>('[data-dsh-share-export-format]')]
    expect(selectAll?.ariaLabel).toBe('Select all')
    expect(selectAll?.textContent).toBe('Select all')
    expect(footer.querySelector('[data-dsh-share-selection-count]')?.textContent)
      .toBe('2 items selected')
    expect(cancel?.ariaLabel).toBe('Cancel')
    expect(cancel?.title).toBe('Cancel')
    expect(cancel?.querySelector('[data-dsh-share-icon="close"]')).not.toBeNull()
    expect(formats.map(button => button.textContent)).toEqual(['Markdown', 'HTML', 'Image'])
    expect(formats.map(button => button.dataset.dshShareExportFormat)).toEqual(['markdown', 'html', 'image'])
    expect([...fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-turn-select]')]
      .map(button => button.ariaLabel)).toEqual(['Unselect question', 'Unselect answer'])

    runtime.cancelSelection('session-1')
    expect(disposeLocale).toHaveBeenCalledOnce()
    runtime.dispose()
    expect(disposeLocale).toHaveBeenCalledOnce()
  })

  it('运行时重复释放不会报错', () => {
    const runtime = createShareRuntime(document)
    runtime.dispose()
    runtime.dispose()
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()
  })

  it('把单轮分享按钮显示在分支右侧，并保持用量和时间信息在其后', () => {
    const runtime = createShareRuntime(document)
    const turnTail = document.createElement('div')
    const row = document.createElement('div')
    row.style.display = 'flex'
    row.innerHTML = `
      <button data-copy></button>
      <div data-slot="conversation.chat.assistant-actions" style="display: contents">
        <button data-dsh-share-button></button>
      </div>
      <button data-branch></button>
      <span data-usage><button></button></span>
      <span data-duration><button></button></span>
      <span data-clock></span>`
    turnTail.append(row)
    document.body.append(turnTail)

    expect(getComputedStyle(row.querySelector('[data-branch]') as HTMLElement).order).toBe('')
    expect(getComputedStyle(row.querySelector('[data-dsh-share-button]') as HTMLElement).order).toBe('1')
    expect(getComputedStyle(row.querySelector('[data-usage]') as HTMLElement).order).toBe('2')
    expect(getComputedStyle(row.querySelector('[data-duration]') as HTMLElement).order).toBe('2')
    expect(getComputedStyle(row.querySelector('[data-clock]') as HTMLElement).order).toBe('2')

    runtime.dispose()
  })

  it('进入官网式选择模式后默认全选，每轮提问和回答各有独立选择框', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    fixture.scroll.scrollTop = 128
    const runtime = createShareRuntime(document)

    clickHeaderShare(runtime, fixture.source)

    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: true,
      count: 4,
      total: 4,
    })
    const checkboxes = fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-turn-select]')
    expect(checkboxes).toHaveLength(4)
    expect([...checkboxes].map(button => `${button.dataset.turnId}:${button.dataset.dshShareTurnSelectKind}`))
      .toEqual(['1:question', '1:answer', '2:question', '2:answer'])
    expect([...checkboxes].every(button => button.getAttribute('aria-checked') === 'true')).toBe(true)
    expect([...checkboxes].every(button => button.querySelector('[data-dsh-share-icon="check"]'))).toBe(true)
    expect(checkboxes[0]?.querySelector('[data-dsh-share-icon="check"]')?.getAttribute('stroke')).toBe('#fff')
    expect(fixture.scroll.querySelectorAll('[data-dsh-share-select-content][data-dsh-share-selected]'))
      .toHaveLength(4)
    expect(fixture.column.querySelector(
      '[data-dsh-share-select-content="question"] > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="question"]',
    )).not.toBeNull()
    expect(fixture.column.querySelectorAll(
      '[data-dsh-share-select-content="answer"] > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
    )).toHaveLength(2)
    expect(fixture.column.querySelectorAll('[data-dsh-share-select-content="question"]')).toHaveLength(2)
    expect(fixture.column.querySelectorAll('[data-dsh-share-select-content="answer"]')).toHaveLength(2)
    const firstQuestion = fixture.column.querySelector<HTMLElement>(
      '[data-dsh-share-select-content="question"][data-dsh-share-select-turn-id="1"]',
    )
    const firstAnswer = fixture.column.querySelector<HTMLElement>(
      '[data-dsh-share-select-content="answer"][data-dsh-share-select-turn-id="1"]',
    )
    expect(getComputedStyle(firstQuestion as HTMLElement).cursor).toBe('pointer')
    expect(getComputedStyle(firstQuestion?.querySelector('p') as HTMLElement).pointerEvents).toBe('none')
    expect(getComputedStyle(firstAnswer?.querySelector('article') as HTMLElement).pointerEvents).toBe('none')
    expect(getComputedStyle(checkboxes[0] as HTMLElement).position).toBe('absolute')
    expect(getComputedStyle(fixture.column.querySelector('[data-dsh-share-select-anchor]') as HTMLElement).position)
      .toBe('relative')
    expect(fixture.scroll.dataset.dshShareSelection).toBe('')
    expect(fixture.scroll.scrollTop).toBe(128)
    expect(getComputedStyle(fixture.root.querySelector('[data-composer-seat]') as HTMLElement).visibility).toBe('hidden')
    expect(getComputedStyle(fixture.root.querySelector('[data-chat-flow-kind="turn-tail"]') as HTMLElement).visibility).toBe('hidden')

    const footer = fixture.scroll.querySelector('[data-dsh-share-selection-footer]') as HTMLElement
    expect(footer).not.toBeNull()
    expect(footer.textContent).toContain('全选')
    expect(footer.textContent).toContain('已选择 4 项')
    expect(getComputedStyle(footer).height).toBe('66px')
    const cancel = footer.querySelector<HTMLButtonElement>('[data-dsh-share-selection-cancel]')
    const formats = [...footer.querySelectorAll<HTMLButtonElement>('[data-dsh-share-export-format]')]
    expect(formats.map(button => button.textContent)).toEqual(['Markdown', 'HTML', '图片'])
    // 图片是一等格式按钮，不再有独立的「生成图片」入口、格式菜单和单独下载按钮。
    expect(footer.querySelector('[data-dsh-share-selection-create]')).toBeNull()
    expect(footer.querySelector('[data-dsh-share-selection-download]')).toBeNull()
    expect(footer.querySelector('[data-dsh-share-format-trigger]')).toBeNull()
    const hideProcess = footer.querySelector<HTMLElement>('[data-dsh-share-selection-hide-process]')
    const exportGroup = footer.querySelector<HTMLElement>('[data-dsh-share-export-group]')
    expect(hideProcess?.nextElementSibling).toBe(exportGroup)
    expect(exportGroup?.lastElementChild).toBe(formats[2])
    expect(exportGroup?.nextElementSibling).toBe(cancel)
    expect(cancel?.querySelector('[data-dsh-share-icon="close"]')).not.toBeNull()
    expect(getComputedStyle(exportGroup as HTMLElement).marginLeft).toBe('auto')
    expect(ShareAction(actionProps(runtime)).type).toBe(Tooltip)
    expect(ShareConversationAction(headerProps(runtime)).type).toBe(Fragment)

    runtime.dispose()
  })

  it('选中态底色跟随各自勾选，最右侧 X 按钮退出选择', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    const selected = (): string[] => [...fixture.scroll.querySelectorAll<HTMLElement>(
      '[data-dsh-share-select-content][data-dsh-share-selected]',
    )].map(content => `${content.dataset.dshShareSelectTurnId}:${content.dataset.dshShareSelectContent}`)
    expect(selected()).toEqual(['1:question', '1:answer', '2:question', '2:answer'])

    ;(fixture.scroll.querySelector(
      '[data-dsh-share-turn-select][data-turn-id="1"][data-dsh-share-turn-select-kind="question"]',
    ) as HTMLButtonElement).click()
    expect(selected()).toEqual(['1:answer', '2:question', '2:answer'])
    expect(fixture.scroll.querySelector(
      '[data-dsh-share-turn-select][data-turn-id="1"][data-dsh-share-turn-select-kind="question"]',
    )
      ?.getAttribute('aria-checked')).toBe('false')
    expect(fixture.scroll.querySelector(
      '[data-dsh-share-turn-select][data-turn-id="1"][data-dsh-share-turn-select-kind="answer"]',
    )
      ?.getAttribute('aria-checked')).toBe('true')

    const footer = fixture.scroll.querySelector('[data-dsh-share-selection-footer]') as HTMLElement
    const inner = footer.querySelector('[data-dsh-share-selection-footer-inner]') as HTMLElement
    const cancel = inner.querySelector<HTMLButtonElement>('[data-dsh-share-selection-cancel]')!
    expect(cancel.querySelector('[data-dsh-share-icon="close"]')).not.toBeNull()
    expect(cancel.textContent).toBe('')
    expect(cancel.ariaLabel).toBe('取消')
    // 末尾只剩绝对定位的状态提示，取消是最后一个可见操作控件。
    expect(cancel.nextElementSibling?.getAttribute('data-dsh-share-export-status')).toBe('')
    cancel.click()
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-footer]')).toBeNull()
    expect(fixture.scroll.querySelector('[data-dsh-share-select-content][data-dsh-share-selected]')).toBeNull()
    expect(fixture.scroll.querySelector('[data-dsh-share-selected]')).toBeNull()

    runtime.dispose()
  })

  it('点击提问或回答正文只切换该侧选择，并阻止原内容交互穿透', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1, true)
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    const firstPair = fixture.scroll.querySelectorAll<HTMLButtonElement>(
      '[data-dsh-share-turn-select][data-turn-id="1"]',
    )
    const question = fixture.scroll.querySelector<HTMLElement>(
      '[data-dsh-share-select-content="question"][data-dsh-share-select-turn-id="1"]',
    )
    const answerParts = fixture.scroll.querySelectorAll<HTMLElement>(
      '[data-dsh-share-select-content="answer"][data-dsh-share-select-turn-id="1"]',
    )
    const toolControl = answerParts[1]?.querySelector<HTMLElement>('[data-disclosure-row]')

    expect(answerParts).toHaveLength(3)
    expect(getComputedStyle(toolControl as HTMLElement).pointerEvents).toBe('none')

    const answerClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    answerParts[1]?.dispatchEvent(answerClick)
    expect(answerClick.defaultPrevented).toBe(true)
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({ count: 3 })
    expect(firstPair[0]?.getAttribute('aria-checked')).toBe('true')
    expect(firstPair[1]?.getAttribute('aria-checked')).toBe('false')

    const questionClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    question?.dispatchEvent(questionClick)
    expect(questionClick.defaultPrevented).toBe(true)
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({ count: 2 })
    expect([...firstPair].every(button => button.getAttribute('aria-checked') === 'false')).toBe(true)

    ;(fixture.scroll.querySelector('[data-dsh-share-selection-cancel]') as HTMLButtonElement).click()
    expect(fixture.scroll.querySelector('[data-dsh-share-select-content]')).toBeNull()

    runtime.dispose()
  })

  it.each([false, true])('过程分组展开=%s 时回答选择区域覆盖整轮，提问与回答各自选择', (expanded) => {
    const fixture = createConversation()
    addTurn(fixture, 'grouped', 1, true)
    const parts = [...fixture.column.querySelectorAll<HTMLElement>(
      '[data-chat-flow-kind="assistant-step"], [data-chat-flow-kind="tool-call"]',
    )]
    const group = document.createElement('div')
    group.dataset.stepProcess = ''
    group.innerHTML = `<button data-process-toggle>过程</button><div data-step-process-body${expanded ? '' : ' hidden'}><div data-step-process-content></div></div>`
    parts[0]!.before(group)
    group.querySelector('[data-step-process-content]')!.append(...parts.slice(0, 2))
    const response = parts[2]!
    const runtime = createShareRuntime(document)
    try {
      clickHeaderShare(runtime, fixture.source)
      const pair = fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-turn-select]')
      expect(pair).toHaveLength(2)
      const answerAnchor = expanded ? parts[0] : response
      expect(answerAnchor?.querySelector(
        ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
      )).not.toBeNull()
      for (const part of parts) {
        if (part === answerAnchor) continue
        expect(part.querySelector(
          ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
        )).toBeNull()
      }
      expect(fixture.scroll.querySelectorAll('[data-dsh-share-select-content="answer"]')).toHaveLength(3)
      // 分组开关保持原有交互，不把分组标题当作导出内容或可选正文。
      const headerClick = new MouseEvent('click', { bubbles: true, cancelable: true })
      group.querySelector('[data-process-toggle]')!.dispatchEvent(headerClick)
      expect(headerClick.defaultPrevented).toBe(false)
      expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(2)
      response.querySelector('p')!.click()
      expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(1)
      expect(pair[0]?.getAttribute('aria-checked')).toBe('true')
      expect(pair[1]?.getAttribute('aria-checked')).toBe('false')
      fixture.column.querySelector<HTMLElement>('[data-chat-flow-kind="user"] p')!.click()
      expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(0)
      expect([...pair].every(button => button.getAttribute('aria-checked') === 'false')).toBe(true)
      if (expanded) {
        parts[1]!.click()
        expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(1)
        pair[1]!.click()
        expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(0)
      }
      runtime.cancelSelection('session-1')
      expect(fixture.scroll.querySelector('[data-dsh-share-select-content]')).toBeNull()
      expect(fixture.scroll.querySelector('[data-dsh-share-turn-select]')).toBeNull()
      expect(fixture.scroll.querySelector('[data-dsh-share-select-range-root]')).toBeNull()
      expect(group.querySelectorAll('[data-chat-flow-kind]')).toHaveLength(2)
    } finally {
      runtime.dispose()
    }
  })

  it('过程分组折叠或展开时，回答勾选框跟着第一个可见片段移动', async () => {
    const fixture = createConversation()
    addTurn(fixture, 'grouped', 1, true)
    const parts = [...fixture.column.querySelectorAll<HTMLElement>(
      '[data-chat-flow-kind="assistant-step"], [data-chat-flow-kind="tool-call"]',
    )]
    const group = document.createElement('div')
    group.dataset.stepProcess = ''
    group.innerHTML = '<button data-process-toggle>过程</button><div data-step-process-body hidden><div data-step-process-content></div></div>'
    parts[0]!.before(group)
    group.querySelector('[data-step-process-content]')!.append(...parts.slice(0, 2))
    const response = parts[2]!
    const body = group.querySelector('[data-step-process-body]') as HTMLElement
    const runtime = createShareRuntime(document)
    try {
      clickHeaderShare(runtime, fixture.source)
      const answerButton = (): HTMLButtonElement | null => fixture.scroll.querySelector<HTMLButtonElement>(
        '[data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
      )
      expect(answerButton()?.parentElement).toBe(response)

      body.removeAttribute('hidden')
      await vi.waitFor(() => expect(answerButton()?.parentElement).toBe(parts[0]))
      expect(response.querySelector(
        ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
      )).toBeNull()
      expect(response.dataset.dshShareSelectRangeRoot).toBeUndefined()
      expect(parts[0]?.dataset.dshShareSelectRangeRoot).toBe('')

      body.setAttribute('hidden', '')
      await vi.waitFor(() => expect(answerButton()?.parentElement).toBe(response))
      expect(parts[0]?.querySelector(
        ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
      )).toBeNull()
      expect(answerButton()?.getAttribute('aria-checked')).toBe('true')
    } finally {
      runtime.dispose()
    }
  })

  it('切换已有问答组时复用快照，不重新深拷贝全部消息 DOM', async () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const cloneNode = vi.spyOn(window.Node.prototype, 'cloneNode')
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    await Promise.resolve()

    const clonesAfterEntry = cloneNode.mock.calls.length
    expect(clonesAfterEntry).toBeGreaterThan(0)

    const first = fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-turn-id="1"]')
    first[0]?.click()
    await new Promise(resolve => window.setTimeout(resolve, 0))
    first[1]?.click()
    await new Promise(resolve => window.setTimeout(resolve, 0))
    first[0]?.click()
    await new Promise(resolve => window.setTimeout(resolve, 0))
    first[1]?.click()
    await new Promise(resolve => window.setTimeout(resolve, 0))

    expect(cloneNode).toHaveBeenCalledTimes(clonesAfterEntry)
    runtime.dispose()
  })

  it('支持单项取消、全选与清空，并在零选择时禁用生成按钮', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    const firstPair = fixture.scroll.querySelectorAll<HTMLButtonElement>(
      '[data-dsh-share-turn-select][data-turn-id="1"]',
    )
    const first = firstPair[1]
    const selectAll = fixture.scroll.querySelector<HTMLButtonElement>('[data-dsh-share-select-all]')
    const formats = fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-export-format]')
    first?.click()
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      allSelected: false,
      count: 3,
    })
    expect(first?.getAttribute('aria-checked')).toBe('false')
    expect(firstPair[0]?.getAttribute('aria-checked')).toBe('true')
    expect(selectAll?.getAttribute('aria-checked')).toBe('false')

    selectAll?.click()
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      allSelected: true,
      count: 4,
    })
    selectAll?.click()
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      allSelected: false,
      count: 0,
    })
    expect([...formats].every(button => button.disabled)).toBe(true)

    runtime.dispose()
  })

  it('下载前可在选择栏直接切换不展示过程，并把设置交给原文排版', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()

    const fixture = createConversation()
    addTurn(fixture, 'process', 1, true)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    const toggle = fixture.scroll.querySelector<HTMLInputElement>(
      '[data-dsh-share-selection-hide-process-input]',
    )!
    const download = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="markdown"]',
    )!
    // 默认勾选：导出默认不展示过程。
    expect(toggle.checked).toBe(true)
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-hide-process]')?.textContent)
      .toContain('不展示过程')

    download.click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.md']))
    expect(transcript.fetchTranscript).toHaveBeenCalledWith('session-1', [1], expect.any(AbortSignal))
    expect(transcript.createShareMarkdownFromTranscript).toHaveBeenLastCalledWith(
      expect.any(Array),
      'zh',
      { hideProcess: true },
    )
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    clickHeaderShare(runtime, fixture.source)
    const nextToggle = fixture.scroll.querySelector<HTMLInputElement>(
      '[data-dsh-share-selection-hide-process-input]',
    )!
    nextToggle.click()
    expect(nextToggle.checked).toBe(false)
    expect(window.localStorage.getItem('dsh-share.hide-process')).toBe('false')

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="markdown"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toHaveLength(2))
    expect(transcript.createShareMarkdownFromTranscript).toHaveBeenLastCalledWith(
      expect.any(Array),
      'zh',
      { hideProcess: false },
    )
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()

    runtime.dispose()
    window.localStorage.clear()
  })

  it('三种格式各自直接导出对应文件，不连续选择只导出勾选的轮次', async () => {
    const downloads = recordDownloads()

    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    addTurn(fixture, 'third', 3)
    const runtime = createShareRuntime(document)
    const enterWithSelectedTurns = (): {
      markdownButton: HTMLButtonElement
      htmlButton: HTMLButtonElement
      imageButton: HTMLButtonElement
    } => {
      clickHeaderShare(runtime, fixture.source)
      ;(fixture.scroll.querySelector('[data-dsh-share-select-all]') as HTMLButtonElement).click()
      for (const turn of [1, 3]) {
        for (const button of fixture.scroll.querySelectorAll<HTMLButtonElement>(
          `[data-dsh-share-turn-select][data-turn-id="${turn}"]`,
        )) button.click()
      }
      return {
        markdownButton: fixture.scroll.querySelector(
          '[data-dsh-share-export-format="markdown"]',
        ) as HTMLButtonElement,
        htmlButton: fixture.scroll.querySelector(
          '[data-dsh-share-export-format="html"]',
        ) as HTMLButtonElement,
        imageButton: fixture.scroll.querySelector(
          '[data-dsh-share-export-format="image"]',
        ) as HTMLButtonElement,
      }
    }

    const first = enterWithSelectedTurns()
    const { markdownButton } = first
    expect(markdownButton.disabled).toBe(false)

    markdownButton.click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.md']))
    // 只导出勾选的两轮，按会话顺序交给原文链路。
    expect(transcript.fetchTranscript).toHaveBeenCalledWith('session-1', [1, 3], expect.any(AbortSignal))
    expect(downloads.blobs.some(blob => blob.type.startsWith('text/markdown'))).toBe(true)
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    expect(document.querySelector('[role="menu"]')).toBeNull()
    const second = enterWithSelectedTurns()
    second.htmlButton.click()
    // 归档页生成期间三个格式按钮一起禁用。
    expect([second.markdownButton, second.htmlButton, second.imageButton].every(button => button.disabled)).toBe(true)
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    expect(downloads.blobs.some(blob => blob.type.startsWith('text/html'))).toBe(true)
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    const screenshot = mockScreenshotRoute(() => pngResponse())
    const third = enterWithSelectedTurns()
    third.imageButton.click()
    // 截图期间三个格式按钮同样一起禁用。
    expect([third.markdownButton, third.htmlButton, third.imageButton].every(button => button.disabled)).toBe(true)
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.png'))
    expect(downloads.blobs.some(blob => blob.type === 'image/png')).toBe(true)
    expect(screenshot.calls()).toBe(1)
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    runtime.dispose()
  })

  it('只选提问或只选回答时，归档页只包含被选中的一侧', async () => {
    const downloads = recordDownloads()
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    // 取消第一轮回答与第二轮提问，只留第一轮提问和第二轮回答。
    for (const button of fixture.scroll.querySelectorAll<HTMLButtonElement>(
      '[data-dsh-share-turn-select][data-turn-id="1"][data-dsh-share-turn-select-kind="answer"],'
      + '[data-dsh-share-turn-select][data-turn-id="2"][data-dsh-share-turn-select-kind="question"]',
    )) button.click()
    expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(2)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    const html = await lastArchiveHtml(downloads.blobs)
    expect(html).toContain('问题 first')
    expect(html).not.toContain('回答 first')
    expect(html).toContain('回答 second')
    expect(html).not.toContain('问题 second')

    runtime.dispose()
  })

  it('只选回答时 Markdown 原文只保留回答片段并重算省略提示', async () => {
    const downloads = recordDownloads()
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'third', 3)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    for (const button of fixture.scroll.querySelectorAll<HTMLButtonElement>(
      '[data-dsh-share-turn-select][data-dsh-share-turn-select-kind="question"]',
    )) button.click()
    expect(runtime.selectionFor('session-1').getSnapshot().count).toBe(2)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="markdown"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.md']))
    expect(transcript.fetchTranscript).toHaveBeenCalledWith('session-1', [1, 3], expect.any(AbortSignal))
    expect(transcript.createShareMarkdownFromTranscript).toHaveBeenLastCalledWith(
      [
        { omittedBefore: 0, role: 'assistant', text: '回答 1', turn: 1 },
        { omittedBefore: 1, role: 'assistant', text: '回答 3', turn: 3 },
      ],
      'zh',
      { hideProcess: true },
    )
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    runtime.dispose()
  })

  it('图片导出把归档页交给宿主截图路由，渲染中显示进度并下载 PNG 字节', async () => {
    const downloads = recordDownloads()
    let release: (() => void) | undefined
    const screenshot = mockScreenshotRoute(() => new Promise<Response>((resolve) => {
      release = () => resolve(pngResponse())
    }))

    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const status = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-export-status]')!
    const imageButton = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="image"]',
    )!

    imageButton.click()
    await vi.waitFor(() => expect(screenshot.calls()).toBe(1))
    expect(status.textContent).toBe('正在渲染图片…')
    release!()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.png']))

    // 交给宿主的是归档页本身，浏览器不再抓屏也不再截帧。
    expect(screenshot.sent[0]!.startsWith('<!doctype html>')).toBe(true)
    expect(screenshot.sent[0]).toContain('回答 one')
    expect(downloads.blobs.at(-1)?.type).toBe('image/png')
    expect(status.isConnected).toBe(false)
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    runtime.dispose()
  })

  it('宿主渲染失败时重试一次，并把 HTTP 状态与阶段写进状态行', async () => {
    const downloads = recordDownloads()
    const screenshot = mockScreenshotRoute(() =>
      failureResponse(500, 'dsh-share screenshot: capture failed (stage: capture)'))
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const status = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-export-status]')!
    const imageButton = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="image"]',
    )!

    imageButton.click()
    await vi.waitFor(
      () => expect(status.textContent).toBe(
        '图片导出失败：HTTP 500 dsh-share screenshot: capture failed (stage: capture)（阶段 http，尝试 2 次）',
      ),
      { timeout: 5000 },
    )
    // 5xx 视为瞬时故障：重试一次后放弃，且不产出空白图。
    expect(screenshot.calls()).toBe(2)
    expect(downloads.files).toEqual([])
    expect(imageButton.disabled).toBe(false)

    runtime.dispose()
  })

  it('请求被拒绝时立即失败，不重复启动宿主渲染', async () => {
    const downloads = recordDownloads()
    const screenshot = mockScreenshotRoute(() =>
      failureResponse(400, 'dsh-share screenshot: missing html (stage: parse-request)'))
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const status = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-export-status]')!
    const imageButton = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="image"]',
    )!

    imageButton.click()
    await vi.waitFor(() => expect(status.textContent).toBe(
      '图片导出失败：HTTP 400 dsh-share screenshot: missing html (stage: parse-request)（阶段 http，尝试 1 次）',
    ))
    expect(screenshot.calls()).toBe(1)
    expect(downloads.files).toEqual([])

    runtime.dispose()
  })

  it('首次请求网络失败后重试成功，仍下载 PNG', async () => {
    const downloads = recordDownloads()
    let attempts = 0
    const screenshot = mockScreenshotRoute(() => {
      attempts += 1
      if (attempts === 1) throw new TypeError('Failed to fetch')
      return pngResponse()
    })
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="image"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.png']), { timeout: 5000 })
    expect(screenshot.calls()).toBe(2)

    runtime.dispose()
  })

  it('响应不是 PNG 时显式失败，不重跑宿主渲染也不产出文件', async () => {
    const downloads = recordDownloads()
    const screenshot = mockScreenshotRoute(() =>
      new Response('<html>proxy</html>', { headers: { 'content-type': 'text/html' }, status: 200 }))
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const status = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-export-status]')!

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="image"]') as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(status.textContent).toContain('图片导出失败：响应不是 PNG')
      expect(status.textContent).toContain('content-type: text/html')
      expect(status.textContent).toContain('阶段 payload')
    })
    expect(screenshot.calls()).toBe(1)
    expect(downloads.files).toEqual([])

    runtime.dispose()
  })

  it('退出选择会中止截图请求，不补失败提示也不产出文件', async () => {
    const downloads = recordDownloads()
    let aborted = false
    const screenshot = mockScreenshotRoute((_html, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    }))
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const footer = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-selection-footer]')!

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="image"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(screenshot.calls()).toBe(1))
    ;(footer.querySelector('[data-dsh-share-selection-cancel]') as HTMLButtonElement).click()
    expect(aborted).toBe(true)
    expect(footer.isConnected).toBe(false)
    await Promise.resolve()
    expect(downloads.files).toEqual([])

    runtime.dispose()
  })

  it('图片导出遇到缺失资源仍完成并关闭选择栏', async () => {
    const downloads = recordDownloads()
    const screenshot = mockScreenshotRoute(() => pngResponse())
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    // 归档链路不认这个协议，图片计入缺失，缺失标记必须保留在归档页中。
    const answer = fixture.column.querySelector('[data-chat-flow-kind="assistant-step"] article')!
    const image = document.createElement('img')
    image.setAttribute('src', 'file:///opt/missing.png')
    answer.append(image)
    const runtime = createShareRuntime(document, { history: () => undefined })
    clickHeaderShare(runtime, fixture.source)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="image"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.png']))
    expect(screenshot.sent[0]).toContain('data-dsh-archive-notice')
    expect(screenshot.sent[0]).toContain('有 1 项资源未能内嵌')
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    runtime.dispose()
  })

  it('原文读取失败时显示带异常类型的失败原因，并恢复格式按钮', async () => {
    const downloads = recordDownloads()
    transcript.fetchTranscript.mockRejectedValue(new Error('请求失败：ECONNREFUSED，已重试 3 次'))

    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const status = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-export-status]')!
    const button = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="markdown"]',
    )!

    button.click()
    await vi.waitFor(() => expect(status.textContent)
      .toBe('Markdown 导出失败：Error: 请求失败：ECONNREFUSED，已重试 3 次'))
    expect(transcript.createShareMarkdownFromTranscript).not.toHaveBeenCalled()
    expect(downloads.files).toEqual([])
    expect(button.disabled).toBe(false)

    runtime.dispose()
  })

  it('退出选择会中止正在进行的导出，不再补失败提示也不产出文件', async () => {
    const downloads = recordDownloads()
    let aborted = false
    transcript.fetchTranscript.mockImplementation((_sessionId, _turns, signal?: AbortSignal) =>
      new Promise((_resolve, rejectPromise) => {
        signal?.addEventListener('abort', () => {
          aborted = true
          rejectPromise(new DOMException('aborted', 'AbortError'))
        }, { once: true })
      }))

    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const footer = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-selection-footer]')!
    const button = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="markdown"]',
    )!

    button.click()
    await vi.waitFor(() => expect(transcript.fetchTranscript).toHaveBeenCalledOnce())
    expect(footer.hasAttribute('data-dsh-share-export-busy')).toBe(true)
    expect(button.disabled).toBe(true)

    ;(footer.querySelector('[data-dsh-share-selection-cancel]') as HTMLButtonElement).click()
    expect(aborted).toBe(true)
    expect(footer.isConnected).toBe(false)
    await Promise.resolve()
    expect(downloads.files).toEqual([])

    runtime.dispose()
  })

  it('滚动分页卸载轮次后清理残留选择框，不累积多余的框', async () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    const boxes = () => fixture.scroll.querySelectorAll('[data-dsh-share-turn-select]')
    expect(boxes()).toHaveLength(4)

    // 宿主分页卸载第二轮的内容节点；回答侧选框挂在共享容器上，不会随之消失。
    const tail = fixture.column.querySelector('[data-turn-tail="2"]')!
      .closest('[data-chat-flow-kind="turn-tail"]')!
    const removed: Element[] = []
    let node: Element | null = tail
    while (node) {
      removed.unshift(node)
      if ((node as HTMLElement).dataset.chatFlowKind === 'user') break
      node = node.previousElementSibling
    }
    for (const element of removed) element.remove()

    await vi.waitFor(() => expect(runtime.selectionFor('session-1').getSnapshot().total).toBe(2))
    expect(boxes()).toHaveLength(2)
    expect(fixture.scroll.querySelectorAll(
      '[data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
    )).toHaveLength(1)

    // 内容滚回来重新挂载时仍只保留每侧一份选框。
    addTurn(fixture, 'second-again', 2)
    await vi.waitFor(() => expect(runtime.selectionFor('session-1').getSnapshot().total).toBe(4))
    expect(boxes()).toHaveLength(4)
    expect(fixture.scroll.querySelectorAll(
      '[data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
    )).toHaveLength(2)

    runtime.dispose()
  })

  it('单轮分享后向上加载历史，选择框始终一对一挂在内容节点内', async () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const last = addTurn(fixture, 'third', 3)
    const runtime = createShareRuntime(document)
    triggerShareAction(last, runtime, 'message-3')
    const buttons = () => [...fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-turn-select]')]
    expect(buttons()).toHaveLength(6)
    expect(buttons().filter(button => button.getAttribute('aria-checked') === 'true')).toHaveLength(2)

    // 宿主 React 重排时把按钮移出内容节点，对账应清掉这个孤立按钮。
    const stray = buttons()[0]!
    fixture.column.append(stray)
    await vi.waitFor(() => expect(stray.isConnected).toBe(false))

    // 向上滚动加载更早一轮，在内容顶部插入新轮次。
    const earlier = document.createElement('div')
    earlier.innerHTML = `
      <div data-chat-flow-kind="user"><div data-time-hover-root><p>问题 0</p><div><button>复制</button></div></div></div>
      <div data-chat-flow-kind="assistant-step"><article><p>回答 0</p></article></div>
      <div data-chat-flow-kind="turn-tail"><div data-turn-tail="0"><div><button>复制</button><button>分支</button><span>1 秒</span></div></div></div>`
    fixture.column.prepend(...earlier.children)
    await vi.waitFor(() => expect(runtime.selectionFor('session-1').getSnapshot().total).toBe(8))
    expect(buttons()).toHaveLength(8)
    expect(buttons().every(button => button.parentElement?.hasAttribute('data-dsh-share-select-content')))
      .toBe(true)
    expect(buttons().filter(button => button.getAttribute('aria-checked') === 'true')).toHaveLength(2)

    runtime.dispose()
  })

  it('新消息渲染后补上选择框，并遵守用户当前的全选意图', async () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    addTurn(fixture, 'second', 2)
    await vi.waitFor(() => {
      expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({ count: 4, total: 4 })
    })

    ;(fixture.scroll.querySelector('[data-turn-id="1"]') as HTMLButtonElement).click()
    addTurn(fixture, 'third', 3)
    await vi.waitFor(() => {
      expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({ count: 3, total: 6 })
    })
    expect(fixture.scroll.querySelector('[data-turn-id="3"]')?.getAttribute('aria-checked')).toBe('false')

    runtime.dispose()
  })

  it('取消选择模式会完整清理选择界面并保持当前位置', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)
    fixture.scroll.scrollTop = 246

    ;(fixture.scroll.querySelector('[data-dsh-share-selection-cancel]') as HTMLButtonElement).click()

    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({ active: false, count: 0, total: 0 })
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-footer]')).toBeNull()
    expect(fixture.scroll.querySelector('[data-dsh-share-turn-select]')).toBeNull()
    expect(fixture.scroll.hasAttribute('data-dsh-share-selection')).toBe(false)
    expect(fixture.scroll.scrollTop).toBe(246)
    expect(getComputedStyle(fixture.root.querySelector('[data-composer-seat]') as HTMLElement).visibility).not.toBe('hidden')

    runtime.dispose()
  })

  it('点击单轮按钮后进入多选模式，仅预选当前问答组', async () => {
    const createObjectURL = vi.fn(() => 'blob:dsh-share-preview')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })

    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    const tail = addTurn(fixture, 'click', 2)
    addTurn(fixture, 'third', 3)
    const runtime = createShareRuntime(document)
    triggerShareAction(tail, runtime, 'message-2')

    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: false,
      count: 2,
      total: 6,
    })
    expect(runtime.selectionFor('session-1').getSnapshot().selectedIds).toEqual(new Set(['2:question', '2:answer']))
    const checkboxes = fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-turn-select]')
    expect(checkboxes).toHaveLength(6)
    expect([...checkboxes].filter(button => button.getAttribute('aria-checked') === 'true')
      .map(button => button.dataset.dshShareTurnSelectKind)).toEqual(['question', 'answer'])
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-count]')?.textContent)
      .toBe('已选择 2 项')
    expect(document.querySelector('[data-dsh-share-dialog]')).toBeNull()

    runtime.dispose()
  })

  it('通知唤起的轮次没有 user 座位时仍只预选这一轮', async () => {
    const downloads = recordDownloads()
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addRows(fixture, `
      <div data-chat-flow-kind="turn-trigger" data-chat-turn="2">
        <button data-turn-trigger>已由通知唤起</button>
        <span>子代理完成</span>
      </div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="2"><article><p>回答 woken</p></article></div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2"><div data-turn-tail="2"><div><button>复制</button></div></div></div>`)
    addTurn(fixture, 'third', 3)
    const tail = fixture.column.querySelector<HTMLElement>('[data-turn-tail="2"]') as HTMLElement
    const button = document.createElement('button')
    button.dataset.dshShareButton = ''
    tail.append(button)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runtime = createShareRuntime(document)
    clickShareAction(button, runtime)

    expect(warn).not.toHaveBeenCalled()
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: false,
      count: 2,
      total: 6,
    })
    expect(runtime.selectionFor('session-1').getSnapshot().selectedIds).toEqual(new Set(['2:question', '2:answer']))
    // 这一轮的提问座位是唤起记录本身：勾选框照样只落在这一轮，不会把整段会话补选进来。
    const selected = [...fixture.scroll.querySelectorAll<HTMLElement>(
      '[data-dsh-share-select-content][data-dsh-share-selected]',
    )].map(content => `${content.dataset.dshShareSelectTurnId}:${content.dataset.dshShareSelectContent}`)
    expect(selected).toEqual(['2:question', '2:answer'])
    expect(fixture.column.querySelector(
      '[data-dsh-share-select-content="question"][data-dsh-share-select-turn-id="2"]',
    )?.getAttribute('data-chat-flow-kind')).toBe('turn-trigger')
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-count]')?.textContent)
      .toBe('已选择 2 项')

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="markdown"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.md']))
    expect(transcript.fetchTranscript).toHaveBeenCalledWith('session-1', [2], expect.any(AbortSignal))
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    // 归档页同样只按这一轮采集：唤起记录作为提问座位进入产物，而不是留一个空提问。
    clickShareAction(button, runtime)
    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    const archive = await lastArchiveHtml(downloads.blobs)
    expect(archive).toContain('子代理完成')
    expect(archive).toContain('回答 woken')
    expect(archive).not.toContain('问题 first')

    warn.mockRestore()
    runtime.dispose()
  })

  it('按钮被装到 turn-tail 之外时按所在轮次座位预选这一轮', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addRows(fixture, `
      <div data-chat-flow-kind="user" data-chat-turn="2"><div><p>问题 second</p></div></div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="2"><article><p>回答 second</p></article></div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2"><div data-turn-tail="2"><div><button>复制</button></div></div></div>
      <div data-chat-turn="2" data-actions-row><button data-dsh-share-button></button></div>`)
    const button = fixture.scroll.querySelector('[data-actions-row] [data-dsh-share-button]') as HTMLButtonElement
    const runtime = createShareRuntime(document)
    clickShareAction(button, runtime)

    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: false,
      count: 2,
      total: 4,
    })
    expect(runtime.selectionFor('session-1').getSnapshot().selectedIds).toEqual(new Set(['2:question', '2:answer']))
    const selected = [...fixture.scroll.querySelectorAll<HTMLElement>(
      '[data-dsh-share-select-content][data-dsh-share-selected]',
    )].map(content => `${content.dataset.dshShareSelectTurnId}:${content.dataset.dshShareSelectContent}`)
    expect(selected).toEqual(['2:question', '2:answer'])
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-count]')?.textContent)
      .toBe('已选择 2 项')

    runtime.dispose()
  })

  it('定位不到轮次时如实提示，不当成整段选择', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // 宿主把按钮装到了任何轮次座位之外。
    const button = document.createElement('button')
    button.dataset.dshShareButton = ''
    fixture.scroll.append(button)
    clickShareAction(button, runtime)

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('定位不到所属轮次'),
      expect.objectContaining({ hasTurnRow: false, hasTurnTail: false, sessionId: 'session-1' }),
    )
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: false,
      count: 0,
      total: 4,
    })
    expect(runtime.selectionFor('session-1').getSnapshot().selectedIds.size).toBe(0)
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-count]')?.textContent)
      .toBe('已选择 0 项')
    expect(fixture.scroll.querySelector('[data-dsh-share-export-status]')?.textContent)
      .toBe('未定位到这一轮对话：请改用会话入口分享整段')
    const formats = [...fixture.scroll.querySelectorAll<HTMLButtonElement>('[data-dsh-share-export-format]')]
    expect(formats.length).toBe(3)
    expect(formats.every(format => format.disabled)).toBe(true)
    expect([...fixture.scroll.querySelectorAll('[data-dsh-share-select-content][data-dsh-share-selected]')])
      .toHaveLength(0)

    warn.mockRestore()
    runtime.dispose()
  })

  it('这一轮没有可选内容时把缺失写进状态行', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addRows(fixture, `
      <div data-chat-flow-kind="turn-error" data-chat-turn="2"><div>已中断</div></div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2">
        <div data-turn-tail="2"><div><button>复制</button><button data-dsh-share-button></button></div></div>
      </div>`)
    const runtime = createShareRuntime(document)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    clickShareAction(fixture.column.querySelector<HTMLButtonElement>('[data-dsh-share-button]') as HTMLButtonElement, runtime)

    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: false,
      count: 0,
      total: 2,
    })
    expect(fixture.scroll.querySelector('[data-dsh-share-export-status]')?.textContent)
      .toBe('未定位到这一轮对话：请改用会话入口分享整段')
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('定位不到这一轮'),
      expect.objectContaining({ initialTurn: 2, sessionId: 'session-1' }),
    )

    warn.mockRestore()
    runtime.dispose()
  })

  it('只有提问的轮次也单独可选，单轮入口只预选这一侧', () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    addRows(fixture, `
      <div data-chat-flow-kind="user" data-chat-turn="2"><div><p>问题 streaming</p></div></div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2">
        <div data-turn-tail="2"><div><button>复制</button><button data-dsh-share-button></button></div></div>
      </div>`)
    const runtime = createShareRuntime(document)
    clickShareAction(
      fixture.column.querySelector<HTMLButtonElement>('[data-dsh-share-button]') as HTMLButtonElement,
      runtime,
    )

    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({
      active: true,
      allSelected: false,
      count: 1,
      total: 3,
    })
    expect(runtime.selectionFor('session-1').getSnapshot().selectedIds).toEqual(new Set(['2:question']))
    const turnButtons = fixture.scroll.querySelectorAll<HTMLButtonElement>(
      '[data-dsh-share-turn-select][data-turn-id="2"]',
    )
    expect([...turnButtons].map(button => button.dataset.dshShareTurnSelectKind)).toEqual(['question'])
    expect(turnButtons[0]?.getAttribute('aria-checked')).toBe('true')
    expect(fixture.scroll.querySelector('[data-dsh-share-selection-count]')?.textContent)
      .toBe('已选择 1 项')

    runtime.dispose()
  })

  it('单轮入口只为已选问答建立快照，首次选择其他轮次后缓存复用', async () => {
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    const secondTail = addTurn(fixture, 'second', 2)
    addTurn(fixture, 'third', 3)
    const cloneNode = vi.spyOn(window.Node.prototype, 'cloneNode')
    const runtime = createShareRuntime(document)
    triggerShareAction(secondTail, runtime, 'message-2')
    await Promise.resolve()

    expect(cloneNode).toHaveBeenCalledTimes(2)
    const first = fixture.scroll.querySelector<HTMLButtonElement>('[data-turn-id="1"]')
    first?.click()
    await Promise.resolve()
    expect(cloneNode).toHaveBeenCalledTimes(4)

    first?.click()
    first?.click()
    await Promise.resolve()
    expect(cloneNode).toHaveBeenCalledTimes(4)

    runtime.dispose()
  })

  it('把会话服务的向上加载能力接成归档页的历史来源', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'second', 2)
    let older = false
    const loadOlder = vi.fn(async () => {
      older = true
      const earlier = document.createElement('div')
      earlier.innerHTML = `
        <div data-chat-flow-kind="user"><div data-time-hover-root><p>问题 first</p><div><button>复制</button></div></div></div>
        <div data-chat-flow-kind="assistant-step"><article><p>回答 first</p></article></div>
        <div data-chat-flow-kind="turn-tail"><div data-turn-tail="1"><div><button>复制</button></div></div></div>`
      fixture.column.prepend(...Array.from(earlier.children))
    })
    const binding = {
      session: {
        getSnapshot: () => ({ hasMore: !older, historyLoadStatus: 'idle' }),
        loadOlder,
      },
    }
    const registrations: Array<{ inject(sessionId: string): { shareRuntime: ShareRuntime } }> = []
    const disposers: Array<() => void> = []
    const localeSnapshot = { active: 'zh', locales: [], revision: 0 } as const
    apply({
      locale: {
        getLocale: () => localeSnapshot,
        getSnapshot: () => localeSnapshot,
        subscribe: () => () => undefined,
      },
      sessions: { binding: (id: string) => (id === 'session-1' ? binding : undefined) },
      slots: {
        inject: (_name: string, callback: () => void | (() => void)) => {
          const dispose = callback()
          if (dispose) disposers.push(dispose)
        },
        register: (options: { inject(sessionId: string): { shareRuntime: ShareRuntime } }) => {
          registrations.push(options)
          return () => undefined
        },
      },
    } as never)

    const runtime = registrations[0]!.inject('session-1').shareRuntime
    clickHeaderShare(runtime, fixture.source)
    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    // 归档页覆盖到了宿主补载进来的更早轮次。
    expect(loadOlder).toHaveBeenCalledOnce()
    expect(await lastArchiveHtml(downloads.blobs)).toContain('回答 first')

    for (const dispose of disposers) dispose()
    window.localStorage.clear()
  })

  it('全选导出先补载更早的对话，Markdown 与归档页都覆盖整段会话', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'second', 2)
    addTurn(fixture, 'third', 3)
    let older = 0
    const loadOlder = vi.fn(async () => {
      older += 1
      const earlier = document.createElement('div')
      earlier.innerHTML = `
        <div data-chat-flow-kind="user"><div data-time-hover-root><p>问题 first</p><div><button>复制</button></div></div></div>
        <div data-chat-flow-kind="assistant-step"><article><p>回答 first</p></article></div>
        <div data-chat-flow-kind="turn-tail"><div data-turn-tail="1"><div><button>复制</button></div></div></div>`
      fixture.column.prepend(...Array.from(earlier.children))
    })
    const runtime = createShareRuntime(document, {
      history: () => ({ failed: () => false, hasMore: () => older < 1, loadOlder }),
    })
    clickHeaderShare(runtime, fixture.source)

    const markdownButton = fixture.scroll.querySelector<HTMLButtonElement>(
      '[data-dsh-share-export-format="markdown"]',
    )!
    markdownButton.click()
    await vi.waitFor(() => expect(downloads.files).toEqual(['dsh-测试对话.md']))
    expect(loadOlder).toHaveBeenCalledOnce()
    // 补载到的更早轮次按「全选」意图进入已选集合，原文链路拿到整段会话。
    expect(transcript.fetchTranscript).toHaveBeenLastCalledWith('session-1', [1, 2, 3], expect.any(AbortSignal))
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    clickHeaderShare(runtime, fixture.source)
    const htmlButton = fixture.scroll.querySelector<HTMLButtonElement>('[data-dsh-share-export-format="html"]')!
    htmlButton.click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    // 已经补到会话开头，第二次导出不再重复加载。
    expect(loadOlder).toHaveBeenCalledOnce()
    const html = await lastArchiveHtml(downloads.blobs)
    expect(html).toContain('回答 first')
    expect(html).toContain('回答 third')

    runtime.dispose()
    window.localStorage.clear()
  })

  it('单轮入口不补载历史，页面内的全选也不改变这个范围意图', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'first', 1)
    const tail = addTurn(fixture, 'second', 2)
    const loadOlder = vi.fn(async () => undefined)
    const runtime = createShareRuntime(document, {
      history: () => ({ failed: () => false, hasMore: () => true, loadOlder }),
    })
    triggerShareAction(tail, runtime, 'message-2')
    const htmlButton = fixture.scroll.querySelector<HTMLButtonElement>('[data-dsh-share-export-format="html"]')!

    htmlButton.click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    expect(loadOlder).not.toHaveBeenCalled()
    expect(await lastArchiveHtml(downloads.blobs)).not.toContain('回答 first')
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    triggerShareAction(tail, runtime, 'message-2')
    ;(fixture.scroll.querySelector('[data-dsh-share-select-all]') as HTMLButtonElement).click()
    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toHaveLength(2))
    // 全选只扩展页面上的轮次；范围意图仍是「这一组」，不会去补载更早的历史。
    expect(loadOlder).not.toHaveBeenCalled()
    const html = await lastArchiveHtml(downloads.blobs)
    expect(html).toContain('回答 first')
    expect(html).toContain('回答 second')
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    runtime.dispose()
    window.localStorage.clear()
  })

  it('整段入口取消一轮后仍补载历史，补载到的轮次不自动补选', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'second', 2)
    addTurn(fixture, 'third', 3)
    let older = 0
    const loadOlder = vi.fn(async () => {
      older += 1
      const earlier = document.createElement('div')
      earlier.innerHTML = `
        <div data-chat-flow-kind="user"><div data-time-hover-root><p>问题 first</p><div><button>复制</button></div></div></div>
        <div data-chat-flow-kind="assistant-step"><article><p>回答 first</p></article></div>
        <div data-chat-flow-kind="turn-tail"><div data-turn-tail="1"><div><button>复制</button></div></div></div>`
      fixture.column.prepend(...Array.from(earlier.children))
    })
    const runtime = createShareRuntime(document, {
      history: () => ({ failed: () => false, hasMore: () => older < 1, loadOlder }),
    })
    clickHeaderShare(runtime, fixture.source)
    // 取消最后一轮：勾选范围收窄成显式子集，但「整段会话」这个范围意图不变。
    for (const button of fixture.scroll.querySelectorAll<HTMLButtonElement>(
      '[data-dsh-share-turn-select][data-turn-id="3"]',
    )) button.click()
    expect(runtime.selectionFor('session-1').getSnapshot()).toMatchObject({ count: 2, total: 4 })

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    expect(loadOlder).toHaveBeenCalledOnce()
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)
    const html = await lastArchiveHtml(downloads.blobs)
    expect(html).toContain('回答 second')
    expect(html).not.toContain('回答 first')
    expect(html).not.toContain('回答 third')

    runtime.dispose()
    window.localStorage.clear()
  })

  it('会话解析不到时仍导出当前窗口并关闭选择栏', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const runtime = createShareRuntime(document, { history: () => undefined })
    clickHeaderShare(runtime, fixture.source)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    expect(await lastArchiveHtml(downloads.blobs)).toContain('回答 one')
    expect(runtime.selectionFor('session-1').getSnapshot().active).toBe(false)

    runtime.dispose()
    window.localStorage.clear()
  })

  it('历史补载失败时显式失败，不产出半成品文件', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'second', 2)
    const runtime = createShareRuntime(document, {
      history: () => ({ failed: () => true, hasMore: () => true, loadOlder: async () => undefined }),
    })
    clickHeaderShare(runtime, fixture.source)
    const status = fixture.scroll.querySelector<HTMLElement>('[data-dsh-share-export-status]')!
    const htmlButton = fixture.scroll.querySelector<HTMLButtonElement>('[data-dsh-share-export-format="html"]')!

    htmlButton.click()
    await vi.waitFor(() => expect(status.textContent).toContain('HTML 导出失败'), { timeout: 5000 })
    expect(status.textContent).toContain('已重试 3 次')
    expect(downloads.files).toEqual([])
    expect(htmlButton.disabled).toBe(false)

    runtime.dispose()
    window.localStorage.clear()
  })

  it('采集前展开折叠中段，采集后还原宿主视图', async () => {
    const downloads = recordDownloads()
    window.localStorage.clear()
    const fixture = createConversation()
    addTurn(fixture, 'one', 1)
    const answer = fixture.column.querySelector<HTMLElement>('[data-chat-flow-kind="assistant-step"]')!
    answer.innerHTML = `
      <div data-read><button type="button" aria-expanded="false">展开 12 行</button>
        <pre><span style="color:#111">首行</span></pre></div>
      <div data-code-block-content><pre><code>const a = 1</code></pre></div>
      <article><p>回答 one</p></article>`
    const toggle = answer.querySelector<HTMLButtonElement>('[data-read] button')!
    toggle.addEventListener('click', () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true'
      toggle.setAttribute('aria-expanded', String(!expanded))
      const middle = answer.querySelector('[data-read-middle]')
      if (expanded) middle?.remove()
      else {
        const line = document.createElement('p')
        line.dataset.readMiddle = ''
        line.textContent = '折叠中段'
        toggle.after(line)
      }
    })
    fixture.scroll.scrollTop = 64
    const runtime = createShareRuntime(document)
    clickHeaderShare(runtime, fixture.source)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="html"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(downloads.files).toContain('dsh-测试对话.html'))
    const html = await lastArchiveHtml(downloads.blobs)
    // 折叠中段进了归档页：采集看到的是完整内容，不是当前屏幕状态。
    expect(html).toContain('折叠中段')
    expect(html).toContain('const a = 1')
    // 采集结束立刻还原：折叠收起、滚动位置回到原处。
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(answer.querySelector('[data-read-middle]')).toBeNull()
    expect(fixture.scroll.scrollTop).toBe(64)

    runtime.dispose()
    window.localStorage.clear()
  })

  it('原文链路返回空内容时不下载空的 Markdown 文件', async () => {
    const downloads = recordDownloads()
    transcript.createShareMarkdownFromTranscript.mockReturnValue('')
    window.localStorage.clear()

    const fixture = createConversation()
    const tail = addTurn(fixture, 'clean', 1)
    const runtime = createShareRuntime(document)
    triggerShareAction(tail, runtime)

    ;(fixture.scroll.querySelector('[data-dsh-share-export-format="markdown"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(
      fixture.scroll.querySelector('[data-dsh-share-export-status]')?.textContent,
    ).toContain('Markdown 导出失败'))
    expect(downloads.files).toEqual([])

    runtime.dispose()
    window.localStorage.clear()
  })
})
