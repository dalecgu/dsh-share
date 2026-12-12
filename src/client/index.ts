import type { Context } from '@deepseek-ai/cordis'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
// 只引类型：合并出 `ctx.sessions` 这份会话服务。
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { IconShareOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { createElement, Fragment, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react'
import { normalizeShareLocale, t } from './i18n.ts'
import { findActionTurn } from './dom.ts'
import {
  createShareRuntime,
  type ShareRuntime,
  type ShareSelectionSnapshot,
  UNRESOLVED_TURN,
} from './runtime.ts'
import type { ShareHistory } from './normalize.ts'

export const name = 'dsh-share/client'
export const inject = ['slots', 'locale', 'sessions']

/** 会话服务的 id 是品牌化类型，本插件对外只流转字符串。 */
type SessionLookupId = Parameters<Context['sessions']['binding']>[0]

interface ShareRuntimeInjected {
  hooks: {
    shareLocale: ObservableSnapshot<LocaleSnapshot>
    shareSelection: ObservableSnapshot<ShareSelectionSnapshot>
  }
  shareRuntime: ShareRuntime
}

export type ShareActionProps =
  PropsRuntime<'conversation.chat.assistant-actions'>
  & InjectFace<ShareRuntimeInjected>

export type ShareConversationActionProps =
  PropsRuntime<'conversation.session.header.utilities'>
  & InjectFace<ShareRuntimeInjected>

/** 官方 assistant-actions 插槽中的分享入口。 */
export function ShareAction({
  sessionId, shareRuntime, useShareLocale, useSessions,
}: ShareActionProps): ReactElement {
  const conversationTitle = useSessions(snapshot => snapshot.byId[sessionId]?.title)
  const strings = t(normalizeShareLocale(useShareLocale(snapshot => snapshot.active)))
  const button = createElement('button',
    {
      type: 'button',
      'data-dsh-share-button': '',
      'aria-label': strings.share,
      onClick: (event: ReactMouseEvent<HTMLButtonElement>) => {
        const source = event.currentTarget
        const turn = findActionTurn(source)
        // Pointer activation must not become the dialog's focus-return target.
        if (event.detail > 0) source.blur()
        if (turn === undefined) {
          // 连轮次座位都找不到：范围仍按「只这一组」，由运行时把缺失写进状态行。
          console.warn('[dsh-share] 单轮分享按钮定位不到所属轮次，不预选任何对话', {
            sessionId: String(sessionId),
            hasTurnTail: source.closest('[data-turn-tail]') !== null,
            hasTurnRow: source.closest('[data-chat-turn]') !== null,
          })
          shareRuntime.enterSelection(String(sessionId), source, UNRESOLVED_TURN, conversationTitle)
          return
        }
        shareRuntime.enterSelection(String(sessionId), source, turn, conversationTitle)
      },
    },
    createElement(IconShareOutlineRegular, { size: 16 }),
  )
  return createElement(Tooltip, { label: strings.shareTooltip, side: 'bottom', children: button })
}

/** 官方 Session Header 右侧 utilities 插槽中的多轮分享入口。 */
export function ShareConversationAction({
  sessionId, shareRuntime, useShareLocale, useShareSelection, useSessions,
}: ShareConversationActionProps): ReactElement {
  const conversationTitle = useSessions(snapshot => snapshot.byId[sessionId]?.title)
  const strings = t(normalizeShareLocale(useShareLocale(snapshot => snapshot.active)))
  const selectionActive = useShareSelection(snapshot => snapshot.active)
  if (selectionActive) return createElement(Fragment)
  const button = createElement('button', {
      type: 'button',
      'data-dsh-share-conversation': '',
      'aria-label': strings.shareConversation,
      onClick: (event: ReactMouseEvent<HTMLButtonElement>) => {
        if (event.detail > 0) event.currentTarget.blur()
        shareRuntime.enterSelection(String(sessionId), event.currentTarget, undefined, conversationTitle)
      },
    }, createElement(IconShareOutlineRegular, { size: 16 }))
  return createElement(Tooltip, { label: strings.shareConversation, side: 'bottom', children: button })
}

export function apply(ctx: Context): void {
  let sharedRuntime: ShareRuntime | undefined
  let registrations = 0
  /**
   * 归档页要覆盖整段会话，需要宿主把更早的历史灌进页面。
   * 加载器由会话服务提供（`loadOlder` 自带串行约束），这里只把它折成页面推进所需的三件事。
   */
  const historyFor = (sessionId: string): ShareHistory | undefined => {
    const binding = ctx.sessions.binding(sessionId as SessionLookupId)
    if (binding === undefined) return undefined
    const session = binding.session
    return {
      failed: () => session.getSnapshot().historyLoadStatus === 'error',
      hasMore: () => session.getSnapshot().hasMore,
      loadOlder: () => session.loadOlder(),
    }
  }
  const runtimeForRegistration = (): ShareRuntime => {
    sharedRuntime ??= createShareRuntime(document, {
      getLocale: () => normalizeShareLocale(ctx.locale.getLocale().active),
      history: historyFor,
      subscribeLocale: listener => ctx.locale.subscribe(listener),
    })
    return sharedRuntime
  }
  const injectFace = (sessionId: unknown): ShareRuntimeInjected => {
    const runtime = runtimeForRegistration()
    return {
      hooks: {
        shareLocale: ctx.locale,
        shareSelection: runtime.selectionFor(String(sessionId)),
      },
      shareRuntime: runtime,
    }
  }
  const cleanup = (disposeRegistration: () => void): (() => void) => {
    registrations += 1
    return () => {
      disposeRegistration()
      registrations -= 1
      if (registrations === 0) {
        sharedRuntime?.dispose()
        sharedRuntime = undefined
      }
    }
  }
  ctx.slots.inject('conversation.chat.assistant-actions', () => {
    const disposeRegistration = ctx.slots.register({
      name: 'conversation.chat.assistant-actions',
      id: 'share',
      order: 20,
      inject: injectFace,
    }, ShareAction)
    return cleanup(disposeRegistration)
  })
  ctx.slots.inject('conversation.session.header.utilities', () => {
    const disposeRegistration = ctx.slots.register({
      name: 'conversation.session.header.utilities',
      id: 'share-conversation',
      order: -10,
      inject: injectFace,
    }, ShareConversationAction)
    return cleanup(disposeRegistration)
  })
}

export { createShareMarkdown } from './markdown.ts'
export { findTurnContent, findTurnContentFromAction } from './dom.ts'
export {
  createShareRuntime,
  type InstallOptions,
  type ShareRuntime,
  type ShareSelectionSnapshot,
  UNRESOLVED_TURN,
} from './runtime.ts'
export {
  DEFAULT_SHARE_SETTINGS,
  loadShareSettings,
  saveShareSettings,
  type ShareSettings,
} from './settings.ts'
