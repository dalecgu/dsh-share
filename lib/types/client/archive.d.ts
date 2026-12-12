/**
 * 保真归档页：把宿主同一次构建渲染出的会话 DOM、样式表、字体与图标原样搬进一个静态 HTML。
 *
 * 宿主侧没有渲染引擎，也不能回落到别的字体，所以归档页只负责搬运与内联：
 * - 消息节点保留原类名（含 CSS Module 哈希）、`data-plugin` 锚点链和内联样式；
 * - 样式表按宿主注入顺序整体内联，级联顺序不变；
 * - 页面级状态（主题、平台、字号、宽度轴）原样复制，脱离宿主后配色与列宽一致；
 * - 图标 sprite、字体、图片内联为 data URI，`blob:` 图片在页面内读成 data URI；
 * - 归档页不带脚本、不加载远程资源，交互控件用 `inert` 关掉而不改布局。
 */
import type { ShareMessage } from './content.ts';
import type { ShareSettings } from './settings.ts';
/** 生成无脚本、无远程依赖、与原会话视图一致的静态归档页。 */
export declare function createArchiveHtml(document: Document, messages: readonly ShareMessage[], locale: 'zh' | 'en', settings: ShareSettings): Promise<{
    html: string;
    missingImages: number;
}>;
//# sourceMappingURL=archive.d.ts.map