/**
 * Host 半：只提供数据与字节。
 * 从 session log 原文聚合出每轮的提问与回答文本，渲染留在用户浏览器，因此 Host 不读 DOM、不排版。
 * 截图是唯一的例外：归档页要在真实渲染引擎里排版，Host 起 Chromium 取图后把 PNG 字节回传。
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  SHARE_SCREENSHOT_PATH,
  SHARE_TRANSCRIPT_PATH,
  parseTurnList,
  type ShareTranscriptPayload,
  type ShareTranscriptSegment,
} from './client/host-route.ts'
import { captureScreenshot, DEFAULT_DEVICE_SCALE_FACTOR, DEFAULT_TIMEOUT_MS, ScreenshotError } from './screenshot.ts'

/** 截图链路的部署级可调值；缺省值由 `screenshot.ts` 提供，调用方可以只覆盖其中几项。 */
export interface ShareHostOptions {
  /** Chromium 可执行文件；缺省自动探测 ms-playwright 缓存与 PATH。 */
  chromiumPath?: string
  /** 额外的共享库目录；缺省用 `~/.dsh/tools/chromium-libs`。 */
  chromiumLibPath?: string
  /** 设备像素比，默认 {@link DEFAULT_DEVICE_SCALE_FACTOR}。 */
  deviceScaleFactor?: number
  /** 单次截图的总时限，默认 {@link DEFAULT_TIMEOUT_MS}。 */
  timeoutMs?: number
}

/** session-query 服务中用到的只读部分。 */
interface SessionQueryLike {
  readSession(sessionId: string): Promise<{ readonly events: readonly unknown[] }>
}

/** Connection 的 exact Fetch 路由注册表。 */
interface ConnectionLike {
  readonly fetch: {
    register(route: {
      readonly path: string
      readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
      readonly requestBody: 'buffered'
      readonly fetch: (request: Request) => Promise<Response>
    }): () => Promise<void>
  }
}

/** session-query 用稳定的机器码报告会话不存在，Host 据此区分 404 与其他失败。 */
const SESSION_NOT_FOUND_CODE = 'SESSION_QUERY_SESSION_NOT_FOUND'

/** 工具摘要只保留一行，长参数按字符截断。 */
const TOOL_SUMMARY_MAX_CHARS = 120

type JsonRecord = Readonly<Record<string, unknown>>

/** 一段回答的原文：思考在正文之前，工具调用摘要挂在这段回答所属的 step 上。 */
interface AnswerDraft {
  reasoning: string[]
  text: string
  tools: string[]
}

/** 一轮对话收集到的原文；数组顺序即会话顺序。 */
interface TurnTexts {
  user: string[]
  answers: AnswerDraft[]
  /** 按 step 定位回答，供该 step 的 `tool/call` 追加摘要。 */
  answersByStep: Map<number, AnswerDraft>
}

/**
 * 注册 transcript 与 screenshot 路由。
 * @param ctx - Host 上下文，需已注入 `connection`。
 * @param options - 截图链路的可调值。
 */
export function applyShareHost(ctx: Context, options: ShareHostOptions = {}): void {
  const connection = ctx.get('connection') as ConnectionLike | undefined
  if (connection === undefined) {
    throw new Error('dsh-share: connection service is unavailable, the share transcript route was not registered')
  }
  ctx.effect(() => connection.fetch.register({
    path: SHARE_TRANSCRIPT_PATH,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const response = await transcriptResponse(ctx, request)
      if (request.method === 'GET') return response
      // HEAD 只复用状态与头，不把正文写回连接。
      await response.body?.cancel()
      return new Response(null, { status: response.status, headers: response.headers })
    },
  }), 'dsh-share: share transcript route')
  ctx.effect(() => connection.fetch.register({
    path: SHARE_SCREENSHOT_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => screenshotResponse(request, options),
  }), 'dsh-share: share screenshot route')
}

/**
 * 把一次截图请求转成 PNG 响应。
 * 请求体不是合法 JSON 或缺 `html` 返回 400；渲染链路失败返回 500 并带上阶段。
 * 两类失败都不回显底层路径与异常文本，避免把宿主环境带进浏览器。
 */
async function screenshotResponse(request: Request, options: ShareHostOptions): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return failure(400, 'dsh-share screenshot: request body is not valid JSON (stage: parse-request)')
  }
  const html = recordOf(body)?.['html']
  if (typeof html !== 'string' || html.trim() === '') {
    return failure(400, 'dsh-share screenshot: missing html in the request body (stage: parse-request)')
  }
  let bytes: Uint8Array
  try {
    bytes = await captureScreenshot({
      chromiumLibPath: options.chromiumLibPath,
      chromiumPath: options.chromiumPath,
      deviceScaleFactor: options.deviceScaleFactor ?? DEFAULT_DEVICE_SCALE_FACTOR,
      html,
      signal: request.signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    })
  } catch (error: unknown) {
    const stage = error instanceof ScreenshotError ? error.stage : 'capture'
    // 取消是用户关掉导出的正常路径，不是需要告警的失败。
    if (!(error instanceof ScreenshotError) || error.stage !== 'cancelled') {
      console.warn('[dsh-share] screenshot failed', error)
    }
    return failure(500, `dsh-share screenshot: failed to render the archive page (stage: ${stage})`)
  }
  // 重新包一层 `Uint8Array`：`Response` 的 body 只接受普通 ArrayBuffer 支撑的视图。
  return new Response(new Uint8Array(bytes), {
    headers: {
      'cache-control': 'no-store',
      'content-type': 'image/png',
    },
  })
}

/**
 * 把一次 transcript 请求转成 JSON 响应。
 * 未找到会话返回 404，读取或聚合失败返回 500，请求本身有问题返回 400；所有失败都带会话与失败阶段，
 * 但不回显底层异常文本，避免把宿主路径带进浏览器。
 */
async function transcriptResponse(ctx: Context, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId') ?? ''
  const turnsValue = url.searchParams.get('turns')
  if (sessionId === '') {
    return failure(400, 'dsh-share transcript: missing sessionId query parameter (stage: parse-request)')
  }
  const requested = turnsValue === null ? undefined : parseTurnList(turnsValue)
  if (turnsValue !== null && requested === undefined) {
    return failure(
      400,
      `dsh-share transcript: invalid turns query parameter for session ${sessionId} (stage: parse-request)`,
    )
  }
  const sessionQuery = ctx.get('sessionQuery') as SessionQueryLike | undefined
  if (sessionQuery === undefined) {
    return failure(
      500,
      `dsh-share transcript: session-query service is unavailable (session: ${sessionId}, stage: resolve-service)`,
    )
  }
  let events: readonly unknown[]
  try {
    request.signal.throwIfAborted()
    const snapshot = await sessionQuery.readSession(sessionId)
    request.signal.throwIfAborted()
    events = snapshot.events
  } catch (error: unknown) {
    request.signal.throwIfAborted()
    if (isSessionNotFound(error)) {
      return failure(404, `dsh-share transcript: session ${sessionId} not found (stage: read-session)`)
    }
    return failure(500, `dsh-share transcript: failed to read session ${sessionId} (stage: read-session)`)
  }
  const collected = collectSegments(events, requested)
  if ('missing' in collected) {
    return failure(
      404,
      `dsh-share transcript: session ${sessionId} has no turn ${collected.missing.join(', ')} (stage: aggregate-turns)`,
    )
  }
  const payload: ShareTranscriptPayload = { segments: collected.segments, sessionId }
  return new Response(JSON.stringify(payload), {
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
    },
  })
}

/**
 * 按轮次聚合原文。
 * 只取追加进原文的 `user/message`、`assistant/message` 与 `tool/call`：压缩产生的 replace
 * 会重复既有消息，注入的上下文与 goal 续轮不是用户提问，二者都不进入导出。
 * @param events - 一次 readSession 的完整事件快照。
 * @param requested - 需要导出的轮次；缺省表示全部轮次。
 * @returns 按轮次与顺序排列的原文段落，或日志中不存在的轮次。
 */
function collectSegments(
  events: readonly unknown[],
  requested: readonly number[] | undefined,
): { segments: ShareTranscriptSegment[] } | { missing: number[] } {
  const texts = new Map<number, TurnTexts>()
  const opened = new Set<number>()
  let open: number | undefined
  for (const event of events) {
    const record = recordOf(event)
    const data = recordOf(record?.['data'])
    if (record === undefined || data === undefined) continue
    const type = record['type']
    if (type === 'turn/start') {
      open = turnOf(data)
      if (open !== undefined) opened.add(open)
      continue
    }
    if (type === 'turn/end') {
      open = undefined
      continue
    }
    if (type === 'tool/call') {
      const turn = turnOf(data) ?? open
      const step = stepOf(data)
      if (turn === undefined || step === undefined) continue
      const entry = entryOf(texts, turn)
      let draft = entry.answersByStep.get(step)
      if (draft === undefined) {
        draft = { reasoning: [], text: '', tools: [] }
        entry.answers.push(draft)
        entry.answersByStep.set(step, draft)
      }
      draft.tools.push(toolSummary(data['name'], data['arguments']))
      continue
    }
    if (record['surfaceOp'] !== 'append') continue
    if (type === 'user/message') {
      if (open === undefined) continue
      if (recordOf(data['source'])?.['kind'] !== 'user') continue
      const text = textOfContent(data['content'])
      if (text !== '') entryOf(texts, open).user.push(text)
      continue
    }
    if (type === 'assistant/message') {
      const turn = turnOf(data) ?? open
      if (turn === undefined) continue
      const content = messageContent(data['message'])
      if (content.text === '' && content.reasoning.length === 0) continue
      const entry = entryOf(texts, turn)
      const draft: AnswerDraft = { reasoning: content.reasoning, text: content.text, tools: [] }
      entry.answers.push(draft)
      const step = stepOf(data)
      if (step !== undefined) entry.answersByStep.set(step, draft)
    }
  }

  const turns = requested ?? [...opened].sort((left, right) => left - right)
  const missing = turns.filter(turn => !opened.has(turn))
  if (missing.length > 0) return { missing }

  const segments: ShareTranscriptSegment[] = []
  for (const turn of turns) {
    const entry = texts.get(turn)
    if (entry === undefined) continue
    // 同一轮的多个提问（含插话）合成一段用户原文，与渲染时的一个提问气泡一致。
    if (entry.user.length > 0) segments.push({ role: 'user', text: entry.user.join('\n\n'), turn })
    for (const answer of entry.answers) {
      segments.push({
        role: 'assistant',
        text: answer.text,
        turn,
        ...answer.reasoning.length === 0 ? {} : { reasoning: answer.reasoning },
        ...answer.tools.length === 0 ? {} : { tools: answer.tools },
      })
    }
  }
  return { segments }
}

function entryOf(texts: Map<number, TurnTexts>, turn: number): TurnTexts {
  const existing = texts.get(turn)
  if (existing !== undefined) return existing
  const created: TurnTexts = { answers: [], answersByStep: new Map(), user: [] }
  texts.set(turn, created)
  return created
}

/** 逐块取 TextBlock 原文并保持原样：这里不做任何 Markdown 转义或改写。 */
function textOfContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const record = recordOf(block)
    if (record === undefined || record['type'] !== 'text') continue
    const text = record['text']
    if (typeof text === 'string' && text.trim() !== '') parts.push(text)
  }
  return parts.join('\n\n')
}

function recordOf(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null ? value as JsonRecord : undefined
}

function turnOf(data: JsonRecord): number | undefined {
  const turn = data['turn']
  return typeof turn === 'number' && Number.isSafeInteger(turn) && turn > 0 ? turn : undefined
}

function stepOf(data: JsonRecord): number | undefined {
  const step = data['step']
  return typeof step === 'number' && Number.isSafeInteger(step) && step > 0 ? step : undefined
}

/** 取 assistant 消息的正文与思考原文；两者都保持原样，不做 Markdown 改写。 */
function messageContent(message: unknown): { reasoning: string[]; text: string } {
  const content = recordOf(message)?.['content']
  if (!Array.isArray(content)) return { reasoning: [], text: '' }
  const texts: string[] = []
  const reasonings: string[] = []
  for (const block of content) {
    const record = recordOf(block)
    if (record === undefined) continue
    const text = record['text']
    if (typeof text !== 'string' || text.trim() === '') continue
    if (record['type'] === 'text') texts.push(text)
    else if (record['type'] === 'reasoning') reasonings.push(text)
  }
  return { reasoning: reasonings, text: texts.join('\n\n') }
}

/** 工具调用的单行摘要，沿用 `名字 · 参数` 的既有摘要约定。 */
function toolSummary(name: unknown, args: unknown): string {
  const tool = typeof name === 'string' && name !== '' ? name : 'tool'
  const detail = argumentSummary(args)
  return detail === '' ? tool : `${tool} · ${detail}`
}

/**
 * 把工具参数压成一行摘要。
 * 各工具通常把主要参数放在首位，取第一个字符串参数（Bash 的 command、Read 的 path 等）作摘要，
 * 避免整段 JSON 撑开引用行；没有字符串参数时退回紧凑 JSON。
 */
function argumentSummary(args: unknown): string {
  if (typeof args !== 'string' || args.trim() === '') return ''
  let parsed: unknown
  try {
    parsed = JSON.parse(args)
  } catch {
    return compact(args)
  }
  const record = recordOf(parsed)
  for (const value of record === undefined ? [] : Object.values(record)) {
    if (typeof value === 'string' && value.trim() !== '') return compact(value)
  }
  return compact(JSON.stringify(parsed) ?? '')
}

function compact(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > TOOL_SUMMARY_MAX_CHARS
    ? `${line.slice(0, TOOL_SUMMARY_MAX_CHARS - 1)}…`
    : line
}

function isSessionNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === SESSION_NOT_FOUND_CODE
}

function failure(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
    },
    status,
  })
}
