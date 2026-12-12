/**
 * Host 半：只提供数据与字节。
 * 从 session log 原文聚合出每轮的提问与回答文本，渲染留在用户浏览器，因此 Host 不读 DOM、不排版。
 * 截图是唯一的例外：归档页要在真实渲染引擎里排版，Host 起 Chromium 取图后把 PNG 字节回传。
 */
import type { Context } from '@deepseek-ai/cordis';
/** 截图链路的部署级可调值；缺省值由 `screenshot.ts` 提供，调用方可以只覆盖其中几项。 */
export interface ShareHostOptions {
    /** Chromium 可执行文件；缺省自动探测 ms-playwright 缓存与 PATH。 */
    chromiumPath?: string;
    /** 额外的共享库目录；缺省用 `~/.dsh/tools/chromium-libs`。 */
    chromiumLibPath?: string;
    /** 设备像素比，默认 {@link DEFAULT_DEVICE_SCALE_FACTOR}。 */
    deviceScaleFactor?: number;
    /** 单次截图的总时限，默认 {@link DEFAULT_TIMEOUT_MS}。 */
    timeoutMs?: number;
}
/**
 * 注册 transcript 与 screenshot 路由。
 * @param ctx - Host 上下文，需已注入 `connection`。
 * @param options - 截图链路的可调值。
 */
export declare function applyShareHost(ctx: Context, options?: ShareHostOptions): void;
//# sourceMappingURL=host.d.ts.map