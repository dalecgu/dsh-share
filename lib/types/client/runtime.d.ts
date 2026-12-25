import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store';
import { type ShareSelectionKind } from './content.ts';
import { type ShareLocale } from './i18n.ts';
import { type ShareHistory } from './normalize.ts';
export interface InstallOptions {
    getLocale?: () => ShareLocale;
    subscribeLocale?: (listener: () => void) => () => void;
    /** 宿主向上加载会话历史的入口；全选导出要覆盖整段会话时用它把历史灌进页面。 */
    history?: (sessionId: string) => ShareHistory | undefined;
}
export interface ShareSelectionSnapshot {
    active: boolean;
    allSelected: boolean;
    count: number;
    selectedIds: ReadonlySet<string>;
    total: number;
}
export interface ShareRuntime {
    readonly document: Document;
    getLocale(): ShareLocale;
    selectionFor(sessionId: string): ObservableSnapshot<ShareSelectionSnapshot>;
    /**
     * 进入选择模式。`initialTurn` 是单轮入口这一轮的编号，整段入口传 undefined；
     * 单轮入口连轮次号都定位不到时传 `UNRESOLVED_TURN`，范围仍是这一组。
     */
    enterSelection(sessionId: string, source?: HTMLElement, initialTurn?: number, title?: string): void;
    cancelSelection(sessionId: string): void;
    toggleSelection(sessionId: string, turnId: string, kind: ShareSelectionKind): void;
    dispose(): void;
}
/** 单轮入口定位不到轮次时的范围标记：只这一组，但没有可预选的轮次。 */
export declare const UNRESOLVED_TURN: number;
export declare function createShareRuntime(document: Document, options?: InstallOptions): ShareRuntime;
//# sourceMappingURL=runtime.d.ts.map