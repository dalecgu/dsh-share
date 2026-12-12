export declare function downloadMarkdownFile(document: Document, markdown: string, title?: string): void;
/** 下载独立HTML文档，给宿主留出读取Blob的时间。 */
export declare function downloadHtmlFile(document: Document, html: string, title?: string): void;
/** 下载截取的PNG图片，同样给宿主留出读取Blob的时间。 */
export declare function downloadImageFile(document: Document, blob: Blob, title?: string): void;
//# sourceMappingURL=download.d.ts.map