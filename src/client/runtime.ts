import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import {
  selectedPartsToShareMessages,
  selectionKinds,
  selectionPartId,
  type SelectedPart,
  type ShareSelectionKind,
  type ShareMessage,
} from './content.ts'
import {
  findRenderedTurns,
  findTurnContentForTurn,
  snapshotTurnContent,
  TURN_TAIL_SELECTOR,
  type TurnContent,
} from './dom.ts'
import { getDocumentLocale, t, type ShareLocale, type Translation } from './i18n.ts'
import { createShareHtml } from './html.ts'
import { visibleAssistantElements } from './message.ts'
import { downloadMarkdownFile, downloadHtmlFile, downloadImageFile } from './download.ts'
import { loadShareSettings, saveShareSettings, type ShareSettings } from './settings.ts'
import { STYLE_ID, STYLE_TEXT } from './styles.ts'
import {
  createShareMarkdownFromTranscript,
  fetchTranscript,
  type TranscriptTurn,
} from './transcript.ts'
import { requestShareScreenshot, ShareScreenshotError } from './screenshot-request.ts'
import {
  hydrateHistory,
  normalizeArchiveState,
  ShareNormalizeError,
  type ArchiveNormalization,
  type ShareHistory,
} from './normalize.ts'

type ExportFormat = 'markdown' | 'html' | 'image'

/** 三种产物共用一个格式按钮组，只有图片的标签随界面语言变化。 */
function formatLabels(strings: Translation): Record<ExportFormat, string> {
  return { html: 'HTML', image: strings.image, markdown: 'Markdown' }
}

export interface InstallOptions {
  getLocale?: () => ShareLocale
  subscribeLocale?: (listener: () => void) => () => void
  /** 宿主向上加载会话历史的入口；全选导出要覆盖整段会话时用它把历史灌进页面。 */
  history?: (sessionId: string) => ShareHistory | undefined
}

export interface ShareSelectionSnapshot {
  active: boolean
  allSelected: boolean
  count: number
  selectedIds: ReadonlySet<string>
  total: number
}

interface SelectableTurn {
  content: TurnContent
  id: string
  turn: number
}

interface SessionSelection extends ObservableSnapshot<ShareSelectionSnapshot> {
  title?: string
  available: Map<string, SelectableTurn>
  contentClickHandler?: EventListener
  /** 正在进行的导出；退出选择或释放运行时用它中止截图请求与原文读取。 */
  exportAbort?: AbortController
  footer?: HTMLElement
  /**
   * 这次选择是否以「整段会话」为范围：整段入口为 true，单轮入口为 false。
   * 与 `selectNewTurns`（新出现的轮次是否自动补选）解耦：取消某一轮只影响后者。
   */
  historyIntent: boolean
  listeners: Set<() => void>
  observer?: MutationObserver
  refreshScheduled: boolean
  resizeObserver?: ResizeObserver
  scroll?: HTMLElement
  selected: Map<string, SelectedPart>
  selectNewTurns: boolean
  sessionId: string
  snapshots: Map<string, TurnContent>
  snapshot: ShareSelectionSnapshot
}

export interface ShareRuntime {
  readonly document: Document
  getLocale(): ShareLocale
  selectionFor(sessionId: string): ObservableSnapshot<ShareSelectionSnapshot>
  /**
   * 进入选择模式。`initialTurn` 是单轮入口这一轮的编号，整段入口传 undefined；
   * 单轮入口连轮次号都定位不到时传 `UNRESOLVED_TURN`，范围仍是这一组。
   */
  enterSelection(sessionId: string, source?: HTMLElement, initialTurn?: number, title?: string): void
  cancelSelection(sessionId: string): void
  toggleSelection(sessionId: string, turnId: string, kind: ShareSelectionKind): void
  dispose(): void
}

/** 单轮入口定位不到轮次时的范围标记：只这一组，但没有可预选的轮次。 */
export const UNRESOLVED_TURN = Number.NaN

function selectableTurns(root: ParentNode): SelectableTurn[] {
  return findRenderedTurns(root).map(({ content, turn }) => ({ content, id: String(turn), turn }))
}

/** 已渲染的轮次数量：加载一页历史落地时它会增加，用来确认这一页真的到了页面上。 */
function renderedTurnCount(controller: SessionSelection): number {
  return controller.scroll?.querySelectorAll(TURN_TAIL_SELECTOR).length ?? 0
}

/**
 * 采集前的实时快照：归一（展开折叠、补高亮）作用于页面 DOM，
 * 所以导出必须重新克隆当前节点，而不是复用勾选当时的残缺副本。
 */
function snapshotLivePart(controller: SessionSelection, part: SelectedPart): SelectedPart {
  const live = controller.available.get(String(part.turn))
  return live === undefined
    ? part
    : { ...part, content: snapshotTurnContent(live.content) }
}

/**
 * 只保留选中的提问或回答片段，并按保留的轮次重算省略提示。
 * transcript 侧按轮次返回全部原文，单侧选择在进入排版前完成过滤。
 */
function selectTranscriptSegments(
  turns: readonly TranscriptTurn[],
  selected: readonly SelectedPart[],
): TranscriptTurn[] {
  const rolesByTurn = new Map<number, Set<TranscriptTurn['role']>>()
  for (const part of selected) {
    const role: TranscriptTurn['role'] = part.kind === 'question' ? 'user' : 'assistant'
    const roles = rolesByTurn.get(part.turn) ?? new Set<TranscriptTurn['role']>()
    roles.add(role)
    rolesByTurn.set(part.turn, roles)
  }
  const result: TranscriptTurn[] = []
  let previousTurn: number | undefined
  let currentTurn: number | undefined
  for (const item of turns) {
    if (!rolesByTurn.get(item.turn)?.has(item.role)) continue
    const firstOfTurn = item.turn !== currentTurn
    const omittedBefore = firstOfTurn && previousTurn !== undefined
      ? Math.max(0, item.turn - previousTurn - 1)
      : 0
    result.push({ ...item, omittedBefore })
    if (firstOfTurn) {
      previousTurn = item.turn
      currentTurn = item.turn
    }
  }
  return result
}

const SELECTION_OWNED_SELECTOR = [
  '[data-dsh-share-selection-footer]',
  '[data-dsh-share-turn-select]',
].join(',')

function isSelectionOwnedNode(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement
  return Boolean(element?.matches(SELECTION_OWNED_SELECTOR) || element?.closest(SELECTION_OWNED_SELECTOR))
}

/** 按钮被宿主移出/移入内容节点或折叠状态变化时必须重新对账，其余自有节点变化不触发整轮扫描。 */
function mutationNeedsSelectionRefresh(record: MutationRecord): boolean {
  if (isSelectionOwnedNode(record.target)) return false
  // 宿主折叠过程分组时切换 hidden；回答勾选框要跟着可见片段换位置。
  if (record.type === 'attributes') return record.attributeName === 'hidden'
  const changedNodes = [...record.addedNodes, ...record.removedNodes]
  return changedNodes.length === 0 || changedNodes.some(node =>
    !isSelectionOwnedNode(node)
    || (node instanceof Element && node.matches('[data-dsh-share-turn-select]')))
}

function makeButton(document: Document, dataName: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset[dataName] = ''
  return button
}

/** 对勾固定白色以压在强调色实底上；取消图标跟随按钮前景色。 */
function createIcon(document: Document, kind: 'check' | 'close', size: number): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(namespace, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', kind === 'check' ? '#fff' : 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-dsh-share-icon', kind)
  const path = document.createElementNS(namespace, 'path')
  path.setAttribute('d', kind === 'check' ? 'M3 8.5 6.5 12 13 4.5' : 'M4 4 12 12 M12 4 4 12')
  svg.append(path)
  return svg
}

export function createShareRuntime(document: Document, options: InstallOptions = {}): ShareRuntime {
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLE_TEXT
  document.head.append(style)

  const currentLocale = options.getLocale ?? (() => getDocumentLocale(document))
  const selections = new Map<string, SessionSelection>()

  /** 等宿主把状态更新提交到 DOM 并完成一次绘制；后台标签页不派发动画帧，用定时器兜住。 */
  const settleAfterPaint = (): Promise<void> => new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const view = document.defaultView
    const requestFrame = view?.requestAnimationFrame
    if (view && requestFrame) requestFrame.call(view, () => { requestFrame.call(view, finish) })
    setTimeout(finish, 100)
  })

  const preserveScrollPosition = (scroll: HTMLElement, scrollTop: number): void => {
    const previousOverflowAnchor = scroll.style.overflowAnchor
    scroll.style.overflowAnchor = 'none'
    scroll.scrollTop = scrollTop
    const requestFrame = document.defaultView?.requestAnimationFrame
    if (!requestFrame) {
      scroll.style.overflowAnchor = previousOverflowAnchor
      return
    }
    // React 插槽会在状态发布后再提交一次 DOM；跨两帧锁住位置，避开浏览器自动滚动锚定。
    requestFrame(() => {
      scroll.scrollTop = scrollTop
      requestFrame(() => {
        scroll.scrollTop = scrollTop
        scroll.style.overflowAnchor = previousOverflowAnchor
      })
    })
  }

  const selectionFor = (sessionId: string): SessionSelection => {
    const existing = selections.get(sessionId)
    if (existing) return existing
    const listeners = new Set<() => void>()
    const controller: SessionSelection = {
      available: new Map(),
      historyIntent: false,
      refreshScheduled: false,
      selected: new Map(),
      selectNewTurns: true,
      sessionId,
      snapshots: new Map(),
      snapshot: { active: false, allSelected: false, count: 0, selectedIds: new Set(), total: 0 },
      listeners,
      getSnapshot: () => controller.snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    selections.set(sessionId, controller)
    return controller
  }

  const syncExportButtons = (controller: SessionSelection): void => {
    const footer = controller.footer
    const disabled = controller.selected.size === 0 || footer?.hasAttribute('data-dsh-share-export-busy')
    for (const button of footer?.querySelectorAll<HTMLButtonElement>('[data-dsh-share-export-format]') ?? []) {
      button.disabled = Boolean(disabled)
    }
  }

  const refreshSelectionCopy = (controller: SessionSelection): void => {
    const strings = t(currentLocale())
    if (controller.scroll) {
      for (const button of controller.scroll.querySelectorAll<HTMLButtonElement>(
        '[data-dsh-share-turn-select]',
      )) {
        const kind = button.dataset.dshShareTurnSelectKind as ShareSelectionKind
        const id = selectionPartId(button.dataset.turnId ?? '', kind)
        const selected = controller.selected.has(id)
        button.setAttribute('aria-checked', String(selected))
        button.ariaLabel = kind === 'question'
          ? (selected ? strings.unselectQuestion : strings.selectQuestion)
          : (selected ? strings.unselectAnswer : strings.selectAnswer)
      }
      for (const content of controller.scroll.querySelectorAll<HTMLElement>(
        '[data-dsh-share-select-content]',
      )) {
        const kind = content.dataset.dshShareSelectContent as ShareSelectionKind
        const id = selectionPartId(content.dataset.dshShareSelectTurnId ?? '', kind)
        const selected = controller.selected.has(id)
        if (selected) content.dataset.dshShareSelected = ''
        else delete content.dataset.dshShareSelected
      }
    }
    if (controller.footer) {
      const all = controller.footer.querySelector<HTMLButtonElement>('[data-dsh-share-select-all]')
      const allLabel = controller.footer.querySelector<HTMLElement>('[data-dsh-share-select-all-label]')
      const count = controller.footer.querySelector<HTMLElement>('[data-dsh-share-selection-count]')
      const cancel = controller.footer.querySelector<HTMLButtonElement>('[data-dsh-share-selection-cancel]')
      if (all) {
        all.setAttribute('aria-checked', String(controller.snapshot.allSelected))
        if (all.ariaLabel !== strings.selectAll) all.ariaLabel = strings.selectAll
      }
      if (allLabel && allLabel.textContent !== strings.selectAll) allLabel.textContent = strings.selectAll
      const nextCount = strings.selectedCount(controller.selected.size)
      // footer 位于被观察的会话区域内；仅在文案变化时写入，避免自身触发 MutationObserver 循环。
      if (count && count.textContent !== nextCount) count.textContent = nextCount
      if (cancel) {
        if (cancel.ariaLabel !== strings.cancelSelection) cancel.ariaLabel = strings.cancelSelection
        if (cancel.title !== strings.cancelSelection) cancel.title = strings.cancelSelection
      }
      const labels = formatLabels(strings)
      for (const button of controller.footer.querySelectorAll<HTMLButtonElement>(
        '[data-dsh-share-export-format]',
      )) {
        const label = labels[button.dataset.dshShareExportFormat as ExportFormat]
        if (!label) continue
        if (button.textContent === label) continue
        button.textContent = label
        button.ariaLabel = label
      }
      syncExportButtons(controller)
    }
  }

  const publishSelection = (controller: SessionSelection, active: boolean): void => {
    const total = [...controller.available.values()]
      .reduce((sum, turn) => sum + selectionKinds(turn.content).length, 0)
    controller.snapshot = {
      active,
      allSelected: total > 0 && controller.selected.size === total,
      count: controller.selected.size,
      selectedIds: new Set(controller.selected.keys()),
      total,
    }
    refreshSelectionCopy(controller)
    for (const listener of controller.listeners) listener()
  }

  let unsubscribeLocale: (() => void) | undefined
  const subscribeSelectionLocale = (): void => {
    if (unsubscribeLocale || !options.subscribeLocale) return
    unsubscribeLocale = options.subscribeLocale(() => {
      for (const controller of selections.values()) {
        if (controller.snapshot.active) refreshSelectionCopy(controller)
      }
    })
  }
  const unsubscribeSelectionLocaleIfIdle = (): void => {
    if ([...selections.values()].some(controller => controller.snapshot.active)) return
    unsubscribeLocale?.()
    unsubscribeLocale = undefined
  }

  const cleanupSelectionDom = (controller: SessionSelection): void => {
    const scroll = controller.scroll
    const scrollTop = scroll?.scrollTop
    controller.observer?.disconnect()
    controller.observer = undefined
    controller.resizeObserver?.disconnect()
    controller.resizeObserver = undefined
    controller.footer?.remove()
    controller.footer = undefined
    if (scroll) {
      if (controller.contentClickHandler) {
        scroll.removeEventListener('click', controller.contentClickHandler)
      }
      controller.contentClickHandler = undefined
      for (const button of scroll.querySelectorAll('[data-dsh-share-turn-select]')) button.remove()
      for (const content of scroll.querySelectorAll<HTMLElement>('[data-dsh-share-select-content]')) {
        delete content.dataset.dshShareSelectContent
        delete content.dataset.dshShareSelectTurnId
        delete content.dataset.dshShareSelected
      }
      for (const anchor of scroll.querySelectorAll<HTMLElement>('[data-dsh-share-select-anchor]')) {
        delete anchor.dataset.dshShareSelectAnchor
      }
      for (const root of scroll.querySelectorAll<HTMLElement>('[data-dsh-share-select-range-root]')) {
        delete root.dataset.dshShareSelectRangeRoot
      }
      delete scroll.dataset.dshShareSelection
      if (scrollTop !== undefined) {
        preserveScrollPosition(scroll, scrollTop)
      }
    }
    controller.scroll = undefined
    controller.refreshScheduled = false
  }

  const resetSelection = (controller: SessionSelection): void => {
    controller.exportAbort?.abort()
    controller.exportAbort = undefined
    cleanupSelectionDom(controller)
    controller.available.clear()
    controller.historyIntent = false
    controller.selected.clear()
    controller.selectNewTurns = true
    controller.snapshots.clear()
    publishSelection(controller, false)
    unsubscribeSelectionLocaleIfIdle()
  }

  const snapshotTurn = (controller: SessionSelection, turn: SelectableTurn): TurnContent => {
    const existing = controller.snapshots.get(turn.id)
    if (existing) return existing
    const snapshot = snapshotTurnContent(turn.content)
    controller.snapshots.set(turn.id, snapshot)
    return snapshot
  }

  const selectPart = (controller: SessionSelection, turn: SelectableTurn, kind: ShareSelectionKind): void => {
    const id = selectionPartId(turn.turn, kind)
    controller.selected.set(id, { content: snapshotTurn(controller, turn), id, kind, turn: turn.turn })
  }

  const togglePart = (controller: SessionSelection, turn: SelectableTurn, kind: ShareSelectionKind): void => {
    if (!controller.snapshot.active) return
    if (!selectionKinds(turn.content).includes(kind)) return
    controller.selectNewTurns = false
    const id = selectionPartId(turn.turn, kind)
    if (controller.selected.has(id)) controller.selected.delete(id)
    else selectPart(controller, turn, kind)
    publishSelection(controller, true)
  }

  const toggleAll = (controller: SessionSelection): void => {
    if (controller.snapshot.allSelected) {
      controller.selected.clear()
      controller.selectNewTurns = false
    } else {
      const selected = new Map<string, SelectedPart>()
      for (const turn of controller.available.values()) {
        for (const kind of selectionKinds(turn.content)) {
          const id = selectionPartId(turn.turn, kind)
          selected.set(id, { content: snapshotTurn(controller, turn), id, kind, turn: turn.turn })
        }
      }
      controller.selected = selected
      controller.selectNewTurns = true
    }
    publishSelection(controller, true)
  }

  const createTurnSelectionButton = (
    controller: SessionSelection,
    turn: SelectableTurn,
    kind: 'question' | 'answer',
  ): HTMLButtonElement => {
    const button = makeButton(document, 'dshShareTurnSelect')
    button.role = 'checkbox'
    button.dataset.turnId = turn.id
    button.dataset.dshShareTurnSelectKind = kind
    const box = document.createElement('span')
    box.dataset.dshShareTurnSelectBox = ''
    box.append(createIcon(document, 'check', 14))
    button.append(box)
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      togglePart(controller, turn, kind)
    })
    return button
  }

  const attachSelectionContent = (
    turn: SelectableTurn,
    anchor: HTMLElement,
    kind: 'question' | 'answer',
  ): void => {
    anchor.dataset.dshShareSelectContent = kind
    anchor.dataset.dshShareSelectTurnId = turn.id
  }

  const attachQuestionSelectionButton = (
    controller: SessionSelection,
    turn: SelectableTurn,
    liveButtons: Set<HTMLElement>,
  ): void => {
    const anchor = turn.content.prompts[0]
    // 分页卸载过提问的轮次只剩回答，只挂回答勾选框。
    if (anchor === undefined) return
    anchor.dataset.dshShareSelectAnchor = ''
    attachSelectionContent(turn, anchor, 'question')
    let button = anchor.querySelector<HTMLButtonElement>(
      ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="question"]',
    )
    if (!button) {
      button = createTurnSelectionButton(controller, turn, 'question')
      anchor.prepend(button)
    }
    button.dataset.turnId = turn.id
    liveButtons.add(button)
  }

  /**
   * 每个按钮直接挂在所属内容节点内，宿主分页卸载或复用该轮内容时按钮随之生灭，
   * 不会留在共享容器里变成孤立的框。
   */
  const attachAnswerSelectionButton = (
    controller: SessionSelection,
    turn: SelectableTurn,
    liveButtons: Set<HTMLElement>,
  ): void => {
    if (turn.content.answers.length === 0) return
    // 回答可能带着被折叠的过程成员；勾选框挂在第一个当前可见的片段上，
    // 否则会被折叠容器一起藏掉，只剩最终回答的底色。
    const anchor = turn.content.answers.find(answer => answer.closest('[hidden]') === null)
      ?? turn.content.answers[0]!
    for (const content of turn.content.answers) {
      attachSelectionContent(turn, content, 'answer')
      delete content.dataset.dshShareSelectRangeRoot
    }
    anchor.dataset.dshShareSelectRangeRoot = ''
    let button: HTMLButtonElement | undefined
    for (const content of turn.content.answers) {
      const existing = content.querySelector<HTMLButtonElement>(
        ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
      )
      if (!existing) continue
      if (content === anchor) button = existing
      else existing.remove()
    }
    if (!button) {
      button = createTurnSelectionButton(controller, turn, 'answer')
      anchor.prepend(button)
    } else if (button.parentElement !== anchor) {
      anchor.prepend(button)
    }
    button.dataset.turnId = turn.id
    liveButtons.add(button)
  }

  const attachSelectionButtons = (
    controller: SessionSelection,
    turn: SelectableTurn,
    liveButtons: Set<HTMLElement>,
  ): void => {
    attachQuestionSelectionButton(controller, turn, liveButtons)
    attachAnswerSelectionButton(controller, turn, liveButtons)
  }

  const refreshSelection = (controller: SessionSelection): void => {
    const scroll = controller.scroll
    if (!scroll || !controller.snapshot.active) return
    const previous = controller.available
    const available = new Map<string, SelectableTurn>()
    const previousParts = new Set<string>()
    for (const turn of previous.values()) {
      for (const kind of selectionKinds(turn.content)) previousParts.add(selectionPartId(turn.turn, kind))
    }
    // 按当前渲染轮次对账，清掉宿主 React 复用或移动后留下的孤立按钮。
    const liveButtons = new Set<HTMLElement>()
    for (const turn of selectableTurns(scroll)) {
      available.set(turn.id, turn)
      if (controller.selectNewTurns) {
        for (const kind of selectionKinds(turn.content)) {
          const id = selectionPartId(turn.turn, kind)
          if (!previousParts.has(id)) selectPart(controller, turn, kind)
        }
      }
      attachSelectionButtons(controller, turn, liveButtons)
    }
    controller.available = available
    for (const button of scroll.querySelectorAll<HTMLElement>('[data-dsh-share-turn-select]')) {
      if (!liveButtons.has(button)) button.remove()
    }
    publishSelection(controller, true)
  }

  const scheduleRefresh = (controller: SessionSelection): void => {
    if (controller.refreshScheduled) return
    controller.refreshScheduled = true
    Promise.resolve().then(() => {
      controller.refreshScheduled = false
      refreshSelection(controller)
    })
  }

  /** 按轮次号从当前 DOM 现算这一轮，挂上选择框并登记到 available。 */
  const adoptTurn = (controller: SessionSelection, initialTurn: number): SelectableTurn | undefined => {
    const scroll = controller.scroll
    if (scroll === undefined) return undefined
    const content = findTurnContentForTurn(scroll, initialTurn)
    if (content === undefined) return undefined
    const turn: SelectableTurn = {
      content,
      id: String(initialTurn),
      turn: initialTurn,
    }
    controller.available.set(turn.id, turn)
    // 这次只把勾选框挂上，不需要整轮对账。
    attachSelectionButtons(controller, turn, new Set())
    return turn
  }

  /**
   * 单轮入口预选这一轮的提问和回答：`available` 里没有就按当前 DOM 现算一次；
   * 仍定位不到时把缺失写进状态行，既不静默不选，也不退回整段选择。
   */
  const preselectTurn = (controller: SessionSelection, initialTurn: number): void => {
    const turn = controller.available.get(String(initialTurn)) ?? adoptTurn(controller, initialTurn)
    if (turn === undefined) {
      const status = controller.footer?.querySelector<HTMLElement>('[data-dsh-share-export-status]')
      if (status) status.textContent = t(currentLocale()).turnUnavailable
      console.warn('[dsh-share] 单轮入口定位不到这一轮，未预选任何对话', {
        sessionId: controller.sessionId,
        initialTurn,
        renderedTurns: renderedTurnCount(controller),
      })
      return
    }
    for (const kind of selectionKinds(turn.content)) selectPart(controller, turn, kind)
  }

  const createSelectionFooter = (controller: SessionSelection): HTMLElement => {
    const strings = t(currentLocale())
    const footer = document.createElement('div')
    footer.dataset.dshShareSelectionFooter = ''
    const inner = document.createElement('div')
    inner.dataset.dshShareSelectionFooterInner = ''

    const selectAll = makeButton(document, 'dshShareSelectAll')
    selectAll.role = 'checkbox'
    selectAll.ariaLabel = strings.selectAll
    const selectAllBox = document.createElement('span')
    selectAllBox.dataset.dshShareSelectAllBox = ''
    selectAllBox.append(createIcon(document, 'check', 14))
    const selectAllLabel = document.createElement('span')
    selectAllLabel.dataset.dshShareSelectAllLabel = ''
    selectAllLabel.textContent = strings.selectAll
    selectAll.append(selectAllBox, selectAllLabel)
    selectAll.addEventListener('click', () => toggleAll(controller))

    const divider = document.createElement('span')
    divider.dataset.dshShareSelectionDivider = ''
    const count = document.createElement('span')
    count.dataset.dshShareSelectionCount = ''

    const cancel = makeButton(document, 'dshShareSelectionCancel')
    cancel.ariaLabel = strings.cancelSelection
    cancel.title = strings.cancelSelection
    cancel.append(createIcon(document, 'close', 16))
    cancel.addEventListener('click', () => resetSelection(controller))

    const exportGroup = document.createElement('div')
    exportGroup.dataset.dshShareExportGroup = ''
    const exportButtons = new Map<ExportFormat, HTMLButtonElement>()
    const labels = formatLabels(strings)
    for (const format of ['markdown', 'html', 'image'] as const) {
      const button = makeButton(document, 'dshShareExportFormat')
      button.dataset.dshShareExportFormat = format
      button.ariaLabel = labels[format]
      button.textContent = labels[format]
      exportButtons.set(format, button)
      exportGroup.append(button)
    }

    // 下载直接读当前设置，因此「不展示过程」必须能在选择栏就地切换，
    // 不需要先进入图片预览再折返。
    const hideProcessToggle = document.createElement('label')
    hideProcessToggle.dataset.dshShareSelectionHideProcess = ''
    const hideProcessInput = document.createElement('input')
    hideProcessInput.type = 'checkbox'
    hideProcessInput.dataset.dshShareSelectionHideProcessInput = ''
    const hideProcessLabel = document.createElement('span')
    hideProcessLabel.dataset.dshShareSelectionHideProcessLabel = ''
    hideProcessLabel.textContent = strings.hideProcess
    hideProcessToggle.append(hideProcessInput, hideProcessLabel)

    // 只从持久化设置读取，避免在选择阶段提前构造预览弹窗。
    const selectionStorage = (): Storage | undefined => {
      try {
        return document.defaultView?.localStorage
      } catch {
        return undefined
      }
    }
    const readSelectionSettings = (): ShareSettings => ({
      ...loadShareSettings(selectionStorage()),
      hideProcess: hideProcessInput.checked,
    })
    const syncHideProcess = (): void => {
      hideProcessInput.checked = loadShareSettings(selectionStorage()).hideProcess
      hideProcessLabel.textContent = t(currentLocale()).hideProcess
    }
    syncHideProcess()
    hideProcessInput.addEventListener('change', () => {
      saveShareSettings(selectionStorage(), readSelectionSettings())
    })

    const exportStatus = document.createElement('span')
    exportStatus.role = 'status'
    exportStatus.dataset.dshShareExportStatus = ''

    const setExportBusy = (busy: boolean): void => {
      if (busy) footer.dataset.dshShareExportBusy = ''
      else delete footer.dataset.dshShareExportBusy
      footer.ariaBusy = String(busy)
      if (controller.footer === footer) syncExportButtons(controller)
    }

    /** 失败文案带上异常类型，避免只剩一句「失败」看不出原因。 */
    const describeFailure = (error: unknown): string => {
      if (error instanceof Error) return error.message ? `${error.name}: ${error.message}` : error.name
      return String(error)
    }

    /**
     * 归一与截图失败自带阶段、尝试次数与 HTTP 状态，直接用它写好的原因；其余错误补上异常类型。
     */
    const failureDetail = (error: unknown): string =>
      error instanceof ShareNormalizeError || error instanceof ShareScreenshotError
        ? error.message
        : describeFailure(error)

    /**
     * 整段会话入口要把更早的历史补进页面：加载到会话开头之前导出会静默缺前半段，
     * 所以按页补载，失败就显式失败。单轮入口的范围只在已渲染的轮次内，不需要补载。
     */
    const hydrateForArchive = async (copy: Translation, signal: AbortSignal): Promise<void> => {
      if (!controller.historyIntent) return
      const history = options.history?.(controller.sessionId)
      // 宿主没给加载器或解析不到这次会话（已关闭或被替换）：只导出当前窗口。
      if (history === undefined || !history.hasMore()) return
      await hydrateHistory(history, {
        renderedTurns: () => renderedTurnCount(controller),
        settle: settleAfterPaint,
        signal,
        onProgress: (pages) => { exportStatus.textContent = copy.historyLoading(pages) },
      })
    }

    /** 把选中内容补成「完整、展开、已高亮」，返回采集后还原宿主状态的还原器。 */
    const normalizeForArchive = async (
      selected: readonly SelectedPart[],
      settings: ShareSettings,
      copy: Translation,
      signal: AbortSignal,
    ): Promise<ArchiveNormalization | undefined> => {
      const scroll = controller.scroll
      if (!scroll) return undefined
      // 归一只碰归档页真正会搬的节点：「不展示过程」时过程成员不进冻结态。
      const roots = selected.flatMap((part) => {
        const live = controller.available.get(String(part.turn))
        if (live === undefined) return []
        return part.kind === 'question'
          ? live.content.prompts
          : visibleAssistantElements(live.content.answers, settings.hideProcess)
      })
      if (roots.length === 0) return undefined
      exportStatus.textContent = copy.archiveNormalizing
      return normalizeArchiveState({ roots, scroll, settle: settleAfterPaint, signal })
    }

    /** 采集用的消息：从归一后的实时 DOM 重新克隆，采完立刻还原宿主状态。 */
    const archiveMessages = (
      selected: readonly SelectedPart[],
      normalization: ArchiveNormalization | undefined,
    ): ShareMessage[] => {
      try {
        return selectedPartsToShareMessages(selected.map(part => snapshotLivePart(controller, part)))
      } finally {
        normalization?.restore()
      }
    }

    const exportInFormat = async (format: ExportFormat): Promise<void> => {
      if (footer.hasAttribute('data-dsh-share-export-busy')) return
      if (controller.selected.size === 0) return
      const locale = currentLocale()
      const copy = t(locale)
      const title = controller.title
      const settings = readSelectionSettings()

      const abort = new AbortController()
      controller.exportAbort?.abort()
      controller.exportAbort = abort
      setExportBusy(true)
      exportStatus.textContent = format === 'markdown'
        ? copy.markdownExporting
        : format === 'html' ? copy.htmlExporting : copy.imageExporting
      try {
        // 三种产物共用同一份范围，先把整段入口需要的历史补齐再取最终勾选。
        await hydrateForArchive(copy, abort.signal)
        if (!footer.isConnected) return
        refreshSelection(controller)
        const selected = [...controller.selected.values()].sort((left, right) => left.turn - right.turn)
        if (!selected.length) throw new Error('没有选中任何对话')
        if (format === 'markdown') {
          const turns = await fetchTranscript(
            controller.sessionId,
            [...new Set(selected.map(item => item.turn))],
            abort.signal,
          )
          if (!footer.isConnected) return
          const segments = selectTranscriptSegments(turns, selected)
          const markdown = createShareMarkdownFromTranscript(segments, locale, settings)
          if (!markdown) throw new Error('会话原文为空，无法生成 Markdown')
          downloadMarkdownFile(document, markdown, title)
          resetSelection(controller)
          return
        }
        const normalization = await normalizeForArchive(selected, settings, copy, abort.signal)
        const archive = await createShareHtml(document, archiveMessages(selected, normalization), locale, settings)
        if (!footer.isConnected) return
        if (format === 'html') {
          downloadHtmlFile(document, archive.html, title)
          resetSelection(controller)
          return
        }
        // 截图交给宿主侧的 Chromium 渲染，浏览器只取回 PNG 字节。
        exportStatus.textContent = copy.imageRendering
        const blob = await requestShareScreenshot(archive.html, abort.signal)
        if (!footer.isConnected) return
        downloadImageFile(document, blob, title)
        resetSelection(controller)
      } catch (error) {
        // 用户退出选择或关闭会话时状态位已消失，不再补一条失败提示。
        if (!footer.isConnected || abort.signal.aborted) return
        exportStatus.textContent = format === 'markdown'
          ? copy.markdownFailed(failureDetail(error))
          : format === 'html' ? copy.htmlFailed(failureDetail(error)) : copy.imageFailed(failureDetail(error))
      } finally {
        if (controller.exportAbort === abort) controller.exportAbort = undefined
        setExportBusy(false)
      }
    }
    for (const [format, button] of exportButtons) {
      button.addEventListener('click', () => { void exportInFormat(format) })
    }
    inner.append(selectAll, divider, count, hideProcessToggle, exportGroup, cancel, exportStatus)
    footer.append(inner)
    return footer
  }

  const enterSelection = (sessionId: string, source?: HTMLElement, initialTurn?: number, title?: string): void => {
    for (const [id, other] of selections) {
      if (id !== sessionId && other.snapshot.active) resetSelection(other)
    }
    const controller = selectionFor(sessionId)
    if (controller.snapshot.active) return
    resetSelection(controller)
    controller.title = title
    const root = source?.closest<HTMLElement>('[data-phase]')
    const scroll = root?.querySelector<HTMLElement>('[data-conversation-scroll]')
      ?? document.querySelector<HTMLElement>('[data-conversation-scroll]')
    if (!scroll) {
      console.warn('[dsh-share] 找不到 [data-conversation-scroll]，无法进入选择模式', {
        sessionId,
        hasPhaseRoot: Boolean(root),
      })
      return
    }
    subscribeSelectionLocale()
    const scrollTop = scroll.scrollTop
    controller.scroll = scroll
    // 入口即范围：Header 入口代表「整段会话」，单轮入口代表「这一组」。
    controller.historyIntent = initialTurn === undefined
    controller.selectNewTurns = initialTurn === undefined
    scroll.dataset.dshShareSelection = ''
    controller.contentClickHandler = (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-dsh-share-turn-select]')) return
      const content = target.closest<HTMLElement>('[data-dsh-share-select-content]')
      if (!content || !scroll.contains(content)) return
      const kind = content.dataset.dshShareSelectContent
      if (kind !== 'question' && kind !== 'answer') return
      const turn = controller.available.get(content.dataset.dshShareSelectTurnId ?? '')
      if (!turn) return
      event.preventDefault()
      event.stopPropagation()
      togglePart(controller, turn, kind)
    }
    scroll.addEventListener('click', controller.contentClickHandler)
    const ResizeObserverConstructor = document.defaultView?.ResizeObserver
    if (ResizeObserverConstructor) {
      controller.resizeObserver = new ResizeObserverConstructor(() => scheduleRefresh(controller))
      controller.resizeObserver.observe(scroll)
    }
    publishSelection(controller, true)
    refreshSelection(controller)
    controller.footer = createSelectionFooter(controller)
    scroll.append(controller.footer)
    // 状态行要能承载「定位不到这一轮」的提示，所以预选放在底栏就位之后。
    if (initialTurn !== undefined) preselectTurn(controller, initialTurn)
    publishSelection(controller, true)
    const MutationObserverConstructor = document.defaultView?.MutationObserver
    if (MutationObserverConstructor) {
      controller.observer = new MutationObserverConstructor((records) => {
        if (records.some(mutationNeedsSelectionRefresh)) scheduleRefresh(controller)
      })
      controller.observer.observe(scroll, {
        attributeFilter: ['hidden'],
        attributes: true,
        childList: true,
        subtree: true,
      })
    }
    preserveScrollPosition(scroll, scrollTop)
  }

  let disposed = false
  return {
    document,
    getLocale: currentLocale,
    selectionFor,
    enterSelection,
    cancelSelection: (sessionId) => {
      resetSelection(selectionFor(sessionId))
    },
    toggleSelection: (sessionId, turnId, kind) => {
      const controller = selectionFor(sessionId)
      const turn = controller.available.get(turnId)
      if (turn) togglePart(controller, turn, kind)
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      for (const controller of selections.values()) {
        controller.exportAbort?.abort()
        cleanupSelectionDom(controller)
        controller.listeners.clear()
        controller.available.clear()
        controller.selected.clear()
        controller.snapshots.clear()
      }
      selections.clear()
      unsubscribeLocale?.()
      unsubscribeLocale = undefined
      style.remove()
    },
  }
}
