import type { Context } from '@deepseek-ai/cordis'
import { applyShareHost, type ShareHostOptions } from './host.ts'

export const name = 'dsh-share'

/** Client 半运行在 Web；Host 半只注册路由，不渲染任何内容。 */
export const inject = ['connection']

/**
 * 部署级可调值，全部可省略：路径缺省自动探测，数值缺省见 {@link ShareHostOptions}。
 * 放在配置里而不是写死常量，`cordis.patch.yml` 就能按机器覆盖 Chromium 位置与截图口径。
 */
export type Config = ShareHostOptions

/**
 * 插件配置的 Standard Schema 声明：DSH 的 Loader 启动前按它校验 `cordis.patch.yml` 里的 config，
 * 写错类型或越界时直接报配置错误，而不是被静默忽略。
 *
 * 这里不 import `@deepseek-ai/schemastery`：它是 DSH 侧的 peer，本包依赖清单里没有，
 * 引入会把 DSH 的依赖再打一份进 `lib/index.js`，而 Loader 只要求 `~standard` 这一个接口。
 */
export const Config = {
  '~standard': {
    vendor: 'dsh-share',
    version: 1,
    validate: validateConfig,
  },
}

export function apply(ctx: Context, config: ShareHostOptions = {}): void {
  applyShareHost(ctx, config)
}

type ConfigIssues = Array<{ message: string, path: string[] }>

/**
 * 校验并规整插件配置。
 * @param value - `cordis.patch.yml` 里给出的 config。
 * @returns 只含已知字段的配置，或逐字段的问题列表。
 */
function validateConfig(value: unknown): { value: ShareHostOptions } | { issues: ConfigIssues } {
  if (value === undefined || value === null) return { value: {} }
  if (typeof value !== 'object') return { issues: [{ message: 'the dsh-share config must be an object', path: [] }] }
  const source = value as Record<string, unknown>
  const config: ShareHostOptions = {}
  const issues: ConfigIssues = []
  for (const key of ['chromiumPath', 'chromiumLibPath'] as const) {
    const raw = source[key]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || raw.trim() === '') {
      issues.push({ message: `${key} must be a non-empty path string`, path: [key] })
      continue
    }
    config[key] = raw
  }
  const scale = source['deviceScaleFactor']
  if (scale !== undefined) {
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || scale > 4) {
      issues.push({ message: 'deviceScaleFactor must be a number greater than 0 and at most 4', path: ['deviceScaleFactor'] })
    } else {
      config.deviceScaleFactor = scale
    }
  }
  const timeout = source['timeoutMs']
  if (timeout !== undefined) {
    if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout <= 0) {
      issues.push({ message: 'timeoutMs must be a positive integer', path: ['timeoutMs'] })
    } else {
      config.timeoutMs = timeout
    }
  }
  return issues.length > 0 ? { issues } : { value: config }
}
