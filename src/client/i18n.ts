export type ShareLocale = 'zh' | 'en'

export function normalizeShareLocale(locale: string): ShareLocale {
  return locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export interface Translation {
  share: string
  shareTooltip: string
  shareConversation: string
  cancelSelection: string
  selectAll: string
  selectedCount(count: number): string
  selectTurn: string
  unselectTurn: string
  hideProcess: string
  turnUnavailable: string
  image: string
  markdownExporting: string
  htmlExporting: string
  imageExporting: string
  imageRendering: string
  historyLoading(pages: number): string
  historyUnavailable: string
  archiveNormalizing: string
  markdownFailed(detail: string): string
  htmlFailed(detail: string): string
  imageFailed(detail: string): string
  missingAssets: string
}
export function getDocumentLocale(document: Document): ShareLocale {
  return normalizeShareLocale(document.documentElement.lang)
}

export function t(locale: ShareLocale): Translation {
  if (locale === 'zh') {
    return {
      share: '分享当前问答',
      shareTooltip: '分享',
      shareConversation: '分享对话',
      cancelSelection: '取消',
      selectAll: '全选',
      selectedCount: count => `已选择 ${count} 组对话`,
      selectTurn: '选择这组对话',
      unselectTurn: '取消选择这组对话',
      hideProcess: '不展示过程',
      turnUnavailable: '未定位到这一轮对话：请改用会话入口分享整段',
      image: '图片',
      markdownExporting: '正在读取会话原文…',
      htmlExporting: '正在生成归档页…',
      imageExporting: '正在生成图片…',
      imageRendering: '正在渲染图片…',
      historyLoading: pages => `正在补载更早的对话…（第 ${pages} 页）`,
      historyUnavailable: '未加载更早的对话：仅导出当前窗口',
      archiveNormalizing: '正在整理完整内容…',
      markdownFailed: detail => `Markdown 导出失败：${detail}`,
      htmlFailed: detail => `HTML 导出失败：${detail}`,
      imageFailed: detail => `图片导出失败：${detail}`,
      missingAssets: '部分资源无法内嵌，已在归档页中标记。',
    }
  }
  return {
    share: 'Share this Q&A',
    shareTooltip: 'Share',
    shareConversation: 'Share conversation',
    cancelSelection: 'Cancel',
    selectAll: 'Select all',
    selectedCount: count => `${count} conversation ${count === 1 ? 'group' : 'groups'} selected`,
    selectTurn: 'Select this conversation group',
    unselectTurn: 'Unselect this conversation group',
    hideProcess: 'Hide process',
    turnUnavailable: 'Could not locate this turn: share the whole conversation from the header instead',
    image: 'Image',
    markdownExporting: 'Reading the session transcript…',
    htmlExporting: 'Generating the archive page…',
    imageExporting: 'Generating the image…',
    imageRendering: 'Rendering the image…',
    historyLoading: pages => `Loading older conversation… (page ${pages})`,
    historyUnavailable: 'Older conversation not loaded: exporting the current window only',
    archiveNormalizing: 'Preparing the complete content…',
    markdownFailed: detail => `Could not export Markdown: ${detail}`,
    htmlFailed: detail => `Could not export HTML: ${detail}`,
    imageFailed: detail => `Could not export the image: ${detail}`,
    missingAssets: 'Some resources could not be embedded and are marked in the archive page.',
  }
}
