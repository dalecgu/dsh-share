// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createShareHtml } from '../src/client/html.ts'
import type { ShareMessage } from '../src/client/content.ts'
import { DEFAULT_SHARE_SETTINGS } from '../src/client/settings.ts'
import { cloneForArchive } from '../src/client/message.ts'
import { ARCHIVE_STYLE } from '../src/client/html-style.ts'

function message(html: string, role: 'user' | 'assistant' = 'user'): ShareMessage {
  const element = document.createElement('div')
  element.className = '_message_f8d1'
  element.dataset.chatFlowKind = role === 'user' ? 'user' : 'assistant-step'
  element.innerHTML = html
  return { elements: [element], omittedBefore: 0, order: 1, role, turn: 1 }
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

function imageFetcher(bytes = [1, 2, 3], type = 'image/png') {
  return vi.fn(async () => new Response(new Uint8Array(bytes), { headers: { 'content-type': type } }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  document.body.removeAttribute('style')
  document.body.removeAttribute('data-ds-dark-theme')
  for (const name of ['platform', 'inputModality', 'dsThemeSource']) delete document.documentElement.dataset[name]
  document.documentElement.removeAttribute('style')
})

describe('保真归档页', () => {
  it('原样保留宿主类名、data-plugin 锚点与内联样式，不按白名单重建', async () => {
    const entry = message('<div class="_bubble_q7" data-plugin="@deepseek-ai/dsh-client-ui-chat" style="max-width:calc(var(--dsh-chat-content-width) * .7)"><span class="_text_z1">文本</span><custom-node data-role="x">自定义</custom-node></div>')
    const result = await createShareHtml(document, [entry], 'zh', DEFAULT_SHARE_SETTINGS)
    const parsed = parse(result.html)
    const bubble = parsed.querySelector<HTMLElement>('._bubble_q7')!
    expect(bubble).not.toBeNull()
    expect(bubble.getAttribute('data-plugin')).toBe('@deepseek-ai/dsh-client-ui-chat')
    expect(bubble.style.getPropertyValue('max-width')).toContain('var(--dsh-chat-content-width)')
    expect(parsed.querySelector('._text_z1')).not.toBeNull()
    expect(parsed.querySelector('custom-node')).not.toBeNull()
    // 消息节点的排版交给宿主样式表，导出不再补 0 边距或 100% 宽度。
    expect(parsed.querySelector('._message_f8d1')!.getAttribute('style')).toBeNull()
  })

  it('按文档顺序内联全部宿主样式表，归档样式排在最后', async () => {
    const first = document.createElement('style')
    first.dataset.plugin = '@pkg/a'
    first.textContent = '.a{color:red}'
    const second = document.createElement('style')
    second.dataset.plugin = '@pkg/b'
    second.textContent = '.b{color:blue}'
    document.head.append(first, second)
    const result = await createShareHtml(document, [message('<p>内容</p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    const parsed = parse(result.html)
    const styles = [...parsed.head.querySelectorAll('style')]
    const host = styles.filter(style => style.hasAttribute('data-dsh-archive-host'))
    expect(host.map(style => style.textContent)).toEqual(['.a{color:red}', '.b{color:blue}'])
    expect(styles.at(-1)!.hasAttribute('data-dsh-archive-style')).toBe(true)
    expect(styles.at(-1)!.textContent).toBe(ARCHIVE_STYLE)
  })

  it('壳层样式表按自身地址解析字体，插件内联表按文档基准解析', async () => {
    const sheetUrl = 'https://host.test/assets/index-B-Ft6Qw2.css'
    const fontUrl = 'https://host.test/assets/fonts/montserrat-regular.woff2'
    const pluginImage = new URL('./assets/running-whale.png', document.baseURI).href
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = sheetUrl
    document.head.append(link)
    const plugin = document.createElement('style')
    plugin.dataset.plugin = '@deepseek-ai/dsh-client-ui-chat'
    plugin.textContent = '.x{background:url(./assets/running-whale.png)}'
    document.head.append(plugin)
    const fetcher = vi.fn(async (input: string) => {
      if (input === sheetUrl) return new Response('@font-face{font-family:M;src:url(./fonts/montserrat-regular.woff2) format("woff2")}', { headers: { 'content-type': 'text/css' } })
      if (input === fontUrl) return new Response(new Uint8Array([9, 9]), { headers: { 'content-type': 'font/woff2' } })
      if (input === pluginImage) return new Response(new Uint8Array([7]), { headers: { 'content-type': 'image/png' } })
      throw new Error(`unexpected ${input}`)
    })
    vi.stubGlobal('fetch', fetcher)
    const result = await createShareHtml(document, [message('<p>内容</p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    expect(fetcher).toHaveBeenCalledWith(fontUrl, expect.objectContaining({ credentials: 'omit' }))
    expect(fetcher).toHaveBeenCalledWith(pluginImage, expect.objectContaining({ credentials: 'omit' }))
    expect(result.html).toContain('data:font/woff2;base64,CQk=')
    expect(result.html).toContain('data:image/png;base64,Bw==')
    expect(result.html).not.toContain('host.test')
    expect(result.missingImages).toBe(0)
  })

  it('复制页面级主题、平台与 body 上全部内联变量', async () => {
    document.documentElement.lang = 'zh-CN'
    document.documentElement.dataset.platform = 'darwin'
    document.documentElement.dataset.dsThemeSource = 'dark'
    document.documentElement.dataset.inputModality = 'keyboard'
    document.documentElement.style.setProperty('color-scheme', 'dark')
    document.body.setAttribute('data-ds-dark-theme', '')
    document.body.style.setProperty('--dsw-alias-bg-base', '#151517')
    document.body.style.setProperty('--dsh-content-font-size', '15px')
    document.body.style.setProperty('--dsh-font-family-text', '"PingFang SC", sans-serif')
    const result = await createShareHtml(document, [message('<p>内容</p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    const parsed = parse(result.html)
    expect(parsed.documentElement.getAttribute('lang')).toBe('zh-CN')
    expect(parsed.documentElement.getAttribute('data-platform')).toBe('darwin')
    expect(parsed.documentElement.getAttribute('data-ds-theme-source')).toBe('dark')
    expect(parsed.documentElement.getAttribute('data-input-modality')).toBe('keyboard')
    expect(parsed.documentElement.style.getPropertyValue('color-scheme')).toBe('dark')
    expect(parsed.body.hasAttribute('data-ds-dark-theme')).toBe(true)
    expect(parsed.body.style.getPropertyValue('--dsw-alias-bg-base')).toBe('#151517')
    expect(parsed.body.style.getPropertyValue('--dsh-content-font-size')).toBe('15px')
    expect(parsed.body.style.getPropertyValue('--dsh-font-family-text')).toBe('"PingFang SC", sans-serif')
  })

  it('保留会话祖先链，把宽度变量钉在归档页上', async () => {
    document.body.innerHTML = `
      <div data-conversation-content="" style="--dsh-conversation-column-width: 1000px">
        <div data-conversation-scroll="" class="_scroll_s1">
          <div class="_frame_f1"><div class="_root_r1"><div class="_scroll_s2">
            <div class="_column_c1" style="--dsh-chat-content-width: 748px">
              <div data-chat-flow-kind="user" class="_row_u1"><p>宿主消息</p></div>
            </div>
          </div></div></div>
        </div>
      </div>`
    const result = await createShareHtml(document, [message('<p>导出消息</p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    const parsed = parse(result.html)
    const column = parsed.querySelector('._column_c1')!
    expect(column).not.toBeNull()
    expect(column.querySelector('[data-chat-flow-kind="user"]')!.textContent).toBe('导出消息')
    expect(column.querySelectorAll('[data-chat-flow-kind]')).toHaveLength(1)
    expect(parsed.querySelector('[data-conversation-content]')!.getAttribute('style'))
      .toContain('--dsh-conversation-column-width: 1000px')
    expect(parsed.documentElement.style.getPropertyValue('--dsh-chat-content-width')).toBe('748px')
    expect(parsed.querySelector('[data-dsh-archive-plain]')).toBeNull()
    expect(parsed.body.textContent).not.toContain('宿主消息')
  })

  it('带上宿主图标 sprite，让 use 引用继续解析', async () => {
    document.body.innerHTML = '<svg data-dsh-icon-sprite="" style="position:absolute;width:0;height:0"><symbol id="dsw-icon-a"><path d="M0 0h1"/></symbol></svg>'
    const result = await createShareHtml(document, [message('<svg class="_icon_i1"><use href="#dsw-icon-a"></use></svg>')], 'zh', DEFAULT_SHARE_SETTINGS)
    const parsed = parse(result.html)
    expect(parsed.querySelector('svg[data-dsh-icon-sprite] symbol#dsw-icon-a')).not.toBeNull()
    expect(parsed.querySelector('use')!.getAttribute('href')).toBe('#dsw-icon-a')
    expect(parsed.body.firstElementChild!.hasAttribute('data-dsh-icon-sprite')).toBe(true)
  })

  it('把 blob 图片读成 data URI，并去掉 srcset 与行内事件', async () => {
    const blob = 'blob:http://localhost:3000/6f1c'
    const fetcher = imageFetcher()
    vi.stubGlobal('fetch', fetcher)
    const result = await createShareHtml(document, [message('<p><img class="_img" src="' + blob + '" srcset="a 2x" onerror="evil()"></p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    expect(fetcher).toHaveBeenCalledWith(blob, expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }))
    const parsed = parse(result.html)
    expect(parsed.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AQID')
    expect(parsed.querySelector('img')!.hasAttribute('srcset')).toBe(false)
    expect(parsed.querySelector('img')!.className).toBe('_img')
    expect(result.html).not.toMatch(/onerror|srcset/)
    expect(result.missingImages).toBe(0)
  })

  it('资源读取失败时保留正文、留可见占位并计数', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const result = await createShareHtml(document, [message('<p>保留正文</p><img src="https://example.org/a.png">', 'assistant')], 'zh', { hideProcess: false })
    expect(result.missingImages).toBe(1)
    expect(result.html).toContain('保留正文')
    expect(result.html).not.toContain('https://example.org/a.png')
    expect(result.html).toContain('[图片未能内嵌]')
    expect(result.html).toContain('1 项资源未能内嵌')
  })

  it('超出单资源预算时停止读取并降级为占位', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } })))
    const result = await createShareHtml(document, [message('<img src="https://example.org/large">')], 'zh', DEFAULT_SHARE_SETTINGS)
    expect(result.missingImages).toBe(1)
    expect(result.html).not.toContain('<img')
    expect(result.html).toContain('[图片未能内嵌]')
  })

  it.each(['image/svg+xml', 'text/html'])('拒绝非栅格资源 %s 并保留明确占位', async (type) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('untrusted', { headers: { 'content-type': type } })))
    const result = await createShareHtml(document, [message('<img src="https://example.org/a">')], 'en', DEFAULT_SHARE_SETTINGS)
    expect(result.missingImages).toBe(1)
    expect(result.html).toContain('[Image could not be embedded]')
    expect(result.html).not.toContain('untrusted')
  })

  it('不携带可执行节点、行内事件、危险链接或远程引用', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const entry = message(`<script>evil()</script><iframe src="https://evil.test"></iframe><svg onload="evil()"></svg><style>body{background:url(https://evil.test)}</style><p onclick="evil()" style="background-image:url(https://evil.test/a.png)">文本</p><a href="javascript:evil()">a</a><a href="https://example.org/docs">正常链接</a><img src="file:///private/secret">`)
    const result = await createShareHtml(document, [entry], 'en', DEFAULT_SHARE_SETTINGS)
    expect(result.html).not.toMatch(/evil\(|javascript:|file:\/\/\/private/)
    const parsed = parse(result.html)
    expect(parsed.querySelectorAll('script,iframe,[onclick],[onload],[srcdoc]')).toHaveLength(0)
    expect(parsed.querySelectorAll('head style[data-plugin]')).toHaveLength(0)
    expect([...parsed.querySelectorAll('a[href]')].map(anchor => anchor.getAttribute('href'))).toEqual(['https://example.org/docs'])
    // 消息里的内联引用同样被换成空资源，归档页不会去加载它。
    expect(result.html).not.toContain('evil.test')
    expect((parsed.querySelector('p') as HTMLElement).getAttribute('style') ?? '').not.toContain('evil.test')
    // 两个引用都取不到：一个不受支持的文件地址，一个读失败的内联背景图。
    expect(result.missingImages).toBe(2)
    // 归档页的策略只放行内联样式与 data URI，字体不被挡住，远程资源一律不允许。
    const policy = parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!
    expect(policy).toContain("style-src 'unsafe-inline'")
    expect(policy).toContain('font-src data:')
    expect(policy).toContain("default-src 'none'")
    expect(policy).not.toContain('script-src')
    expect(parsed.body.textContent).toContain('文本')
  })

  it('样式表里取不到的引用换成空资源并计数', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const style = document.createElement('style')
    style.dataset.plugin = '@pkg/a'
    style.textContent = '.x{background:url(./assets/missing.png)}'
    document.head.append(style)
    const result = await createShareHtml(document, [message('<p>内容</p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    expect(result.html).toContain('background:url(data:,)')
    expect(result.html).not.toContain('assets/missing.png')
    expect(result.missingImages).toBe(1)
  })

  it('字体按扩展名判定类型，静态服务报 octet-stream 也能内嵌', async () => {
    const font = 'https://host.test/plugins/dsh-share/assets/montserrat-regular.woff2'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'application/octet-stream' } })))
    const style = document.createElement('style')
    style.dataset.plugin = '@deepseek-ai/dsh-client-ui-theme'
    style.textContent = `@font-face{font-family:Montserrat;src:url(${font}) format("woff2")}`
    document.head.append(style)
    const result = await createShareHtml(document, [message('<p>内容</p>')], 'zh', DEFAULT_SHARE_SETTINGS)
    expect(result.html).toContain('data:font/woff2;base64,AQI=')
    expect(result.missingImages).toBe(0)
  })

  it('交互控件改为不可交互，但不改布局', async () => {
    const source = document.createElement('div')
    source.className = '_row_r2'
    source.dataset.chatFlowKind = 'assistant-step'
    source.innerHTML = '<div class="_actions_a1" style="opacity:.6"><button class="_btn_b1">复制</button></div><p>回答</p>'
    const clone = cloneForArchive(source)
    expect((clone.querySelector('._btn_b1') as HTMLElement).className).toBe('_btn_b1')
    expect(clone.getAttribute('style')).toBeNull()
    expect((clone.querySelector('._actions_a1') as HTMLElement).style.opacity).toBe('0.6')
    const result = await createShareHtml(document, [{ elements: [source], omittedBefore: 0, order: 1, role: 'assistant', turn: 1 }], 'zh', DEFAULT_SHARE_SETTINGS)
    const parsed = parse(result.html)
    expect(parsed.querySelector('[data-dsh-archive-root]')!.hasAttribute('inert')).toBe(true)
    expect(parsed.querySelector('._btn_b1')).not.toBeNull()
    expect(ARCHIVE_STYLE).toContain('[data-dsh-archive-root] :is(button,input,select,textarea,summary){pointer-events:none')
  })

  it('遵守不展示过程设置，并在异步读取前固定内容', async () => {
    const reasoning = document.createElement('div')
    reasoning.dataset.chatFlowKind = 'assistant-step'
    reasoning.innerHTML = '<div data-variant="think">推理</div><p>最终回答</p>'
    const pending = createShareHtml(document, [{ elements: [reasoning], omittedBefore: 2, order: 3, role: 'assistant', turn: 3 }], 'zh', { hideProcess: true })
    reasoning.textContent = '后续更新'
    const result = await pending
    expect(result.html).toContain('最终回答')
    expect(result.html).not.toMatch(/推理|后续更新/)
    expect(result.html).toContain('中间省略 2 组对话')
  })

  it('把宿主折叠的隐藏态归一成「全部展开」，静态页不留打不开的折叠', async () => {
    const answer = document.createElement('div')
    answer.className = '_answer_c3'
    answer.dataset.chatFlowKind = 'assistant-step'
    answer.innerHTML = `
      <div data-step-process-body hidden="until-found"><div data-step-process-content>
        <div data-variant="think" data-turn-process-inline hidden="until-found"><p>推理过程</p></div>
      </div></div>
      <div data-chat-flow-kind="assistant-step" data-turn-process-hidden hidden=""><p>过程正文</p></div>
      <p>最终回答</p>`
    const result = await createShareHtml(
      document,
      [{ elements: [answer], omittedBefore: 0, order: 1, role: 'assistant', turn: 1 }],
      'zh',
      { hideProcess: false },
    )
    const parsed = parse(result.html)
    expect(parsed.querySelector('[data-dsh-archive-root] [hidden]')).toBeNull()
    expect(parsed.querySelector('[data-dsh-archive-root] [data-turn-process-hidden]')).toBeNull()
    expect(parsed.body.textContent).toContain('推理过程')
    expect(parsed.body.textContent).toContain('过程正文')
    expect(parsed.body.textContent).toContain('最终回答')
  })

  it('归档样式只补页面级行为，不复刻会话排版', () => {
    expect(ARCHIVE_STYLE.length).toBeLessThan(1600)
    expect(ARCHIVE_STYLE).not.toContain('border-radius:var(--dsw-radius')
    expect(ARCHIVE_STYLE).not.toContain('.content')
    expect(ARCHIVE_STYLE).not.toContain('blockquote')
    expect(ARCHIVE_STYLE).toContain('[data-dsh-archive-plain]')
    expect(ARCHIVE_STYLE).toContain('height:auto')
  })
})
