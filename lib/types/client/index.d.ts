import type { Context } from '@deepseek-ai/cordis';
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store';
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { type ReactElement } from 'react';
import { type ShareRuntime, type ShareSelectionSnapshot } from './runtime.ts';
export declare const name = "dsh-share/client";
export declare const inject: string[];
interface ShareRuntimeInjected {
    hooks: {
        shareLocale: ObservableSnapshot<LocaleSnapshot>;
        shareSelection: ObservableSnapshot<ShareSelectionSnapshot>;
    };
    shareRuntime: ShareRuntime;
}
export type ShareActionProps = PropsRuntime<'conversation.chat.assistant-actions'> & InjectFace<ShareRuntimeInjected>;
export type ShareConversationActionProps = PropsRuntime<'conversation.session.header.utilities'> & InjectFace<ShareRuntimeInjected>;
/** 官方 assistant-actions 插槽中的分享入口。 */
export declare function ShareAction({ sessionId, shareRuntime, useShareLocale, useSessions, }: ShareActionProps): ReactElement;
/** 官方 Session Header 右侧 utilities 插槽中的多轮分享入口。 */
export declare function ShareConversationAction({ sessionId, shareRuntime, useShareLocale, useShareSelection, useSessions, }: ShareConversationActionProps): ReactElement;
export declare function apply(ctx: Context): void;
export { createShareMarkdown } from './markdown.ts';
export { findTurnContent, findTurnContentFromAction } from './dom.ts';
export { createShareRuntime, type InstallOptions, type ShareRuntime, type ShareSelectionSnapshot, UNRESOLVED_TURN, } from './runtime.ts';
export { DEFAULT_SHARE_SETTINGS, loadShareSettings, saveShareSettings, type ShareSettings, } from './settings.ts';
//# sourceMappingURL=index.d.ts.map