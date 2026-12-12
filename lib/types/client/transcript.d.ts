/**
 * 分享导出的 Markdown 原文链路。
 * 文本来自 Host 读取的 session log 原文，排版在浏览器完成；不再从渲染后的 DOM 反推。
 */
import type { ShareSettings } from './settings.ts';
/**
 * 导出用的一轮原文片段；同一 turn 的多段 assistant 按会话顺序排列，最后一段是最终回答。
 * `reasoning` 是该段之前的思考原文，`tools` 是该段请求的工具调用摘要；展开过程时才渲染。
 */
export interface TranscriptTurn {
    turn: number;
    role: 'user' | 'assistant';
    text: string;
    omittedBefore: number;
    reasoning?: string[];
    tools?: string[];
}
/**
 * transcript 读取失败。
 * `details` 带会话、失败阶段与已尝试次数，供状态行直接显示可定位信息。
 */
export declare class ShareTranscriptError extends Error {
    readonly details: {
        sessionId: string;
        stage: 'fetch' | 'parse' | 'request' | 'abort';
        attempts: number;
        status?: number;
    };
    constructor(message: string, details: ShareTranscriptError['details']);
}
/**
 * 读取指定轮次的会话原文。
 * @param sessionId - 当前会话 ID。
 * @param turns - 需要导出的轮次，顺序不作要求。
 * @param signal - 导出取消信号。
 * @returns 按轮次顺序排列的原文片段，`omittedBefore` 落在每轮第一段上。
 */
export declare function fetchTranscript(sessionId: string, turns: readonly number[], signal?: AbortSignal): Promise<TranscriptTurn[]>;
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
export declare function createShareMarkdownFromTranscript(turns: readonly TranscriptTurn[], locale: 'zh' | 'en', settings: ShareSettings): string;
//# sourceMappingURL=transcript.d.ts.map