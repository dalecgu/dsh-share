/**
 * 分享导出的 Markdown 原文链路。
 * 文本来自 Host 读取的 session log 原文，排版在浏览器完成；不再从渲染后的 DOM 反推。
 */

import {
  SHARE_TRANSCRIPT_ROUTE,
  formatTurnList,
  type ShareTranscriptSegment,
} from './host-route.ts'
import type { ShareSettings } from './settings.ts'

/**
 * 导出用的一轮原文片段；同一 turn 的多段 assistant 按会话顺序排列，最后一段是最终回答。
 * `reasoning` 是该段之前的思考原文，`tools` 是该段请求的工具调用摘要；展开过程时才渲染。
 */
export interface TranscriptTurn {
  turn: number
  role: 'user' | 'assistant'
  text: string
  omittedBefore: number
  reasoning?: string[]
  tools?: string[]
}

/** 单次请求的超时；超时按瞬时故障重试。 */
const FETCH_TIMEOUT_MS = 20_000

/** 依赖本地 Host 路由，连续失败多半是进程重启或背压，这里给有限次退避重试。 */
const FETCH_ATTEMPTS = 3

const RETRY_BASE_DELAY_MS = 300

/**
 * transcript 读取失败。
 * `details` 带会话、失败阶段与已尝试次数，供状态行直接显示可定位信息。
 */
export class ShareTranscriptError extends Error {
  readonly details: {
    sessionId: string
    stage: 'fetch' | 'parse' | 'request' | 'abort'
    attempts: number
    status?: number
  }

  constructor(message: string, details: ShareTranscriptError['details']) {
    super(message)
    this.name = 'ShareTranscriptError'
    this.details = details
  }
}

/**
 * 读取指定轮次的会话原文。
 * @param sessionId - 当前会话 ID。
 * @param turns - 需要导出的轮次，顺序不作要求。
 * @param signal - 导出取消信号。
 * @returns 按轮次顺序排列的原文片段，`omittedBefore` 落在每轮第一段上。
 */
export async function fetchTranscript(
  sessionId: string,
  turns: readonly number[],
  signal?: AbortSignal,
): Promise<TranscriptTurn[]> {
  const requested = normalizeTurns(sessionId, turns)
  const query = new URLSearchParams({ sessionId, turns: formatTurnList(requested) })
  const url = `${SHARE_TRANSCRIPT_ROUTE}?${query.toString()}`
  let lastReason = ''
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt += 1) {
    throwIfAborted(sessionId, signal, attempt - 1)
    let response: Response
    try {
      response = await fetch(url, {
        cache: 'no-store',
        headers: { accept: 'application/json' },
        signal: withTimeout(signal),
      })
    } catch (error: unknown) {
      throwIfAborted(sessionId, signal, attempt)
      lastReason = `请求失败：${messageOf(error)}`
      if (attempt < FETCH_ATTEMPTS) {
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), signal)
        continue
      }
      throw failure(sessionId, 'fetch', attempt, lastReason)
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim()
      lastReason = `HTTP ${response.status}${detail === '' ? '' : ` ${detail}`}`
      // 4xx 是请求本身的问题，重试不会改变结果；5xx 与 429 视为瞬时故障。
      if (response.status < 500 && response.status !== 429) {
        throw failure(sessionId, 'fetch', attempt, lastReason, response.status)
      }
      if (attempt < FETCH_ATTEMPTS) {
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), signal)
        continue
      }
      throw failure(sessionId, 'fetch', attempt, lastReason, response.status)
    }
    let payload: unknown
    try {
      payload = await response.json()
    } catch (error: unknown) {
      lastReason = `响应不是合法 JSON：${messageOf(error)}`
      if (attempt < FETCH_ATTEMPTS) {
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), signal)
        continue
      }
      throw failure(sessionId, 'parse', attempt, lastReason)
    }
    return turnsFromPayload(payload, sessionId, requested, attempt)
  }
  // 循环内每条失败分支都已抛出，这里只为满足控制流收口。
  throw failure(sessionId, 'fetch', FETCH_ATTEMPTS, lastReason === '' ? '未知失败' : lastReason)
}

/**
 * 把原文片段排成 Markdown。
 * 标题、角色标题、分隔线与省略提示沿用既有产物约定；正文原样写入，不再二次转义。
 * 不展示过程时每轮只保留最后一段回答的正文；展开过程时按会话顺序渲染该轮全部段落、
 * 思考引用块与工具摘要行。
 * @param turns - 按轮次顺序排列的原文片段。
 * @param locale - 导出语言。
 * @param settings - 导出设置。
 * @returns 以单个换行结尾的 Markdown；没有任何内容时返回空串。
 */
export function createShareMarkdownFromTranscript(
  turns: readonly TranscriptTurn[],
  locale: 'zh' | 'en',
  settings: ShareSettings,
): string {
  const sections: string[] = []
  let index = 0
  while (index < turns.length) {
    const turn = turns[index]!.turn
    const group: TranscriptTurn[] = []
    while (index < turns.length && turns[index]!.turn === turn) group.push(turns[index++]!)
    const prompts = group
      .filter(item => item.role === 'user')
      .map(item => trimBlankLines(item.text))
      .filter(text => text !== '')
    const assistantItems = group.filter(item => item.role === 'assistant')
    const answers = settings.hideProcess
      ? finalAnswer(assistantItems)
      : assistantItems.map(renderAnswer).filter(block => block !== '')
    const omittedBefore = group[0]?.omittedBefore ?? 0
    if (omittedBefore > 0) sections.push(omissionNotice(omittedBefore, locale))
    if (prompts.length > 0) {
      sections.push(`${locale === 'zh' ? '## 用户' : '## User'}\n\n${prompts.join('\n\n')}`)
    }
    if (answers.length > 0) {
      sections.push(`## DeepSeek\n\n${answers.join('\n\n')}`)
    }
  }
  if (sections.length === 0) return ''
  const heading = locale === 'zh' ? '# 对话分享' : '# Shared conversation'
  return `${heading}\n\n${sections.join('\n\n---\n\n')}\n`
}

/** 不展示过程时只取最后一个有正文的回答段落，思考与工具调用一律不出现。 */
function finalAnswer(assistants: readonly TranscriptTurn[]): string[] {
  const final = assistants
    .map(item => trimBlankLines(item.text))
    .filter(text => text !== '')
    .at(-1)
  return final === undefined ? [] : [final]
}

/** 展开过程时的一段回答：思考引用块、正文、工具摘要行，顺序与原生会话一致。 */
function renderAnswer(item: TranscriptTurn): string {
  const parts: string[] = []
  for (const reasoning of item.reasoning ?? []) {
    const quoted = quoteBlock(reasoning)
    if (quoted !== '') parts.push(quoted)
  }
  const text = trimBlankLines(item.text)
  if (text !== '') parts.push(text)
  for (const tool of item.tools ?? []) {
    const quoted = quoteBlock(tool)
    if (quoted !== '') parts.push(quoted)
  }
  return parts.join('\n\n')
}

function quoteBlock(text: string): string {
  const body = trimBlankLines(text)
  if (body === '') return ''
  return body.split('\n').map(line => line === '' ? '>' : `> ${line}`).join('\n')
}

function omissionNotice(count: number, locale: 'zh' | 'en'): string {
  return locale === 'zh'
    ? `> 中间省略 ${count} 组对话`
    : `> ${count} conversation ${count === 1 ? 'group was' : 'groups were'} omitted`
}

function normalizeTurns(sessionId: string, turns: readonly number[]): number[] {
  const unique = new Set<number>()
  for (const turn of turns) {
    if (!Number.isSafeInteger(turn) || turn < 1) {
      throw new ShareTranscriptError(
        `分享导出失败：轮次参数非法（会话 ${sessionId}，轮次 ${String(turn)}，阶段 request）`,
        { attempts: 0, sessionId, stage: 'request' },
      )
    }
    unique.add(turn)
  }
  if (unique.size === 0) {
    throw new ShareTranscriptError(
      `分享导出失败：没有可导出的对话轮次（会话 ${sessionId}，阶段 request）`,
      { attempts: 0, sessionId, stage: 'request' },
    )
  }
  return [...unique].sort((left, right) => left - right)
}

function turnsFromPayload(
  payload: unknown,
  sessionId: string,
  requested: readonly number[],
  attempt: number,
): TranscriptTurn[] {
  const root = recordOf(payload)
  const rawSegments = root?.['segments']
  if (root?.['sessionId'] !== sessionId || !Array.isArray(rawSegments)) {
    throw failure(sessionId, 'parse', attempt, 'transcript 响应与请求的会话不匹配')
  }
  const allowed = new Set(requested)
  const byTurn = new Map<number, ShareTranscriptSegment[]>()
  for (const raw of rawSegments) {
    const record = recordOf(raw)
    const turn = record?.['turn']
    const role = record?.['role']
    const text = record?.['text']
    if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn < 1
      || (role !== 'user' && role !== 'assistant') || typeof text !== 'string') {
      throw failure(sessionId, 'parse', attempt, 'transcript 响应包含无法识别的段落')
    }
    if (!allowed.has(turn)) {
      throw failure(sessionId, 'parse', attempt, `transcript 响应包含未请求的轮次 ${turn}`)
    }
    const reasoning = stringsOf(record?.['reasoning'])
    const tools = stringsOf(record?.['tools'])
    if (reasoning === null || tools === null) {
      throw failure(sessionId, 'parse', attempt, `transcript 响应的思考或工具段落格式非法（轮次 ${turn}）`)
    }
    const segments = byTurn.get(turn)
    if (segments === undefined) byTurn.set(turn, [{ reasoning, role, text, tools, turn }])
    else segments.push({ reasoning, role, text, tools, turn })
  }

  const result: TranscriptTurn[] = []
  let previous: number | undefined
  for (const turn of requested) {
    const omittedBefore = previous === undefined ? 0 : Math.max(0, turn - previous - 1)
    previous = turn
    const segments = byTurn.get(turn)
    if (segments === undefined) continue
    segments.forEach((segment, index) => {
      result.push({
        omittedBefore: index === 0 ? omittedBefore : 0,
        reasoning: segment.reasoning,
        role: segment.role,
        text: segment.text,
        tools: segment.tools,
        turn,
      })
    })
  }
  return result
}

function withTimeout(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout])
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  // 取消时立即结束等待，由循环顶部的 throwIfAborted 统一抛出取消错误。
  return new Promise((resolve) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      resolve()
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function throwIfAborted(sessionId: string, signal: AbortSignal | undefined, attempt: number): void {
  if (signal?.aborted !== true) return
  throw new ShareTranscriptError('分享导出已取消', { attempts: attempt, sessionId, stage: 'abort' })
}

function failure(
  sessionId: string,
  stage: 'fetch' | 'parse',
  attempts: number,
  reason: string,
  status?: number,
): ShareTranscriptError {
  return new ShareTranscriptError(
    `分享导出失败：${reason}（会话 ${sessionId}，阶段 ${stage}，尝试 ${attempts} 次）`,
    status === undefined ? { attempts, sessionId, stage } : { attempts, sessionId, stage, status },
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null
    ? value as Readonly<Record<string, unknown>>
    : undefined
}

/** 可选字符串数组字段：缺省返回 undefined，格式非法返回 null。 */
function stringsOf(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return null
  return value as string[]
}

/** 只去掉首尾空行，保留原文首行缩进与行内空行。 */
function trimBlankLines(text: string): string {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n')
  while (lines.length > 0 && lines[0]!.trim() === '') lines.shift()
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop()
  return lines.join('\n')
}
