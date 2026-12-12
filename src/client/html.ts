import type { ShareMessage } from './content.ts'
import type { ShareSettings } from './settings.ts'
import { createArchiveHtml } from './archive.ts'

/** 生成与原会话视图一致的保真归档页；实现见 `archive.ts`。 */
export async function createShareHtml(
  document: Document,
  messages: readonly ShareMessage[],
  locale: 'zh' | 'en',
  settings: ShareSettings,
): Promise<{ html: string, missingImages: number }> {
  return createArchiveHtml(document, messages, locale, settings)
}
