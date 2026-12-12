import { expect, it } from 'vitest'
import { STYLE_TEXT } from '../src/client/styles.ts'

it('三种格式按钮共用次级样式，导出组靠右且取消占据窄屏最右列', () => {
  expect(STYLE_TEXT).toContain('[data-dsh-share-export-format] {\n  background: transparent;')
  // 导出组用 margin-left:auto 吃掉中间空白，格式按钮落在底栏右侧。
  expect(STYLE_TEXT).toContain('[data-dsh-share-export-group] { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }')
  expect(STYLE_TEXT).toContain('grid-template-columns: auto minmax(0, 1fr) auto;')
  expect(STYLE_TEXT).toContain('[data-dsh-share-selection-cancel] {\n    grid-column: 3;')
  // 图片是一等格式按钮，和另外两个格式按钮共用选择器与禁用态，没有专属样式。
  expect(STYLE_TEXT).toContain('[data-dsh-share-export-format]:disabled')
  expect(STYLE_TEXT).toContain('[data-dsh-share-export-format]:hover:not(:disabled)')
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-export-format="image"]')
  // 旧的格式菜单、单独下载按钮和独立「生成图片」入口保持移除。
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-format-trigger]')
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-selection-download]')
  expect(STYLE_TEXT).not.toContain('[data-dsh-share-selection-create]')
})
