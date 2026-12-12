// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findActionTurn,
  findTurnContent,
  findTurnContentFromAction,
  findTurnContentForTurn,
} from '../src/client/dom.ts'
import { visibleAssistantElements, cloneShareMessage } from '../src/client/message.ts'
import {
  hydrateHistory,
  normalizeArchiveState,
  ShareNormalizeError,
  type ShareHistory,
} from '../src/client/normalize.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

function renderFixture(): HTMLElement {
  document.body.innerHTML = `
    <div data-chat-flow-kind="turn-tail"><div data-turn-tail="old"><div><button></button></div></div></div>
    <div data-chat-flow-kind="user" id="user"><div>问题</div></div>
    <div data-chat-flow-kind="assistant-step" id="answer-1"><div>回答一</div></div>
    <div data-chat-flow-kind="tool-call" id="tool-call"><div>工具调用</div></div>
    <div data-chat-flow-kind="steering" id="steering"><div>补充问题</div></div>
    <div data-chat-flow-kind="assistant-step" id="answer-2"><div>回答二</div></div>
    <div data-chat-flow-kind="turn-tail"><div data-turn-tail="current"><div class="actions"><button></button></div></div></div>`
  return document.querySelector('[data-turn-tail="current"]') as HTMLElement
}

describe('DSH 对话 DOM 适配', () => {
  it.each(['compact', 'standard', 'detailed', 'verbose'])('收集 %s 视图中的嵌套过程与独立回答，不重复导出', mode => {
    document.body.innerHTML = `
      <div data-chat-flow-kind="user" id="user">问题</div>
      <div data-step-process data-chat-group-key="process" hidden="until-found">
        <button>过程摘要，不属于消息</button>
        <div data-step-process-body hidden="until-found"><div data-step-process-content data-chat-flow>
          <div data-chat-flow-kind="assistant-step" data-chat-group-part="reasoning" id="reasoning"><div data-variant="think">思考</div></div>
          <div data-chat-flow-kind="tool-call" id="tool"><div data-disclosure-row>工具摘要</div></div>
        </div></div>
      </div>
      <div data-chat-flow-kind="assistant-step" data-chat-group-part="response" id="response">最终回答</div>
      <div data-chat-flow-kind="turn-tail"><div data-turn-tail="1"><button>分享</button></div></div>`
    if (mode === 'compact') {
      document.querySelector<HTMLElement>('#reasoning')!.dataset.turnProcessMember = 'true'
      document.querySelector<HTMLElement>('#response')!.dataset.turnProcessAnswer = 'true'
    }
    const tail = document.querySelector<HTMLElement>('[data-turn-tail]')!
    const content = findTurnContent(tail)!
    expect(content.answers.map(item => item.id)).toEqual(['reasoning', 'tool', 'response'])
    expect(visibleAssistantElements(content.answers, true).map(item => item.id)).toEqual(['response'])
    const text = content.answers.map(item => cloneShareMessage(item, 'zh').textContent).join(' ')
    expect(text).toBe('思考 工具摘要 最终回答')
  })

  it('回溯并收集本轮提问、steering、回答和工具调用', () => {
    const content = findTurnContent(renderFixture())

    expect(content?.prompts.map((item) => item.id)).toEqual(['user', 'steering'])
    expect(content?.answers.map((item) => item.id)).toEqual(['answer-1', 'tool-call', 'answer-2'])
  })

  it('从官方操作插槽中的按钮找到当前轮内容', () => {
    const tail = renderFixture()
    const action = document.createElement('button')
    tail.querySelector('.actions')?.append(action)

    const content = findTurnContentFromAction(action)
    expect(content?.tail).toBe(tail)
    expect(content?.answers.map(item => item.id)).toEqual(['answer-1', 'tool-call', 'answer-2'])
  })

  it('通知唤起的轮次以 turn-trigger 作为提问座位', () => {
    document.body.innerHTML = `
      <div data-chat-flow-kind="user" data-chat-turn="1" id="previous-user">上一轮问题</div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="1" id="previous-answer">上一轮回答</div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="1"><div data-turn-tail="1"></div></div>
      <div data-chat-flow-kind="turn-trigger" data-chat-turn="2" id="trigger">子代理完成</div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="2" id="answer">本轮回答</div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2"><div data-turn-tail="2"></div></div>`

    const content = findTurnContent(document.querySelector<HTMLElement>('[data-turn-tail="2"]') as HTMLElement)

    expect(content?.prompts.map(item => item.id)).toEqual(['trigger'])
    expect(content?.answers.map(item => item.id)).toEqual(['answer'])
  })

  it('只剩回答的轮次仍返回内容，提问座位允许为空', () => {
    document.body.innerHTML = `
      <div data-chat-flow-kind="user" data-chat-turn="1" id="previous-user">上一轮问题</div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="1"><div data-turn-tail="1"></div></div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="2" id="answer">本轮回答</div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2"><div data-turn-tail="2"></div></div>`

    const content = findTurnContent(document.querySelector<HTMLElement>('[data-turn-tail="2"]') as HTMLElement)

    expect(content?.prompts).toEqual([])
    expect(content?.answers.map(item => item.id)).toEqual(['answer'])
  })

  it('座位上的轮次号能止住回溯，不把上一轮回答算进本轮', () => {
    // 上一轮的 turn-tail 还没渲染出来时，只有座位轮次号能证明边界。
    document.body.innerHTML = `
      <div data-chat-flow-kind="user" data-chat-turn="1" id="previous-user">上一轮问题</div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="1" id="previous-answer">上一轮回答</div>
      <div data-chat-flow-kind="turn-trigger" data-chat-turn="2" id="trigger">通知唤起</div>
      <div data-chat-flow-kind="assistant-step" data-chat-turn="2" id="answer">本轮回答</div>
      <div data-chat-flow-kind="turn-tail" data-chat-turn="2"><div data-turn-tail="2"></div></div>`

    const content = findTurnContent(document.querySelector<HTMLElement>('[data-turn-tail="2"]') as HTMLElement)

    expect(content?.prompts.map(item => item.id)).toEqual(['trigger'])
    expect(content?.answers.map(item => item.id)).toEqual(['answer'])
  })

  it('按钮被装到 turn-tail 之外时按轮次座位定位本轮', () => {
    document.body.innerHTML = `
      <div data-conversation-scroll>
        <div data-chat-flow-kind="user" data-chat-turn="2" id="user"><div>问题</div></div>
        <div data-chat-flow-kind="assistant-step" data-chat-turn="2" id="answer"><div>回答</div></div>
        <div data-chat-flow-kind="turn-tail" data-chat-turn="2"><div data-turn-tail="2"></div></div>
        <div data-chat-turn="2" data-actions-row><button id="share"></button></div>
      </div>`

    const action = document.querySelector<HTMLElement>('#share') as HTMLElement
    expect(findActionTurn(action)).toBe(2)
    const content = findTurnContentFromAction(action)
    expect(content?.prompts.map(item => item.id)).toEqual(['user'])
    expect(content?.answers.map(item => item.id)).toEqual(['answer'])
    expect(findTurnContentForTurn(action.closest('[data-conversation-scroll]') as HTMLElement, 2)?.tail)
      .toBe(content?.tail)
  })

  it('按钮不属于任何轮次座位时定位失败而不是猜一个', () => {
    document.body.innerHTML = '<button id="loose"></button>'
    const action = document.querySelector<HTMLElement>('#loose') as HTMLElement

    expect(findActionTurn(action)).toBeUndefined()
    expect(findTurnContentFromAction(action)).toBeUndefined()
  })
})

/**
 * 宿主折叠块的等价模型：点开后在话题与折叠控件之间插入中段行，
 * 收起时再移除并把 aria-expanded 置回 false（与 ReadBlock/TerminalBlock 的可逆切换一致）。
 */
function foldableCard(markup: string): HTMLElement {
  const card = document.createElement('div')
  card.innerHTML = markup
  const toggle = card.querySelector('button') as HTMLButtonElement
  const middle = document.createElement('p')
  middle.dataset.middle = ''
  middle.textContent = '折叠中段'
  toggle.addEventListener('click', () => {
    const expanded = toggle.getAttribute('aria-expanded') === 'true'
    toggle.setAttribute('aria-expanded', String(!expanded))
    if (expanded) middle.remove()
    else toggle.after(middle)
  })
  return card
}

function archiveScope(): { roots: HTMLElement[], scroll: HTMLElement } {
  const scroll = document.createElement('div')
  scroll.dataset.conversationScroll = ''
  const root = document.createElement('div')
  root.dataset.chatFlowKind = 'assistant-step'
  scroll.append(root)
  document.body.append(scroll)
  return { roots: [root], scroll }
}

describe('归档采集前的状态归一', () => {
  it('展开折叠中段，采集后按当前状态还原而不是无脑反向点一次', async () => {
    const { roots, scroll } = archiveScope()
    roots[0]!.append(
      // 已经上色的卡片：归一不必再等宿主，只负责展开中段。
      foldableCard('<div data-read><button type="button" aria-expanded="false">展开 12 行</button><pre><span style="color:#111">首行</span></pre></div>'),
      foldableCard('<div data-terminal><button type="button" aria-expanded="false">展开 12 行</button><pre><span style="color:#111">输出</span></pre></div>'),
    )
    const toggles = [...document.querySelectorAll<HTMLButtonElement>('[data-read] button, [data-terminal] button')]
    expect([...document.querySelectorAll('[data-middle]')]).toHaveLength(0)
    scroll.scrollTop = 128

    const normalization = await normalizeArchiveState({
      roots,
      scroll,
      settle: async () => undefined,
    })

    // 采集看到的 DOM 是完整内容，不是当前屏幕状态。
    expect(toggles.map(toggle => toggle.getAttribute('aria-expanded'))).toEqual(['true', 'true'])
    expect([...document.querySelectorAll('[data-middle]')]).toHaveLength(2)

    // 用户在采集后自己收起了一块：还原不能把它重新展开。
    toggles[1]!.click()
    normalization.restore()
    expect(toggles.map(toggle => toggle.getAttribute('aria-expanded'))).toEqual(['false', 'false'])
    expect([...document.querySelectorAll('[data-middle]')]).toHaveLength(0)
    expect(scroll.scrollTop).toBe(128)
  })

  it('只点开代码卡片里的折叠控件，不碰同一轮里的其他展开控件', async () => {
    const { roots, scroll } = archiveScope()
    roots[0]!.innerHTML = `
      <div data-disclosure-row><button type="button" aria-expanded="false">工具调用详情</button></div>
      <div data-read><button type="button" aria-expanded="false">展开 12 行</button><pre><span style="color:#111">首行</span></pre></div>`
    const disclosure = document.querySelector<HTMLButtonElement>('[data-disclosure-row] button')!

    const normalization = await normalizeArchiveState({ roots, scroll, settle: async () => undefined })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    normalization.restore()
  })

  it('把未高亮的代码送进视口并等宿主提交高亮，界面上色后不再等待', async () => {
    const { roots, scroll } = archiveScope()
    roots[0]!.innerHTML = '<div data-code-block-content><pre><code>const a = 1</code></pre></div>'
    const content = document.querySelector<HTMLElement>('[data-code-block-content]')!
    const settle = vi.fn(async () => {
      // 宿主在进入视口后的那一帧才生成高亮 DOM，这里用一次提交模拟它。
      if (content.querySelector('pre') === null) return
      const highlighted = document.createElement('div')
      highlighted.innerHTML = '<pre><span style="color:#c00">const</span> a = 1</pre>'
      content.replaceChildren(highlighted)
    })

    const normalization = await normalizeArchiveState({ roots, scroll, settle })
    // 宿主没有提交高亮之前不能采集：这里等到它上色为止。
    expect(settle).toHaveBeenCalledOnce()
    expect(content.querySelector('span[style]')).not.toBeNull()
    normalization.restore()
  })

  it('语言没有语法、宿主给不出高亮时不让导出失败', async () => {
    const { roots, scroll } = archiveScope()
    roots[0]!.innerHTML = '<div data-read><pre>纯文本</pre></div>'
    const normalization = await normalizeArchiveState({
      roots,
      scroll,
      settle: async () => undefined,
    })
    // 内容本身是完整的纯文本，归档页照旧可用。
    expect(document.querySelector('[data-read] pre')?.textContent).toBe('纯文本')
    normalization.restore()
  })

  it('取消信号在下一次等待前结束归一，并还原已展开的折叠', async () => {
    const { roots, scroll } = archiveScope()
    roots[0]!.append(foldableCard('<div data-read><button type="button" aria-expanded="false">展开</button><pre><span style="color:#111">首行</span></pre></div>'))
    roots[0]!.insertAdjacentHTML('beforeend', '<div data-read><pre>纯文本</pre></div>')
    const abort = new AbortController()
    abort.abort()

    await expect(normalizeArchiveState({ roots, scroll, settle: async () => undefined, signal: abort.signal }))
      .rejects.toBeInstanceOf(ShareNormalizeError)
    expect(document.querySelector<HTMLElement>('[data-read] button')?.getAttribute('aria-expanded')).toBe('false')
  })
})

/** 一页历史落地才增加轮次的宿主模型。 */
function pageableColumn(): {
  append(turn: number): void
  renderedTurns(): number
  scroll: HTMLElement
} {
  const scroll = document.createElement('div')
  scroll.dataset.conversationScroll = ''
  document.body.append(scroll)
  return {
    append: (turn) => {
      const row = document.createElement('div')
      row.dataset.chatFlowKind = 'turn-tail'
      row.innerHTML = `<div data-turn-tail="${turn}"></div>`
      scroll.prepend(row)
    },
    renderedTurns: () => scroll.querySelectorAll('[data-turn-tail]').length,
    scroll,
  }
}

describe('归档前补载更早的对话', () => {
  it('逐页推进到会话开头，并按页报告进度', async () => {
    const column = pageableColumn()
    column.append(9)
    let pages = 0
    const history: ShareHistory = {
      failed: () => false,
      hasMore: () => pages < 2,
      // 页面在加载返回之后才提交，先落地再返回会掩盖"没有等到页面"的情况。
      loadOlder: async () => {
        pages += 1
        setTimeout(() => { column.append(pages) }, 0)
      },
    }
    const progress: number[] = []

    const loaded = await hydrateHistory(history, {
      renderedTurns: column.renderedTurns,
      settle: () => new Promise(resolve => setTimeout(resolve, 5)),
      onProgress: page => progress.push(page),
    })

    expect(loaded).toBe(2)
    expect(progress).toEqual([1, 2])
    expect(column.renderedTurns()).toBe(3)
  })

  it('宿主报告失败时退避重试，最终抛出带重试次数的失败', async () => {
    const column = pageableColumn()
    column.append(9)
    const loadOlder = vi.fn(async () => undefined)
    const history: ShareHistory = { failed: () => true, hasMore: () => true, loadOlder }

    const pending = hydrateHistory(history, {
      renderedTurns: column.renderedTurns,
      settle: async () => undefined,
    })
    await expect(pending).rejects.toMatchObject({ name: 'ShareNormalizeError', stage: 'history', attempts: 3 })
    await expect(pending).rejects.toThrow(/已重试 3 次/)
    expect(loadOlder).toHaveBeenCalledTimes(3)
  })

  it('偶发失败的下一页在重试后继续推进', async () => {
    const column = pageableColumn()
    column.append(9)
    let attempts = 0
    const history: ShareHistory = {
      failed: () => false,
      hasMore: () => column.renderedTurns() < 2,
      loadOlder: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('ECONNRESET')
        column.append(attempts)
      },
    }

    const loaded = await hydrateHistory(history, {
      renderedTurns: column.renderedTurns,
      settle: async () => undefined,
    })
    expect(loaded).toBe(1)
    expect(attempts).toBe(2)
  })

  it('加载请求被取消时立刻结束，不产出部分结果', async () => {
    const column = pageableColumn()
    column.append(9)
    const abort = new AbortController()
    abort.abort()
    await expect(hydrateHistory({ failed: () => false, hasMore: () => true, loadOlder: async () => undefined }, {
      renderedTurns: column.renderedTurns,
      settle: async () => undefined,
      signal: abort.signal,
    })).rejects.toMatchObject({ name: 'ShareNormalizeError' })
  })
})
