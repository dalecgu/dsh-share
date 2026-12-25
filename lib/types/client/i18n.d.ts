export type ShareLocale = 'zh' | 'en';
export declare function normalizeShareLocale(locale: string): ShareLocale;
export interface Translation {
    share: string;
    shareTooltip: string;
    shareConversation: string;
    cancelSelection: string;
    selectAll: string;
    selectedCount(count: number): string;
    selectQuestion: string;
    unselectQuestion: string;
    selectAnswer: string;
    unselectAnswer: string;
    hideProcess: string;
    turnUnavailable: string;
    image: string;
    markdownExporting: string;
    htmlExporting: string;
    imageExporting: string;
    imageRendering: string;
    historyLoading(pages: number): string;
    archiveNormalizing: string;
    markdownFailed(detail: string): string;
    htmlFailed(detail: string): string;
    imageFailed(detail: string): string;
}
export declare function getDocumentLocale(document: Document): ShareLocale;
export declare function t(locale: ShareLocale): Translation;
//# sourceMappingURL=i18n.d.ts.map