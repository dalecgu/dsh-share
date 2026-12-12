import type { Context } from '@deepseek-ai/cordis';
import { type ShareHostOptions } from './host.ts';
export declare const name = "dsh-share";
/** Client 半运行在 Web；Host 半只注册路由，不渲染任何内容。 */
export declare const inject: string[];
/**
 * 部署级可调值，全部可省略：路径缺省自动探测，数值缺省见 {@link ShareHostOptions}。
 * 放在配置里而不是写死常量，`cordis.patch.yml` 就能按机器覆盖 Chromium 位置与截图口径。
 */
export type Config = ShareHostOptions;
/**
 * 插件配置的 Standard Schema 声明：DSH 的 Loader 启动前按它校验 `cordis.patch.yml` 里的 config，
 * 写错类型或越界时直接报配置错误，而不是被静默忽略。
 *
 * 这里不 import `@deepseek-ai/schemastery`：它是 DSH 侧的 peer，本包依赖清单里没有，
 * 引入会把 DSH 的依赖再打一份进 `lib/index.js`，而 Loader 只要求 `~standard` 这一个接口。
 */
export declare const Config: {
    '~standard': {
        vendor: string;
        version: number;
        validate: typeof validateConfig;
    };
};
export declare function apply(ctx: Context, config?: ShareHostOptions): void;
type ConfigIssues = Array<{
    message: string;
    path: string[];
}>;
/**
 * 校验并规整插件配置。
 * @param value - `cordis.patch.yml` 里给出的 config。
 * @returns 只含已知字段的配置，或逐字段的问题列表。
 */
declare function validateConfig(value: unknown): {
    value: ShareHostOptions;
} | {
    issues: ConfigIssues;
};
export {};
//# sourceMappingURL=index.d.ts.map