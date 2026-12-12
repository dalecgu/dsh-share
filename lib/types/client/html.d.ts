import type { ShareMessage } from './content.ts';
import type { ShareSettings } from './settings.ts';
/** 生成与原会话视图一致的保真归档页；实现见 `archive.ts`。 */
export declare function createShareHtml(document: Document, messages: readonly ShareMessage[], locale: 'zh' | 'en', settings: ShareSettings): Promise<{
    html: string;
    missingImages: number;
}>;
//# sourceMappingURL=html.d.ts.map