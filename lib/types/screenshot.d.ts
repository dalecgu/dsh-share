/**
 * Host 侧截图：用真实 Chromium 渲染 Client 传来的自包含归档页，整页取成一张 PNG。
 *
 * 归档页保留宿主同一次构建的 DOM 与样式，只有真实渲染引擎才能给出与导出 HTML 一致的结果，
 * 所以 Host 自己起一个无头实例，全程走 DevTools 协议，不写临时 HTML 文件：
 * 启动 → 读 `DevToolsActivePort` → `/json/list` → WebSocket → `Page.setDocumentContent`
 * → 字体与排版就绪 → 量出内容宽高 → `Emulation.setDeviceMetricsOverride` → `Page.captureScreenshot`。
 *
 * 每一步失败都带阶段显式抛出 {@link ScreenshotError}：截图是重操作，静默产出空图或半张图
 * 会让用户拿到坏产物还以为是成功。
 */
/** 截图的默认设备像素比：导出图要能看清 2 倍屏上的文字与图标。 */
export declare const DEFAULT_DEVICE_SCALE_FACTOR = 2;
/**
 * 默认总时限。浏览器侧的请求超时是 60 秒，这里留出余量，
 * 让「宿主渲染超时」先以阶段化失败返回，而不是让浏览器先放弃。
 */
export declare const DEFAULT_TIMEOUT_MS = 30000;
/** 失败阶段；浏览器侧把它直接写进状态行，用来区分是环境问题还是页面问题。 */
export type ScreenshotStage = 'resolve-runtime' | 'launch-chromium' | 'connect-devtools' | 'inject-document' | 'measure-page' | 'capture' | 'renderer-crashed' | 'timeout' | 'cancelled';
export declare class ScreenshotError extends Error {
    readonly stage: ScreenshotStage;
    constructor(stage: ScreenshotStage, message: string, options?: ErrorOptions);
}
export interface ScreenshotOptions {
    html: string;
    /** Chromium 可执行文件；缺省按 ms-playwright 缓存与 PATH 自动探测。 */
    chromiumPath?: string;
    /** 额外的共享库目录（缺 libgbm 之类时用）；缺省用 `~/.dsh/tools/chromium-libs`，不存在就不动 `LD_LIBRARY_PATH`。 */
    chromiumLibPath?: string;
    /** 设备像素比：图片像素 = 内容 CSS 像素 × 该值。 */
    deviceScaleFactor: number;
    /** 整条链路的总时限，含启动与渲染。 */
    timeoutMs: number;
    /** 请求取消信号：浏览器断开后不再白跑一次渲染。 */
    signal?: AbortSignal;
}
/**
 * 把归档页 HTML 渲染成 PNG 字节。
 * @param options - 归档页、渲染参数与取消信号。
 * @returns PNG 字节；尺寸与内容不符、Chromium 报错或超时都会抛出 {@link ScreenshotError}。
 */
export declare function captureScreenshot(options: ScreenshotOptions): Promise<Buffer>;
//# sourceMappingURL=screenshot.d.ts.map