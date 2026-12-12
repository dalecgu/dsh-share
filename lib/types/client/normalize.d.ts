/**
 * 归档采集前的宿主状态归一。
 *
 * 保真归档页搬运的是宿主当下 DOM 的克隆，而宿主的渲染是有保留的：
 * - 历史按页加载，没加载过的轮次根本不在页面上；
 * - 长代码、长输出与搜索结果只画首尾各 8 行，中段被折叠控件取代；
 * - 代码高亮受视口门控，没滚到过的代码块仍是纯文本。
 * 这里把「当前屏幕状态」补齐成「完整、展开、已高亮」的冻结态，并在采集后还原宿主状态。
 */
/**
 * 归一失败的类型化原因。
 * `stage` 区分「宿主历史加载」与「内容整理」，`attempts` 是已重试次数。
 */
export declare class ShareNormalizeError extends Error {
    readonly stage: 'history' | 'content';
    readonly attempts: number;
    constructor(message: string, details: {
        stage: 'history' | 'content';
        attempts: number;
    });
}
/**
 * 宿主会话历史的加载入口：对应 `ISession.loadOlder` 与 `SessionSnapshot` 的两个字段。
 * 宿主自己有串行约束（同时只能一页在飞），这里只按页推进并检查结果。
 */
export interface ShareHistory {
    /** 页面之上还有没加载的历史。 */
    hasMore(): boolean;
    /** 最近一次加载以失败收场；失败不能被当成「没有更早的历史」。 */
    failed(): boolean;
    /** 向前加载一页并发布到页面。 */
    loadOlder(): Promise<void>;
}
export interface HistoryHydrationOptions {
    /** 已渲染的轮次数量：每加载一页应当增加，用来确认这一页真的落到了页面上。 */
    renderedTurns(): number;
    /** 等宿主完成一次提交与绘制。 */
    settle(): Promise<void>;
    signal?: AbortSignal | undefined;
    onProgress?: ((pages: number) => void) | undefined;
}
export interface NormalizeOptions {
    /** 归一范围：即将导出的内容节点。 */
    roots: readonly HTMLElement[];
    /** 会话滚动容器：高亮门控按视口判定，要把代码块送进视口。 */
    scroll: HTMLElement;
    /** 等宿主完成一次提交与绘制。 */
    settle(): Promise<void>;
    signal?: AbortSignal | undefined;
}
export interface ArchiveNormalization {
    /** 还原展开与滚动位置；幂等。 */
    restore(): void;
}
/**
 * 把「全部展开」状态下的历史补进页面：一页一页向前加载，直到宿主报告到达会话开头。
 * @param history - 宿主历史入口。
 * @param options - 页面进度读取、提交等待与取消信号。
 * @returns 实际加载的页数。
 */
export declare function hydrateHistory(history: ShareHistory, options: HistoryHydrationOptions): Promise<number>;
/**
 * 采集前把内容补成完整可复现的冻结态：展开折叠中段、把未高亮的代码块送进视口。
 * @param options - 归一范围、滚动容器与提交等待。
 * @returns 采集结束后还原宿主状态的还原器。
 */
export declare function normalizeArchiveState(options: NormalizeOptions): Promise<ArchiveNormalization>;
//# sourceMappingURL=normalize.d.ts.map