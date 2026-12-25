import type { TurnContent } from './dom.ts';
export type ShareMessageRole = 'user' | 'assistant';
export type ShareSelectionKind = 'question' | 'answer';
/** 一条进入图片和 Markdown 导出器的稳定消息。 */
export interface ShareMessage {
    elements: HTMLElement[];
    /** 与上一组所选问答之间省略的完整问答数量。 */
    omittedBefore: number;
    /** 在当前会话消息中的稳定顺序。 */
    order: number;
    role: ShareMessageRole;
    turn: number;
}
/** 选择模式保存的一条内容：提问或回答单独选中，互不联动。 */
export interface SelectedPart {
    content: TurnContent;
    id: string;
    kind: ShareSelectionKind;
    turn: number;
}
/** 一条可选内容的稳定标识，与选择快照里的 id 一致。 */
export declare function selectionPartId(turn: number | string, kind: ShareSelectionKind): string;
/** 这一轮实际存在的可选内容：分页卸载过提问的轮次只剩回答，流式中的轮次可能只有提问。 */
export declare function selectionKinds(content: TurnContent): ShareSelectionKind[];
/** 始终按会话顺序输出；同一轮先提问后回答，每条单独选中的内容各成一条消息。 */
export declare function selectedPartsToShareMessages(selected: Iterable<SelectedPart>): ShareMessage[];
//# sourceMappingURL=content.d.ts.map