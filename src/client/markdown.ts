import type { ShareMessage } from './content.ts'
import { visibleAssistantElements } from './message.ts'
import type { ShareSettings } from './settings.ts'
import { createShareMarkdownFromTranscript, type TranscriptTurn } from './transcript.ts'

/**
 * 兼容层：把已渲染的消息节点取成纯文本后交给 transcript 排版器。
 * 导出的主路径由 runtime 直接调用 `createShareMarkdownFromTranscript`，这里只保留旧入口可用，
 * 不再做 DOM→Markdown 的格式反推。
 */
export function createShareMarkdown(
  messages: readonly ShareMessage[],
  locale: 'zh' | 'en',
  settings: ShareSettings,
): string {
  const turns: TranscriptTurn[] = messages.map(message => ({
    omittedBefore: message.omittedBefore,
    role: message.role,
    text: textOf(message.role === 'assistant'
      ? visibleAssistantElements(message.elements, settings.hideProcess)
      : message.elements),
    turn: message.turn,
  }))
  return createShareMarkdownFromTranscript(turns, locale, settings)
}

function textOf(elements: readonly HTMLElement[]): string {
  return elements
    .map(element => element.textContent ?? '')
    .filter(text => text.trim() !== '')
    .join('\n\n')
}
