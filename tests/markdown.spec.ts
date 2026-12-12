// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createShareMarkdown } from '../src/client/markdown.ts'
import {
  createShareMarkdownFromTranscript,
  fetchTranscript,
  ShareTranscriptError,
  type TranscriptTurn,
} from '../src/client/transcript.ts'
import { formatTurnList, parseTurnList } from '../src/client/host-route.ts'
import { applyShareHost } from '../src/host.ts'
import type { ShareMessage } from '../src/client/content.ts'
import type { ShareSettings } from '../src/client/settings.ts'

const SHOW_PROCESS: ShareSettings = { hideProcess: false }
const HIDE_PROCESS: ShareSettings = { hideProcess: true }

function turn(
  value: number,
  role: TranscriptTurn['role'],
  text: string,
  omittedBefore = 0,
): TranscriptTurn {
  return { omittedBefore, role, text, turn: value }
}

describe('Markdown 原文导出', () => {
  it('按问答组写入 session log 原文，不做二次转义或格式重建', () => {
    const markdown = createShareMarkdownFromTranscript([
      turn(1, 'user', '问题一\n\n- 列表项\n\n```ts\nconst a = 1\n```'),
      turn(1, 'assistant', '## 小标题\n\n**粗体** 与 *斜体*\n\n<div>原文标签</div>'),
      turn(2, 'user', '第二个问题', 0),
      turn(2, 'assistant', '第二个回答'),
    ], 'zh', SHOW_PROCESS)

    expect(markdown).toBe([
      '# 对话分享',
      '',
      '## 用户',
      '',
      '问题一',
      '',
      '- 列表项',
      '',
      '```ts',
      'const a = 1',
      '```',
      '',
      '---',
      '',
      '## DeepSeek',
      '',
      '## 小标题',
      '',
      '**粗体** 与 *斜体*',
      '',
      '<div>原文标签</div>',
      '',
      '---',
      '',
      '## 用户',
      '',
      '第二个问题',
      '',
      '---',
      '',
      '## DeepSeek',
      '',
      '第二个回答',
      '',
    ].join('\n'))
    // 原文照抄：粗体、斜体与 HTML 标签都保持原样，列表符号不重新生成。
    expect(markdown).toContain('**粗体** 与 *斜体*')
    expect(markdown).toContain('<div>原文标签</div>')
    expect(markdown.match(/^- 列表项$/gmu)).toHaveLength(1)
    expect(markdown.match(/## 用户/gu)).toHaveLength(2)
    expect(markdown.match(/## DeepSeek/gu)).toHaveLength(2)
    // 末尾只有一个换行。
    expect(markdown.endsWith('\n')).toBe(true)
    expect(markdown.endsWith('\n\n')).toBe(false)
  })

  it('在不连续选择处插入省略提示，并给提示补上分隔线', () => {
    const markdown = createShareMarkdownFromTranscript([
      turn(1, 'user', '第一问'),
      turn(1, 'assistant', '第一答'),
      turn(4, 'user', '第四问', 2),
      turn(4, 'assistant', '第四答'),
    ], 'zh', SHOW_PROCESS)

    expect(markdown).toContain('> 中间省略 2 组对话')
    expect(markdown.indexOf('中间省略')).toBeGreaterThan(markdown.indexOf('第一答'))
    expect(markdown.indexOf('中间省略')).toBeLessThan(markdown.indexOf('第四问'))
    expect(markdown).toContain('第一答\n\n---\n\n> 中间省略 2 组对话\n\n---\n\n## 用户')
    expect(markdown.match(/中间省略/gu)).toHaveLength(1)
  })

  it('英文导出使用英文骨架与单复数正确的省略提示', () => {
    const single = createShareMarkdownFromTranscript([
      turn(1, 'user', 'Q1'),
      turn(1, 'assistant', 'A1'),
      turn(3, 'user', 'Q3', 1),
      turn(3, 'assistant', 'A3'),
    ], 'en', HIDE_PROCESS)
    const multiple = createShareMarkdownFromTranscript([
      turn(1, 'user', 'Q1'),
      turn(5, 'user', 'Q5', 3),
    ], 'en', HIDE_PROCESS)

    expect(single).toContain('# Shared conversation')
    expect(single).toContain('## User')
    expect(single).toContain('## DeepSeek')
    expect(single).toContain('> 1 conversation group was omitted')
    expect(single).not.toContain('## 用户')
    expect(multiple).toContain('> 3 conversation groups were omitted')
  })

  it('不展示过程时只保留该轮最后一段回答，展示过程时保留全部回答段落', () => {
    const turns = [
      turn(1, 'user', '提问'),
      turn(1, 'assistant', '中间回答'),
      turn(1, 'assistant', '最终回答'),
    ]

    const hidden = createShareMarkdownFromTranscript(turns, 'zh', HIDE_PROCESS)
    const shown = createShareMarkdownFromTranscript(turns, 'zh', SHOW_PROCESS)

    expect(hidden).toContain('最终回答')
    expect(hidden).not.toContain('中间回答')
    expect(hidden.match(/## DeepSeek/gu)).toHaveLength(1)
    expect(shown).toContain('中间回答\n\n最终回答')
    expect(shown.indexOf('中间回答')).toBeLessThan(shown.indexOf('最终回答'))
    expect(shown.match(/## DeepSeek/gu)).toHaveLength(1)
  })

  it('展开过程时按会话顺序渲染思考引用块与工具摘要行', () => {
    const markdown = createShareMarkdownFromTranscript([
      turn(1, 'user', '帮我看看'),
      {
        omittedBefore: 0,
        reasoning: ['先读代码\n再改'],
        role: 'assistant',
        text: '第一段回答',
        tools: ['Bash · pnpm test'],
        turn: 1,
      },
      { omittedBefore: 0, role: 'assistant', text: '', tools: ['Bash · pnpm build'], turn: 1 },
      turn(1, 'assistant', '最终回答', 0),
    ], 'zh', SHOW_PROCESS)

    expect(markdown).toContain('> 先读代码\n> 再改')
    expect(markdown).toContain('> Bash · pnpm test')
    expect(markdown).toContain('> Bash · pnpm build')
    expect(markdown.indexOf('先读代码')).toBeLessThan(markdown.indexOf('第一段回答'))
    expect(markdown.indexOf('第一段回答')).toBeLessThan(markdown.indexOf('Bash · pnpm test'))
    expect(markdown.indexOf('Bash · pnpm test')).toBeLessThan(markdown.indexOf('最终回答'))
    // 同一轮仍然只有一个角色标题。
    expect(markdown.match(/## DeepSeek/gu)).toHaveLength(1)
  })

  it('不展示过程时思考与工具调用都不出现', () => {
    const markdown = createShareMarkdownFromTranscript([
      turn(1, 'user', '提问'),
      { omittedBefore: 0, reasoning: ['思考原文'], role: 'assistant', text: '中间回答', tools: ['Bash · pnpm test'], turn: 1 },
      { omittedBefore: 0, role: 'assistant', text: '最终回答', tools: ['Read · src/a.ts'], turn: 1 },
    ], 'zh', HIDE_PROCESS)

    expect(markdown).toContain('最终回答')
    expect(markdown).not.toContain('思考原文')
    expect(markdown).not.toContain('中间回答')
    expect(markdown).not.toContain('> Bash')
    expect(markdown).not.toContain('Read')
  })

  it('思考引用块保留内部空行，不产生空引用以外的格式变化', () => {
    const markdown = createShareMarkdownFromTranscript([
      { omittedBefore: 0, reasoning: ['第一行\n\n第三行'], role: 'assistant', text: '回答', turn: 1 },
    ], 'zh', SHOW_PROCESS)

    expect(markdown).toContain('> 第一行\n>\n> 第三行')
    expect(markdown).toContain('## DeepSeek')
  })

  it('没有可导出内容时返回空串', () => {
    expect(createShareMarkdownFromTranscript([], 'zh', SHOW_PROCESS)).toBe('')
    expect(createShareMarkdownFromTranscript([
      turn(1, 'user', '   \n\n'),
      turn(1, 'assistant', '\n  \n'),
    ], 'zh', SHOW_PROCESS)).toBe('')
  })

  it('只去掉首尾空行，保留首行缩进与行内空行', () => {
    const markdown = createShareMarkdownFromTranscript([
      turn(1, 'user', '\n\n    缩进代码\n\n正文\n\n'),
    ], 'zh', SHOW_PROCESS)

    expect(markdown).toContain('    缩进代码\n\n正文')
    expect(markdown).not.toContain('\n\n\n')
  })
})

describe('Markdown 兼容入口', () => {
  function user(turnValue: number, omittedBefore = 0): ShareMessage {
    const prompt = document.createElement('div')
    prompt.innerHTML = `<p>问题 ${turnValue}</p><ul><li>列表项</li></ul>`
    prompt.dataset.chatFlowKind = 'user'
    return { elements: [prompt], omittedBefore, order: turnValue * 2, role: 'user', turn: turnValue }
  }

  function assistant(turnValue: number, process = false): ShareMessage {
    const intermediate = document.createElement('div')
    intermediate.dataset.chatFlowKind = 'assistant-step'
    intermediate.innerHTML = '<div data-variant="think">Think 过程</div><p>中间回答</p>'
    const tool = document.createElement('div')
    tool.dataset.chatFlowKind = 'tool-call'
    tool.innerHTML = '<div data-disclosure-row><span>Bash</span><span>pnpm test</span></div>'
    const answer = document.createElement('div')
    answer.dataset.chatFlowKind = 'assistant-step'
    answer.innerHTML = `<article><p>回答 ${turnValue}</p></article>`
    return {
      elements: process ? [intermediate, tool, answer] : [answer],
      omittedBefore: 0,
      order: turnValue * 2 + 1,
      role: 'assistant',
      turn: turnValue,
    }
  }

  it('仍然按角色、顺序与省略提示输出纯文本骨架', () => {
    const markdown = createShareMarkdown([
      user(1),
      assistant(1),
      user(3, 1),
      assistant(3),
    ], 'zh', SHOW_PROCESS)

    expect(markdown).toContain('# 对话分享')
    expect(markdown.match(/## 用户/gu)).toHaveLength(2)
    expect(markdown.match(/## DeepSeek/gu)).toHaveLength(2)
    expect(markdown).toContain('问题 1')
    expect(markdown).toContain('回答 3')
    expect(markdown).toContain('> 中间省略 1 组对话')
    expect(markdown.indexOf('问题 1')).toBeLessThan(markdown.indexOf('回答 3'))
  })

  it('不展示过程时同步移除 Think、工具调用与中间回答', () => {
    const hidden = createShareMarkdown([assistant(2, true)], 'zh', HIDE_PROCESS)
    const shown = createShareMarkdown([assistant(2, true)], 'zh', SHOW_PROCESS)

    expect(hidden).toContain('回答 2')
    expect(hidden).not.toContain('Think')
    expect(hidden).not.toContain('Bash')
    expect(hidden).not.toContain('中间回答')
    expect(shown).toContain('Think 过程')
    expect(shown).toContain('Bash')
  })
})

describe('transcript 路由契约', () => {
  it('轮次列表按逗号编解码并去重', () => {
    expect(formatTurnList([1, 3, 7])).toBe('1,3,7')
    expect(parseTurnList('1,3,7')).toEqual([1, 3, 7])
    expect(parseTurnList('1,1,2')).toEqual([1, 2])
  })

  it('拒绝非法轮次列表', () => {
    for (const value of ['', ',', '0', '-1', '1.5', 'a', '1,,2', '1, 2,x']) {
      expect(parseTurnList(value)).toBeUndefined()
    }
  })

  it('从 session log 原文聚合提问、回答、思考与工具摘要', async () => {
    const route = mountTranscriptRoute({
      sessionQuery: { readSession: async () => ({ events: sampleEvents() }) },
    })

    expect(route.path).toBe('/api/share.transcript')
    expect(route.methods).toEqual(['GET', 'HEAD'])

    const response = await route.fetch(new Request('http://host/api/share.transcript?sessionId=s1&turns=1'))
    const payload = await response.json() as { segments: unknown[], sessionId: string }

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(payload.sessionId).toBe('s1')
    expect(payload.segments).toEqual([
      { role: 'user', text: '帮我看看', turn: 1 },
      { reasoning: ['先读代码'], role: 'assistant', text: '读完了', tools: ['Bash · pnpm test'], turn: 1 },
      { role: 'assistant', text: '最终回答', turn: 1 },
    ])
  })

  it('聚合结果可直接排成含思考与工具摘要的 Markdown', async () => {
    const route = mountTranscriptRoute({
      sessionQuery: { readSession: async () => ({ events: sampleEvents() }) },
    })
    const response = await route.fetch(new Request('http://host/api/share.transcript?sessionId=s1&turns=1'))
    const payload = await response.json() as { segments: unknown[] }
    const turns = payload.segments as TranscriptTurn[]
    const markdown = createShareMarkdownFromTranscript(
      turns.map(item => ({ ...item, omittedBefore: 0 })),
      'zh',
      SHOW_PROCESS,
    )

    expect(markdown).toContain('## 用户\n\n帮我看看')
    expect(markdown).toContain('> 先读代码\n\n读完了\n\n> Bash · pnpm test\n\n最终回答')
  })

  it('不存在的会话、轮次与缺失服务都显式失败且不回显宿主路径', async () => {
    const notFound = Object.assign(new Error('no such session'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
    const cases = [
      {
        expected: 'missing sessionId query parameter',
        route: mountTranscriptRoute({ sessionQuery: { readSession: async () => ({ events: sampleEvents() }) } }),
        status: 400,
        url: 'http://host/api/share.transcript',
      },
      {
        expected: 'has no turn 9 (stage: aggregate-turns)',
        route: mountTranscriptRoute({ sessionQuery: { readSession: async () => ({ events: sampleEvents() }) } }),
        status: 404,
        url: 'http://host/api/share.transcript?sessionId=s1&turns=9',
      },
      {
        expected: 'session s1 not found (stage: read-session)',
        route: mountTranscriptRoute({ sessionQuery: { readSession: async () => { throw notFound } } }),
        status: 404,
        url: 'http://host/api/share.transcript?sessionId=s1&turns=1',
      },
      {
        expected: 'failed to read session s1 (stage: read-session)',
        route: mountTranscriptRoute({
          sessionQuery: { readSession: async () => { throw new Error('/data/home/host/private/log.jsonl') } },
        }),
        status: 500,
        url: 'http://host/api/share.transcript?sessionId=s1&turns=1',
      },
      {
        expected: 'session-query service is unavailable (session: s1, stage: resolve-service)',
        route: mountTranscriptRoute({}),
        status: 500,
        url: 'http://host/api/share.transcript?sessionId=s1&turns=1',
      },
    ]

    for (const item of cases) {
      const response = await item.route.fetch(new Request(item.url))
      const body = await response.text()
      expect(response.status).toBe(item.status)
      expect(body).toContain(item.expected)
      expect(body).not.toContain('/data/home')
    }
  })
})

describe('transcript 拉取', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubFetch(responses: Array<() => Response>): { calls: string[] } {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input))
      const next = responses.shift()
      if (next === undefined) throw new TypeError('fetch failed')
      return next()
    })
    return { calls }
  }

  function ok(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
      status,
    })
  }

  const payload = {
    segments: [
      { reasoning: ['思考'], role: 'assistant', text: '回答', tools: ['Bash · pnpm test'], turn: 1 },
      { role: 'user', text: '追问', turn: 3 },
    ],
    sessionId: 's1',
  }

  it('按轮次顺序返回片段，透传思考与工具摘要并算出省略提示', async () => {
    const fetchStub = stubFetch([() => ok(payload)])

    const turns = await fetchTranscript('s1', [3, 1])

    expect(fetchStub.calls[0]).toBe('api/share.transcript?sessionId=s1&turns=1%2C3')
    expect(turns).toEqual([
      { omittedBefore: 0, reasoning: ['思考'], role: 'assistant', text: '回答', tools: ['Bash · pnpm test'], turn: 1 },
      { omittedBefore: 1, reasoning: undefined, role: 'user', text: '追问', tools: undefined, turn: 3 },
    ])
  })

  it('5xx 退避重试后成功，4xx 立即失败', async () => {
    const retried = stubFetch([() => ok({ busy: true }, 503), () => ok(payload)])
    await expect(fetchTranscript('s1', [1, 3])).resolves.toHaveLength(2)
    expect(retried.calls).toHaveLength(2)

    const rejected = stubFetch([() => new Response('not found', { status: 404 })])
    await expect(fetchTranscript('s1', [1])).rejects.toMatchObject({
      details: { attempts: 1, sessionId: 's1', stage: 'fetch', status: 404 },
      name: 'ShareTranscriptError',
    })
    expect(rejected.calls).toHaveLength(1)
  })

  it('响应与会话不匹配时显式失败', async () => {
    stubFetch([() => ok({ ...payload, sessionId: 'other' })])
    await expect(fetchTranscript('s1', [1, 3])).rejects.toBeInstanceOf(ShareTranscriptError)
  })

  it('思考或工具字段格式非法时显式失败', async () => {
    stubFetch([() => ok({ ...payload, segments: [{ reasoning: [1], role: 'user', text: 'x', turn: 1 }] })])
    await expect(fetchTranscript('s1', [1])).rejects.toMatchObject({ details: { stage: 'parse' } })
  })
})

interface FakeRoute {
  path: string
  methods: readonly string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

function mountTranscriptRoute(options: { sessionQuery?: unknown }): FakeRoute {
  const routes: FakeRoute[] = []
  const ctx = {
    effect: (run: () => unknown) => run(),
    get: (name: string) => {
      if (name === 'connection') {
        return {
          fetch: {
            register: (route: FakeRoute) => {
              routes.push(route)
              return async () => {}
            },
          },
        }
      }
      if (name === 'sessionQuery') return options.sessionQuery
      return undefined
    },
  }
  applyShareHost(ctx as never)
  const route = routes[0]
  if (route === undefined) throw new Error('transcript route was not registered')
  return route
}

/** 两轮会话：第一轮含思考、正文、工具调用与最终回答，第二轮只有注入上下文。 */
function sampleEvents(): unknown[] {
  return [
    event('turn/start', { turn: 1 }),
    event('user/message', { content: blocks('帮我看看'), source: { kind: 'user' } }, 'append'),
    event('assistant/message', {
      message: {
        content: [
          { text: '先读代码', type: 'reasoning' },
          { text: '读完了', type: 'text' },
          { arguments: '{"command":"pnpm test","timeout":120000}', id: 'c1', name: 'Bash', type: 'tool-call' },
        ],
      },
      step: 1,
      turn: 1,
    }, 'append'),
    event('tool/call', { arguments: '{"command":"pnpm test","timeout":120000}', callId: 'c1', name: 'Bash', step: 1, turn: 1 }),
    event('assistant/message', { message: { content: blocks('最终回答') }, step: 2, turn: 1 }, 'append'),
    event('turn/end', { reason: { kind: 'completed' }, turn: 1 }),
    event('turn/start', { turn: 2 }),
    event('user/message', { content: blocks('注入的上下文'), source: { kind: 'skill' } }, 'append'),
    event('assistant/message', { message: { content: blocks('只看到上下文') }, step: 1, turn: 2 }, 'append'),
    event('turn/end', { reason: { kind: 'completed' }, turn: 2 }),
  ]
}

function event(type: string, data: unknown, surfaceOp?: string): unknown {
  return surfaceOp === undefined
    ? { data, seq: 0, time: 0, type }
    : { data, seq: 0, surfaceOp, time: 0, type }
}

function blocks(...texts: string[]): unknown[] {
  return texts.map(text => ({ text, type: 'text' }))
}
