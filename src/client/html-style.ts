/**
 * 归档页自己的样式：只补宿主样式表不提供的页面级行为。
 * 会话排版全部来自宿主同一次构建的样式表，这里不复制任何会话布局规则。
 */
export const ARCHIVE_STYLE = `
html[data-dsh-archive]{background:var(--dsw-alias-bg-base,#fff)}
html[data-dsh-archive] body{height:auto;min-height:100%;background:var(--dsw-alias-bg-base,#fff);overscroll-behavior:none}
[data-dsh-archive-root]{display:block;min-width:0}
[data-dsh-archive-root][data-dsh-archive-plain]{display:flex;flex-direction:column;gap:24px;max-width:var(--dsh-chat-content-width,748px);margin:0 auto;padding:24px}
[data-dsh-archive-root] :is(button,input,select,textarea,summary){pointer-events:none;cursor:default}
[data-dsh-archive-omitted]{margin:16px 0;color:var(--dsw-alias-label-secondary,#666);font-size:13px;text-align:center}
[data-dsh-archive-notice]{margin:0 0 16px;padding:8px 12px;color:var(--dsw-alias-label-secondary,#666);font-size:12px;text-align:center}
[data-dsh-archive-missing]{display:inline-flex;align-items:center;justify-content:center;min-height:1.5em;padding:2px 8px;border:1px dashed var(--dsw-alias-border-l2,#ddd);border-radius:4px;color:var(--dsw-alias-label-secondary,#666);font-size:.875em}
`
