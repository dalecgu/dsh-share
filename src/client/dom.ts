export const TURN_TAIL_SELECTOR = '[data-turn-tail]'
export const TURN_FLOW_SELECTOR = '[data-chat-flow-kind="turn-tail"]'
/** 宿主给每个轮次座位都标了所属轮次；操作行被装到 turn-tail 之外时靠它定位本轮。 */
export const TURN_ROW_SELECTOR = '[data-chat-turn]'
/** 宿主把长代码、长输出与搜索结果的中段收在折叠控件后面。 */
export const FOLD_CARD_SELECTOR = '[data-read], [data-terminal], [data-search], [data-diff]'
/** 折叠控件用 aria-expanded 表达展开状态，不依赖任何语言的按钮文案。 */
export const FOLD_TOGGLE_SELECTOR = 'button[aria-expanded]'
/** 受视口门控高亮的块：读文件卡片与围栏代码块的内容容器。 */
export const HIGHLIGHT_BLOCK_SELECTOR = '[data-read], [data-code-block-content]'

/**
 * 一轮的输入座位：人工提问、轮内补充，以及通知与续跑唤起这一轮的触发记录。
 * 后两种轮次没有 user 座位，只按 user 判定会把整轮判成不可用。
 */
const PROMPT_KINDS = new Set(['user', 'steering', 'turn-trigger'])
const ANSWER_KINDS = new Set(['assistant-step', 'tool-call'])

export interface TurnContent {
  prompts: HTMLElement[]
  answers: HTMLElement[]
  tail: HTMLElement
}

export interface RenderedTurn {
  content: TurnContent
  turn: number
}

/** 座位上的轮次号；缺属性或不是数字时视为未标注，不用 NaN 参与比较。 */
function turnAttribute(element: HTMLElement, name: 'chatTurn' | 'turnTail'): number | undefined {
  const raw = element.dataset[name]
  if (raw === undefined || raw === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

/** 立即克隆消息节点，后续滚动卸载原 DOM 也不会影响导出。 */
export function snapshotElements(elements: readonly HTMLElement[]): HTMLElement[] {
  return elements.map(element => {
    const snapshot = element.cloneNode(true) as HTMLElement
    return snapshot
  })
}

/**
 * 在用户勾选一轮的提问或回答时立即保存消息节点，避免后续滚动加载或视图切换影响导出内容。
 * tail 保留原节点引用，只用于判断会话顺序；真正渲染的问答均使用脱离页面的副本。
 */
export function snapshotTurnContent(content: TurnContent): TurnContent {
  return {
    prompts: snapshotElements(content.prompts),
    answers: snapshotElements(content.answers),
    tail: content.tail,
  }
}

/**
 * 这里集中保存当前 DSH 页面结构的假设，方便上游 DOM 调整后只改一个地方。
 * 从 turn-tail 向前回溯本轮的座位，展开过程分组中的消息节点并保留原始顺序。
 *
 * 一轮不一定是「user + 回答」：通知或续跑唤起的轮次开头是 turn-trigger，轮内补充是 steering，
 * 分页卸载过提问的轮次可能只剩回答。所以只要本轮还有座位就返回，prompts 允许为空，
 * answers 也允许为空；调用方按导出需要各自判定。
 */
export function findTurnContent(tail: HTMLElement): TurnContent | undefined {
  // turn-tail 座位就是回溯起点；页面结构缺这层包装时退回到节点本身。
  const start = tail.closest<HTMLElement>(TURN_FLOW_SELECTOR) ?? tail
  const turn = turnAttribute(tail, 'turnTail')
  const prompts: HTMLElement[] = []
  const answers: HTMLElement[] = []
  let sibling = start.previousElementSibling

  while (sibling instanceof HTMLElement) {
    // 座位自带轮次号：越过它就走进上一轮了，这里才是权威边界。
    const siblingTurn = turnAttribute(sibling, 'chatTurn')
    if (siblingTurn !== undefined && turn !== undefined && siblingTurn !== turn) break
    const kind = sibling.dataset.chatFlowKind

    if (kind === 'turn-tail') {
      break
    } else if (kind !== undefined && ANSWER_KINDS.has(kind)) {
      answers.unshift(sibling)
    } else if (sibling.hasAttribute('data-step-process')) {
      const members = sibling.querySelectorAll<HTMLElement>(
        '[data-step-process-content] > [data-chat-flow-kind]',
      )
      answers.unshift(...[...members].filter(member => ANSWER_KINDS.has(member.dataset.chatFlowKind ?? '')))
    } else if (kind !== undefined && PROMPT_KINDS.has(kind)) {
      prompts.unshift(sibling)
      // user 与 turn-trigger 是本轮的第一个输入，收到它就到头了；steering 可能出现在轮中，继续回溯。
      if (kind !== 'steering') break
    }

    sibling = sibling.previousElementSibling
  }

  if (prompts.length === 0 && answers.length === 0) return undefined
  return { prompts, answers, tail }
}

/** 页面里这一轮的 turn-tail 座位；已经被宿主卸载时返回 undefined。 */
export function findTurnTail(root: ParentNode, turn: number): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>(TURN_TAIL_SELECTOR)]
    .find(tail => turnAttribute(tail, 'turnTail') === turn)
}

/** 按轮次号取这一轮的座位内容，用于进入选择模式时按当前 DOM 现算。 */
export function findTurnContentForTurn(root: ParentNode, turn: number): TurnContent | undefined {
  const tail = findTurnTail(root, turn)
  return tail === undefined ? undefined : findTurnContent(tail)
}

/**
 * 单轮入口按钮所属的轮次。宿主把操作行装成 turn-tail 的子节点时第一跳就够；
 * 装到 turn-tail 之外（slot 挪位、独立操作行）时退回按钮所在轮次座位上的轮次号。
 */
export function findActionTurn(action: HTMLElement): number | undefined {
  const tail = action.closest<HTMLElement>(TURN_TAIL_SELECTOR)
  const fromTail = tail === null ? undefined : turnAttribute(tail, 'turnTail')
  if (fromTail !== undefined) return fromTail
  const row = action.closest<HTMLElement>(TURN_ROW_SELECTOR)
  return row === null ? undefined : turnAttribute(row, 'chatTurn')
}

/** 从官方 assistant-actions 插槽渲染的按钮定位并收集当前轮内容。 */
export function findTurnContentFromAction(action: HTMLElement): TurnContent | undefined {
  const own = action.closest<HTMLElement>(TURN_TAIL_SELECTOR)
  if (own !== null) return findTurnContent(own)
  const turn = findActionTurn(action)
  if (turn === undefined) return undefined
  const scope = action.closest<HTMLElement>('[data-conversation-scroll]') ?? action.ownerDocument
  return findTurnContentForTurn(scope, turn)
}

/** 收集当前会话页面中已经渲染并完成的轮次，按 DSH 原始 turn 排序。 */
export function findRenderedTurns(root: ParentNode): RenderedTurn[] {
  return [...root.querySelectorAll<HTMLElement>(TURN_TAIL_SELECTOR)]
    .map((tail): RenderedTurn | undefined => {
      const turn = turnAttribute(tail, 'turnTail')
      if (turn === undefined) return undefined
      const content = findTurnContent(tail)
      return content ? { content, turn } : undefined
    })
    .filter((item): item is RenderedTurn => item !== undefined)
    .sort((left, right) => left.turn - right.turn)
}
