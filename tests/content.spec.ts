// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import {
  selectedPartsToShareMessages,
  selectionKinds,
  selectionPartId,
  type SelectedPart,
  type ShareSelectionKind,
} from '../src/client/content.ts'
import type { TurnContent } from '../src/client/dom.ts'

function content(turn: number): TurnContent {
  const prompt = document.createElement('div')
  prompt.textContent = `问题 ${turn}`
  const answer = document.createElement('div')
  answer.textContent = `回答 ${turn}`
  return { prompts: [prompt], answers: [answer], tail: document.createElement('div') }
}

function selected(turn: number, kind: ShareSelectionKind): SelectedPart {
  return {
    content: content(turn),
    id: selectionPartId(turn, kind),
    kind,
    turn,
  }
}

describe('问答内容选择排序', () => {
  it('忽略点击顺序，按轮次与提问/回答输出并计算不连续间隔', () => {
    const messages = selectedPartsToShareMessages([
      selected(4, 'answer'),
      selected(1, 'answer'),
      selected(4, 'question'),
      selected(1, 'question'),
    ])

    expect(messages.map(message => message.order)).toEqual([2, 3, 8, 9])
    expect(messages.map(message => message.omittedBefore)).toEqual([0, 0, 2, 0])
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(messages.map(message => message.elements[0]?.textContent)).toEqual([
      '问题 1', '回答 1', '问题 4', '回答 4',
    ])
  })

  it('只选提问或只选回答时只输出对应的一条消息', () => {
    const answerOnly = selectedPartsToShareMessages([selected(2, 'answer')])
    expect(answerOnly).toMatchObject([{ role: 'assistant', turn: 2, order: 5, omittedBefore: 0 }])
    expect(answerOnly[0]?.elements[0]?.textContent).toBe('回答 2')

    const questionOnly = selectedPartsToShareMessages([selected(2, 'question')])
    expect(questionOnly).toMatchObject([{ role: 'user', turn: 2, order: 4, omittedBefore: 0 }])
    expect(questionOnly[0]?.elements[0]?.textContent).toBe('问题 2')
  })

  it('单侧选择跨轮次时按所选轮次计算省略数量', () => {
    const messages = selectedPartsToShareMessages([
      selected(1, 'answer'),
      selected(3, 'answer'),
    ])
    expect(messages.map(message => message.omittedBefore)).toEqual([0, 1])
    expect(messages.map(message => message.role)).toEqual(['assistant', 'assistant'])
  })

  it('只列出这一轮实际存在的可选内容', () => {
    const prompt = document.createElement('div')
    const answer = document.createElement('div')
    const tail = document.createElement('div')
    expect(selectionKinds({ prompts: [prompt], answers: [], tail })).toEqual(['question'])
    expect(selectionKinds({ prompts: [], answers: [answer], tail })).toEqual(['answer'])
    expect(selectionKinds({ prompts: [prompt], answers: [answer], tail })).toEqual(['question', 'answer'])
  })
})
