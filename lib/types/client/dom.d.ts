export declare const TURN_TAIL_SELECTOR = "[data-turn-tail]";
export declare const TURN_FLOW_SELECTOR = "[data-chat-flow-kind=\"turn-tail\"]";
/** 宿主给每个轮次座位都标了所属轮次；操作行被装到 turn-tail 之外时靠它定位本轮。 */
export declare const TURN_ROW_SELECTOR = "[data-chat-turn]";
/** 宿主把长代码、长输出与搜索结果的中段收在折叠控件后面。 */
export declare const FOLD_CARD_SELECTOR = "[data-read], [data-terminal], [data-search], [data-diff]";
/** 折叠控件用 aria-expanded 表达展开状态，不依赖任何语言的按钮文案。 */
export declare const FOLD_TOGGLE_SELECTOR = "button[aria-expanded]";
/** 受视口门控高亮的块：读文件卡片与围栏代码块的内容容器。 */
export declare const HIGHLIGHT_BLOCK_SELECTOR = "[data-read], [data-code-block-content]";
export interface TurnContent {
    prompts: HTMLElement[];
    answers: HTMLElement[];
    tail: HTMLElement;
}
export interface RenderedTurn {
    content: TurnContent;
    turn: number;
}
/** 立即克隆消息节点，后续滚动卸载原 DOM 也不会影响导出。 */
export declare function snapshotElements(elements: readonly HTMLElement[]): HTMLElement[];
/**
 * 在用户勾选一轮的提问或回答时立即保存消息节点，避免后续滚动加载或视图切换影响导出内容。
 * tail 保留原节点引用，只用于判断会话顺序；真正渲染的问答均使用脱离页面的副本。
 */
export declare function snapshotTurnContent(content: TurnContent): TurnContent;
/**
 * 这里集中保存当前 DSH 页面结构的假设，方便上游 DOM 调整后只改一个地方。
 * 从 turn-tail 向前回溯本轮的座位，展开过程分组中的消息节点并保留原始顺序。
 *
 * 一轮不一定是「user + 回答」：通知或续跑唤起的轮次开头是 turn-trigger，轮内补充是 steering，
 * 分页卸载过提问的轮次可能只剩回答。所以只要本轮还有座位就返回，prompts 允许为空，
 * answers 也允许为空；调用方按导出需要各自判定。
 */
export declare function findTurnContent(tail: HTMLElement): TurnContent | undefined;
/** 页面里这一轮的 turn-tail 座位；已经被宿主卸载时返回 undefined。 */
export declare function findTurnTail(root: ParentNode, turn: number): HTMLElement | undefined;
/** 按轮次号取这一轮的座位内容，用于进入选择模式时按当前 DOM 现算。 */
export declare function findTurnContentForTurn(root: ParentNode, turn: number): TurnContent | undefined;
/**
 * 单轮入口按钮所属的轮次。宿主把操作行装成 turn-tail 的子节点时第一跳就够；
 * 装到 turn-tail 之外（slot 挪位、独立操作行）时退回按钮所在轮次座位上的轮次号。
 */
export declare function findActionTurn(action: HTMLElement): number | undefined;
/** 从官方 assistant-actions 插槽渲染的按钮定位并收集当前轮内容。 */
export declare function findTurnContentFromAction(action: HTMLElement): TurnContent | undefined;
/** 收集当前会话页面中已经渲染并完成的轮次，按 DSH 原始 turn 排序。 */
export declare function findRenderedTurns(root: ParentNode): RenderedTurn[];
//# sourceMappingURL=dom.d.ts.map