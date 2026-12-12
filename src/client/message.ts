/** 把宿主渲染出的消息节点整理成可脱离页面的导出副本。 */

function applyStyles(element: HTMLElement, styles: Partial<CSSStyleDeclaration>): void {
  Object.assign(element.style, styles)
}

function normalizeText(text: string | null): string {
  return text?.replace(/\s+/g, ' ').trim() ?? ''
}

/** 把摘要行里的交互控件转为静态元素，同时保留当前运行时的 class 和图标。 */
function makeToolSummaryStatic(row: HTMLElement): void {
  for (const button of row.querySelectorAll<HTMLButtonElement>('button')) {
    const replacement = row.ownerDocument.createElement('span')
    for (const attribute of button.attributes) {
      if (attribute.name === 'class' || attribute.name === 'style' || attribute.name.startsWith('data-')) {
        replacement.setAttribute(attribute.name, attribute.value)
      }
    }
    replacement.append(...button.childNodes)
    button.replaceWith(replacement)
  }
  for (const control of row.querySelectorAll('input, textarea, select, [role="tooltip"]')) {
    control.remove()
  }
  for (const element of [row, ...row.querySelectorAll<HTMLElement>('*')]) {
    element.removeAttribute('aria-expanded')
    element.removeAttribute('data-expandable')
    element.removeAttribute('role')
    element.removeAttribute('tabindex')
  }
}

/**
 * 工具卡片内部可能包含展开面板和终端输出；这里只克隆原生折叠摘要行。
 * 摘要的运行时 class、图标和内容结构会被保留，不依赖写死的 CSS Module 类名。
 */
function cloneToolCallSummary(source: HTMLElement, locale: 'zh' | 'en'): HTMLElement {
  const clone = source.ownerDocument.createElement('div')
  clone.dataset.dshShareMessage = ''
  clone.dataset.dshShareToolCall = ''
  const summaryRows = source.querySelectorAll<HTMLElement>(
    '[data-disclosure-row], [data-sample="bash"]',
  )

  for (const summary of summaryRows) {
    if (!normalizeText(summary.textContent)) continue
    const row = summary.cloneNode(true) as HTMLElement
    row.dataset.dshShareToolSummary = ''
    makeToolSummaryStatic(row)
    clone.append(row)
  }

  if (clone.childElementCount === 0) {
    const fallback = source.ownerDocument.createElement('div')
    fallback.dataset.dshShareToolSummary = ''
    fallback.textContent = locale === 'zh' ? '工具调用' : 'Tool call'
    clone.append(fallback)
  }

  applyStyles(clone, {
    boxSizing: 'border-box',
    margin: '0',
    maxWidth: 'none',
    width: '100%',
  })
  return clone
}

export function cloneShareMessage(
  source: HTMLElement,
  locale: 'zh' | 'en',
  hideReasoning = false,
): HTMLElement {
  if (source.dataset.chatFlowKind === 'tool-call') {
    return cloneToolCallSummary(source, locale)
  }

  const clone = source.cloneNode(true) as HTMLElement
  clone.dataset.dshShareMessage = ''

  // 导出副本需要脱离页面的过程折叠状态。
  if (source.dataset.turnProcessMember === 'true' && clone.getAttribute('hidden') === 'until-found') {
    clone.removeAttribute('hidden')
  }
  clone.removeAttribute('data-turn-process-member')
  clone.removeAttribute('data-turn-process-hidden')
  clone.removeAttribute('data-turn-process-answer')

  if (hideReasoning) {
    for (const reasoning of clone.querySelectorAll<HTMLElement>('[data-turn-process-inline]')) {
      reasoning.remove()
    }
    for (const reasoning of clone.querySelectorAll<HTMLElement>('[data-variant="think"]')) {
      reasoning.remove()
    }
  } else {
    for (const reasoning of clone.querySelectorAll<HTMLElement>('[data-turn-process-inline]')) {
      if (reasoning.getAttribute('hidden') === 'until-found') reasoning.removeAttribute('hidden')
      reasoning.removeAttribute('data-turn-process-inline')
    }
  }

  // 删除 hover 操作区，避免复制、分支和本插件按钮出现在导出结果里。
  for (const hoverRoot of clone.querySelectorAll<HTMLElement>('[data-time-hover-root]')) {
    const last = hoverRoot.lastElementChild
    if (last?.querySelector('button')) last.remove()
  }
  for (const element of clone.querySelectorAll<HTMLElement>(
    'button, input, textarea, select, [data-dsh-share-button], [role="tooltip"]',
  )) {
    element.remove()
  }

  clone.removeAttribute('data-chat-anchor-key')
  clone.removeAttribute('data-chat-flow-key')
  clone.removeAttribute('data-chat-flow-kind')
  applyStyles(clone, {
    boxSizing: 'border-box',
    margin: '0',
    maxWidth: 'none',
    width: '100%',
  })
  return clone
}

/** 归档页丢弃的节点：可执行内容与会自己发起加载或导航的宿主元素。 */
const UNSAFE_TAGS = new Set('script style link meta base iframe object embed frame frameset applet noscript template'.split(' '))
/** 媒体节点无法内联成 data URI，保留盒子去掉来源，归档页因此不会去加载远程媒体。 */
const MEDIA_TAGS = new Set('video audio source track'.split(' '))
/** 插件自己注入的控件不是会话视图的一部分，归档页不放它们。 */
const SELF_UI_NODES = '[data-dsh-share-button], [data-dsh-share-turn-select], [data-dsh-share-selection-footer]'
const UNSAFE_ATTRIBUTE = /^(?:on[a-z-]+|srcdoc|nonce|formaction)$/i
/** 会自己发起导航的引用；图片和视频的来源由归档页的内嵌流程统一接管。 */
const NAVIGATION_ATTRIBUTES = new Set(['href', 'xlink:href', 'action'])

/** 导航只允许片段、相对地址与普通网页地址。 */
function navigable(value: string): boolean {
  const target = value.trim()
  if (!target || target.startsWith('#') || target.startsWith('//')) return true
  if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) return true
  return /^(?:https?|mailto|tel):/i.test(target)
}

/**
 * 归档页用的消息副本：原样保留宿主渲染的类名、`data-plugin` 锚点和内联样式，
 * 只去掉可执行内容、外链引用与插件自己的控件，不重排任何布局。
 */
export function cloneForArchive(source: HTMLElement, options: { hideReasoning?: boolean } = {}): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement
  if (options.hideReasoning) {
    for (const reasoning of clone.querySelectorAll('[data-turn-process-inline], [data-variant="think"]')) {
      reasoning.remove()
    }
  }
  for (const control of clone.querySelectorAll(SELF_UI_NODES)) control.remove()
  for (const element of [clone, ...clone.querySelectorAll<HTMLElement>('*')]) {
    if (UNSAFE_TAGS.has(element.localName)) {
      element.remove()
      continue
    }
    if (MEDIA_TAGS.has(element.localName)) {
      for (const name of ['src', 'srcset', 'poster', 'data']) element.removeAttribute(name)
      continue
    }
    // 归档页是「全部展开」的冻结态：宿主折叠的过程分组与搜索命中在静态页里没有入口再打开。
    if (element.hasAttribute('hidden')) element.removeAttribute('hidden')
    // 过程成员的折叠标记同样不成立：静态页里这些成员就是全部展开的。
    element.removeAttribute('data-turn-process-hidden')
    for (const name of element.getAttributeNames()) {
      // 选择模式留在节点上的标记和宿主的行内事件都不属于归档页。
      // 多分辨率候选无法内联，只保留已经内联好的单张图。
      if (UNSAFE_ATTRIBUTE.test(name) || name.startsWith('data-dsh-share') || name === 'contenteditable'
        || name === 'srcset' || name === 'imagesrcset') {
        element.removeAttribute(name)
        continue
      }
      if (NAVIGATION_ATTRIBUTES.has(name) && !navigable(element.getAttribute(name) ?? '')) {
        element.removeAttribute(name)
      }
    }
  }
  return clone
}

/** 与 HTML 和 Markdown 导出共用的回答过程过滤规则。 */
export function visibleAssistantElements(
  elements: readonly HTMLElement[],
  hideProcess: boolean,
): HTMLElement[] {
  if (!hideProcess) return [...elements]

  const assistantSteps = elements.filter(element =>
    element.dataset.chatFlowKind === 'assistant-step' && element.dataset.chatGroupPart !== 'reasoning',
  )
  const explicitAnswers = assistantSteps.filter(element => element.dataset.turnProcessAnswer === 'true')
  if (explicitAnswers.length > 0) return explicitAnswers

  const hasTurnProcessMembers = elements.some(element => element.dataset.turnProcessMember === 'true')
  if (hasTurnProcessMembers) {
    const answers = assistantSteps.filter(element => element.dataset.turnProcessMember !== 'true')
    if (answers.length > 0) return answers
  }

  // 未折叠的视图没有过程成员标记，以最后一个回答座位为准。
  return assistantSteps.slice(-1)
}
