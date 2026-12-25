import type { TurnContent } from './dom.ts'

export type ShareMessageRole = 'user' | 'assistant'
export type ShareSelectionKind = 'question' | 'answer'

/** 一条进入图片和 Markdown 导出器的稳定消息。 */
export interface ShareMessage {
  elements: HTMLElement[]
  /** 与上一组所选问答之间省略的完整问答数量。 */
  omittedBefore: number
  /** 在当前会话消息中的稳定顺序。 */
  order: number
  role: ShareMessageRole
  turn: number
}

/** 选择模式保存的一条内容：提问或回答单独选中，互不联动。 */
export interface SelectedPart {
  content: TurnContent
  id: string
  kind: ShareSelectionKind
  turn: number
}

const KIND_ORDER: Readonly<Record<ShareSelectionKind, number>> = { answer: 1, question: 0 }

/** 一条可选内容的稳定标识，与选择快照里的 id 一致。 */
export function selectionPartId(turn: number | string, kind: ShareSelectionKind): string {
  return `${turn}:${kind}`
}

/** 这一轮实际存在的可选内容：分页卸载过提问的轮次只剩回答，流式中的轮次可能只有提问。 */
export function selectionKinds(content: TurnContent): ShareSelectionKind[] {
  const kinds: ShareSelectionKind[] = []
  if (content.prompts.length > 0) kinds.push('question')
  if (content.answers.length > 0) kinds.push('answer')
  return kinds
}

/** 始终按会话顺序输出；同一轮先提问后回答，每条单独选中的内容各成一条消息。 */
export function selectedPartsToShareMessages(selected: Iterable<SelectedPart>): ShareMessage[] {
  const ordered = [...selected].sort((left, right) =>
    left.turn - right.turn || KIND_ORDER[left.kind] - KIND_ORDER[right.kind])
  let previousTurn: number | undefined
  return ordered.map((part) => {
    const role: ShareMessageRole = part.kind === 'question' ? 'user' : 'assistant'
    const omittedBefore = previousTurn === undefined || previousTurn === part.turn
      ? 0
      : Math.max(0, part.turn - previousTurn - 1)
    previousTurn = part.turn
    return {
      elements: role === 'user' ? part.content.prompts : part.content.answers,
      omittedBefore,
      order: part.turn * 2 + KIND_ORDER[part.kind],
      role,
      turn: part.turn,
    }
  })
}
