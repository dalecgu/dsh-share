/**
 * Host 与 Client 共用的路由契约。
 * transcript 侧把 session log 原文按轮次聚合成 JSON，screenshot 侧把归档页 HTML 渲染成 PNG；
 * 两侧共用同一份路径常量，避免各写一份。
 */

/** Host 注册的绝对路径；`/api` 前缀由 Connection 的共享 Fetch 通道承载并完成认证。 */
export const SHARE_TRANSCRIPT_PATH = '/api/share.transcript'

/** 浏览器使用的文档相对路径。 */
export const SHARE_TRANSCRIPT_ROUTE = SHARE_TRANSCRIPT_PATH.slice(1)

/** Host 注册的截图绝对路径；`/api` 前缀由 Connection 的共享 Fetch 通道承载并完成认证。 */
export const SHARE_SCREENSHOT_PATH = '/api/share.screenshot'

/** 浏览器使用的文档相对路径。 */
export const SHARE_SCREENSHOT_ROUTE = SHARE_SCREENSHOT_PATH.slice(1)

/** 截图路由的 JSON 请求体。响应是 `image/png` 字节，不是 JSON。 */
export interface ShareScreenshotRequest {
  html: string
}

export type ShareTranscriptRole = 'user' | 'assistant'

/**
 * 一轮对话中的一段原文。
 * 同一 `turn` 可以有多段 assistant，按会话顺序排列，最后一段是该轮的最终回答。
 */
export interface ShareTranscriptSegment {
  turn: number
  role: ShareTranscriptRole
  text: string
  /** 该段之前的思考原文，按会话顺序；展开过程时渲染为引用块。 */
  reasoning?: string[]
  /** 该段请求的工具调用摘要行，例如 `Bash · pnpm test`；展开过程时渲染为引用行。 */
  tools?: string[]
}

/** transcript 路由的 JSON 响应体。 */
export interface ShareTranscriptPayload {
  sessionId: string
  segments: ShareTranscriptSegment[]
}

/** 把轮次列表编码成 `turns` 查询参数。 */
export function formatTurnList(turns: readonly number[]): string {
  return turns.join(',')
}

/**
 * 解析 `turns` 查询参数。
 * @param value - 逗号分隔的正整数轮次列表。
 * @returns 去重后的轮次列表；空值或非法项返回 undefined。
 */
export function parseTurnList(value: string): number[] | undefined {
  const turns: number[] = []
  for (const part of value.split(',')) {
    const text = part.trim()
    if (text === '') return undefined
    const turn = Number(text)
    if (!Number.isSafeInteger(turn) || turn < 1) return undefined
    if (!turns.includes(turn)) turns.push(turn)
  }
  return turns.length === 0 ? undefined : turns
}
