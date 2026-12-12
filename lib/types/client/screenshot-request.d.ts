/**
 * 归档页截图链路：把保真归档页的 HTML 交给宿主的截图路由，由宿主侧的 Chromium 渲染成一张 PNG 回传。
 * 浏览器端只负责发请求和校验产物，不再抓取屏幕，也不再依赖 Region Capture 之类的选区能力。
 */
/** 失败阶段：`fetch` 网络层，`http` 非 2xx，`payload` 不是 PNG，`timeout` 超时，`abort` 导出已取消。 */
export type ShareScreenshotStage = 'fetch' | 'http' | 'payload' | 'timeout' | 'abort';
/**
 * 截图失败。
 * `message` 自带阶段、尝试次数与 HTTP 状态，状态行直接显示即可定位。
 */
export declare class ShareScreenshotError extends Error {
    readonly details: {
        attempts: number;
        stage: ShareScreenshotStage;
        status?: number;
    };
    constructor(reason: string, details: ShareScreenshotError['details']);
}
/**
 * 把归档页 HTML 渲染成 PNG。
 * @param html - 归档页完整 HTML；Host 用它启动渲染，不需要浏览器再拼一份。
 * @param signal - 导出取消信号。
 * @returns 宿主回传的 PNG 字节。
 */
export declare function requestShareScreenshot(html: string, signal?: AbortSignal): Promise<Blob>;
//# sourceMappingURL=screenshot-request.d.ts.map