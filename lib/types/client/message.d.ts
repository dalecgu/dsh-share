/** 把宿主渲染出的消息节点整理成可脱离页面的导出副本。 */
export declare function cloneShareMessage(source: HTMLElement, locale: 'zh' | 'en', hideReasoning?: boolean): HTMLElement;
/**
 * 归档页用的消息副本：原样保留宿主渲染的类名、`data-plugin` 锚点和内联样式，
 * 只去掉可执行内容、外链引用与插件自己的控件，不重排任何布局。
 */
export declare function cloneForArchive(source: HTMLElement, options?: {
    hideReasoning?: boolean;
}): HTMLElement;
/** 与 HTML 和 Markdown 导出共用的回答过程过滤规则。 */
export declare function visibleAssistantElements(elements: readonly HTMLElement[], hideProcess: boolean): HTMLElement[];
//# sourceMappingURL=message.d.ts.map