import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import {
  selectedTurnsToShareMessages,
  type SelectedTurn,
  type ShareMessage,
} from './content.ts'
import {
  findRenderedTurns,
  snapshotTurnContent,
  type TurnContent,
} from './dom.ts'
import { getDocumentLocale, t, type ShareLocale } from './i18n.ts'
import { createShareMarkdown } from './markdown.ts'
import { createShareHtml } from './html.ts'
import { downloadMarkdownFile, downloadHtmlFile } from './download.ts'
import { loadShareSettings, saveShareSettings, type ShareSettings } from './settings.ts'
import { STYLE_ID, STYLE_TEXT } from './styles.ts'

type ExportFormat = 'markdown' | 'html'

export interface InstallOptions {
  getLocale?: () => ShareLocale
  subscribeLocale?: (listener: () => void) => () => void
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
  questionAnchor: HTMLElement
  turn: number
}

interface SessionSelection extends ObservableSnapshot<ShareSelectionSnapshot> {
  title?: string
  available: Map<string, SelectableTurn>
  contentClickHandler?: EventListener
  footer?: HTMLElement
  listeners: Set<() => void>
  observer?: MutationObserver
  refreshScheduled: boolean
  resizeObserver?: ResizeObserver
  scroll?: HTMLElement
  selected: Map<string, SelectedTurn>
  selectNewTurns: boolean
  sessionId: string
  snapshots: Map<string, SelectedTurn>
  snapshot: ShareSelectionSnapshot
}

export interface ShareRuntime {
  readonly document: Document
  getLocale(): ShareLocale
  selectionFor(sessionId: string): ObservableSnapshot<ShareSelectionSnapshot>
  enterSelection(sessionId: string, source?: HTMLElement, initialTurn?: number, title?: string): void
  cancelSelection(sessionId: string): void
  toggleSelection(sessionId: string, turnId: string): void
  dispose(): void
}

function selectableTurns(root: ParentNode): SelectableTurn[] {
  const turns: SelectableTurn[] = []
  for (const { content, turn } of findRenderedTurns(root)) {
    const questionAnchor = content.prompts[0]
    if (!questionAnchor || content.answers.length === 0) continue
    turns.push({
      content,
      id: String(turn),
      questionAnchor,
      turn,
    })
  }
  return turns.sort((left, right) => left.turn - right.turn)
}

const SELECTION_OWNED_SELECTOR = [
  '[data-dsh-share-selection-footer]',
  '[data-dsh-share-turn-select]',
].join(',')

function isSelectionOwnedNode(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement
  return Boolean(element?.matches(SELECTION_OWNED_SELECTOR) || element?.closest(SELECTION_OWNED_SELECTOR))
}

/** 按钮被宿主移出/移入内容节点时必须重新对账，其余自有节点变化不触发整轮扫描。 */
function mutationNeedsSelectionRefresh(record: MutationRecord): boolean {
  if (isSelectionOwnedNode(record.target)) return false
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
        const id = button.dataset.turnId ?? ''
        const selected = controller.selected.has(id)
        button.setAttribute('aria-checked', String(selected))
        button.ariaLabel = selected ? t(currentLocale()).unselectTurn : t(currentLocale()).selectTurn
      }
      for (const content of controller.scroll.querySelectorAll<HTMLElement>(
        '[data-dsh-share-select-content]',
      )) {
        const selected = controller.selected.has(content.dataset.dshShareSelectTurnId ?? '')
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
      syncExportButtons(controller)
    }
  }

  const publishSelection = (controller: SessionSelection, active: boolean): void => {
    const total = controller.available.size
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
    cleanupSelectionDom(controller)
    controller.available.clear()
    controller.selected.clear()
    controller.selectNewTurns = true
    controller.snapshots.clear()
    publishSelection(controller, false)
    unsubscribeSelectionLocaleIfIdle()
  }

  const snapshotTurn = (controller: SessionSelection, turn: SelectableTurn): SelectedTurn => {
    const existing = controller.snapshots.get(turn.id)
    if (existing) return existing
    const snapshot: SelectedTurn = {
      content: snapshotTurnContent(turn.content),
      id: turn.id,
      turn: turn.turn,
    }
    controller.snapshots.set(turn.id, snapshot)
    return snapshot
  }

  const toggleSelection = (controller: SessionSelection, turnId: string): void => {
    if (!controller.snapshot.active) return
    const turn = controller.available.get(turnId)
    if (!turn) return
    controller.selectNewTurns = false
    if (controller.selected.has(turnId)) controller.selected.delete(turnId)
    else controller.selected.set(turnId, snapshotTurn(controller, turn))
    publishSelection(controller, true)
  }

  const toggleAll = (controller: SessionSelection): void => {
    if (controller.snapshot.allSelected) {
      controller.selected.clear()
      controller.selectNewTurns = false
    } else {
      controller.selected = new Map(
        [...controller.available.values()].map(turn => [turn.id, snapshotTurn(controller, turn)]),
      )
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
      toggleSelection(controller, button.dataset.turnId ?? '')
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
    const anchor = turn.questionAnchor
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
    const first = turn.content.answers[0]
    if (!first) return
    for (const content of turn.content.answers) attachSelectionContent(turn, content, 'answer')
    first.dataset.dshShareSelectRangeRoot = ''
    let button = first.querySelector<HTMLButtonElement>(
      ':scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind="answer"]',
    )
    if (!button) {
      button = createTurnSelectionButton(controller, turn, 'answer')
      first.prepend(button)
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
    // 按当前渲染轮次对账，清掉宿主 React 复用或移动后留下的孤立按钮。
    const liveButtons = new Set<HTMLElement>()
    for (const turn of selectableTurns(scroll)) {
      const isNew = !previous.has(turn.id)
      available.set(turn.id, turn)
      if (isNew && controller.selectNewTurns) {
        controller.selected.set(turn.id, snapshotTurn(controller, turn))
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
    for (const [format, label] of [['markdown', 'Markdown'], ['html', 'HTML']] as const) {
      const button = makeButton(document, 'dshShareExportFormat')
      button.dataset.dshShareExportFormat = format
      button.ariaLabel = label
      button.textContent = label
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

    const htmlStatus = document.createElement('span')
    htmlStatus.role = 'status'
    htmlStatus.dataset.dshShareHtmlStatus = ''
    const exportInFormat = async (format: ExportFormat): Promise<void> => {
      if (footer.hasAttribute('data-dsh-share-export-busy')) return
      const messages = selectedTurnsToShareMessages(controller.selected.values())
      if (!messages.length) return
      const locale = currentLocale()
      const title = controller.title
      const settings = readSelectionSettings()
      if (format === 'markdown') {
        downloadMarkdownFile(document, createShareMarkdown(messages, locale, settings), title)
        htmlStatus.textContent = ''
        return
      }
      footer.dataset.dshShareExportBusy = ''
      syncExportButtons(controller)
      htmlStatus.textContent = t(locale).htmlExporting
      try {
        const result = await createShareHtml(document, messages, locale, settings)
        if (!footer.isConnected) return
        downloadHtmlFile(document, result.html, title)
        htmlStatus.textContent = result.missingImages ? t(currentLocale()).htmlMissingImages : ''
      } catch {
        if (footer.isConnected) htmlStatus.textContent = t(currentLocale()).htmlExportFailed
      } finally {
        delete footer.dataset.dshShareExportBusy
        if (controller.footer === footer) syncExportButtons(controller)
      }
    }
    for (const [format, button] of exportButtons) {
      button.addEventListener('click', () => { void exportInFormat(format) })
    }
    inner.append(selectAll, divider, count, hideProcessToggle, exportGroup, cancel, htmlStatus)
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
    if (!scroll) return
    subscribeSelectionLocale()
    const scrollTop = scroll.scrollTop
    controller.scroll = scroll
    controller.selectNewTurns = initialTurn === undefined
    scroll.dataset.dshShareSelection = ''
    controller.contentClickHandler = (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-dsh-share-turn-select]')) return
      const content = target.closest<HTMLElement>('[data-dsh-share-select-content]')
      if (!content || !scroll.contains(content)) return
      event.preventDefault()
      event.stopPropagation()
      toggleSelection(controller, content.dataset.dshShareSelectTurnId ?? '')
    }
    scroll.addEventListener('click', controller.contentClickHandler)
    const ResizeObserverConstructor = document.defaultView?.ResizeObserver
    if (ResizeObserverConstructor) {
      controller.resizeObserver = new ResizeObserverConstructor(() => scheduleRefresh(controller))
      controller.resizeObserver.observe(scroll)
    }
    publishSelection(controller, true)
    refreshSelection(controller)
    if (initialTurn !== undefined) {
      const selected = controller.available.get(String(initialTurn))
      if (selected) controller.selected.set(selected.id, snapshotTurn(controller, selected))
    }
    controller.footer = createSelectionFooter(controller)
    scroll.append(controller.footer)
    publishSelection(controller, true)
    const MutationObserverConstructor = document.defaultView?.MutationObserver
    if (MutationObserverConstructor) {
      controller.observer = new MutationObserverConstructor((records) => {
        if (records.some(mutationNeedsSelectionRefresh)) scheduleRefresh(controller)
      })
      controller.observer.observe(scroll, { childList: true, subtree: true })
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
    toggleSelection: (sessionId, turnId) => toggleSelection(selectionFor(sessionId), turnId),
    dispose: () => {
      if (disposed) return
      disposed = true
      for (const controller of selections.values()) {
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
