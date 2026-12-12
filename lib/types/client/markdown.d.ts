import type { ShareMessage } from './content.ts';
import type { ShareSettings } from './settings.ts';
/**
 * 兼容层：把已渲染的消息节点取成纯文本后交给 transcript 排版器。
 * 导出的主路径由 runtime 直接调用 `createShareMarkdownFromTranscript`，这里只保留旧入口可用，
 * 不再做 DOM→Markdown 的格式反推。
 */
export declare function createShareMarkdown(messages: readonly ShareMessage[], locale: 'zh' | 'en', settings: ShareSettings): string;
//# sourceMappingURL=markdown.d.ts.map