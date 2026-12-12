import { expect, it } from 'vitest'
import { STYLE_TEXT } from '../src/client/styles.ts'

it('格式按钮保持次级样式，导出组靠右且取消占据窄屏最右列', () => {
  expect(STYLE_TEXT).toContain('[data-dsh-share-export-format] {\n  background: transparent;')
  // 导出组用 margin-left:auto 吃掉中间空白，格式按钮落在底栏右侧。
  expect(STYLE_TEXT).toContain('[data-dsh-share-export-group] { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }')
  expect(STYLE_TEXT).toContain('grid-template-columns: auto minmax(0, 1fr) auto;')
  expect(STYLE_TEXT).toContain('[data-dsh-share-selection-cancel] {\n    grid-column: 3;')
  // 下拉格式菜单、单独下载按钮和生成图片按钮都已移除。
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-format-trigger]')
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-selection-download]')
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-selection-create]')
})
