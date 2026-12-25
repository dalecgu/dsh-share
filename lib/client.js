window.__ModuleLoader__.load({
	id: "dsh-share",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let _deepseek_ai_dsh_client_ui_primitives_client = require("@deepseek-ai/dsh-client-ui-primitives/client");
		let react = require("react");
		//#region src/client/i18n.ts
		function normalizeShareLocale(locale) {
			return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
		}
		function getDocumentLocale(document) {
			return normalizeShareLocale(document.documentElement.lang);
		}
		function t(locale) {
			if (locale === "zh") return {
				share: "分享当前问答",
				shareTooltip: "分享",
				shareConversation: "分享对话",
				cancelSelection: "取消",
				selectAll: "全选",
				selectedCount: (count) => `已选择 ${count} 项`,
				selectQuestion: "选择提问",
				unselectQuestion: "取消选择提问",
				selectAnswer: "选择回答",
				unselectAnswer: "取消选择回答",
				hideProcess: "不展示过程",
				turnUnavailable: "未定位到这一轮对话：请改用会话入口分享整段",
				image: "图片",
				markdownExporting: "正在读取会话原文…",
				htmlExporting: "正在生成归档页…",
				imageExporting: "正在生成图片…",
				imageRendering: "正在渲染图片…",
				historyLoading: (pages) => `正在补载更早的对话…（第 ${pages} 页）`,
				archiveNormalizing: "正在整理完整内容…",
				markdownFailed: (detail) => `Markdown 导出失败：${detail}`,
				htmlFailed: (detail) => `HTML 导出失败：${detail}`,
				imageFailed: (detail) => `图片导出失败：${detail}`
			};
			return {
				share: "Share this Q&A",
				shareTooltip: "Share",
				shareConversation: "Share conversation",
				cancelSelection: "Cancel",
				selectAll: "Select all",
				selectedCount: (count) => `${count} ${count === 1 ? "item" : "items"} selected`,
				selectQuestion: "Select question",
				unselectQuestion: "Unselect question",
				selectAnswer: "Select answer",
				unselectAnswer: "Unselect answer",
				hideProcess: "Hide process",
				turnUnavailable: "Could not locate this turn: share the whole conversation from the header instead",
				image: "Image",
				markdownExporting: "Reading the session transcript…",
				htmlExporting: "Generating the archive page…",
				imageExporting: "Generating the image…",
				imageRendering: "Rendering the image…",
				historyLoading: (pages) => `Loading older conversation… (page ${pages})`,
				archiveNormalizing: "Preparing the complete content…",
				markdownFailed: (detail) => `Could not export Markdown: ${detail}`,
				htmlFailed: (detail) => `Could not export HTML: ${detail}`,
				imageFailed: (detail) => `Could not export the image: ${detail}`
			};
		}
		//#endregion
		//#region src/client/dom.ts
		const TURN_TAIL_SELECTOR = "[data-turn-tail]";
		/** 宿主给每个轮次座位都标了所属轮次；操作行被装到 turn-tail 之外时靠它定位本轮。 */
		const TURN_ROW_SELECTOR = "[data-chat-turn]";
		/** 折叠控件用 aria-expanded 表达展开状态，不依赖任何语言的按钮文案。 */
		const FOLD_TOGGLE_SELECTOR = "button[aria-expanded]";
		/** 受视口门控高亮的块：读文件卡片与围栏代码块的内容容器。 */
		const HIGHLIGHT_BLOCK_SELECTOR = "[data-read], [data-code-block-content]";
		/**
		* 一轮的输入座位：人工提问、轮内补充，以及通知与续跑唤起这一轮的触发记录。
		* 后两种轮次没有 user 座位，只按 user 判定会把整轮判成不可用。
		*/
		const PROMPT_KINDS = /* @__PURE__ */ new Set([
			"user",
			"steering",
			"turn-trigger"
		]);
		const ANSWER_KINDS = /* @__PURE__ */ new Set(["assistant-step", "tool-call"]);
		/** 座位上的轮次号；缺属性或不是数字时视为未标注，不用 NaN 参与比较。 */
		function turnAttribute(element, name) {
			const raw = element.dataset[name];
			if (raw === void 0 || raw === "") return void 0;
			const value = Number(raw);
			return Number.isFinite(value) ? value : void 0;
		}
		/** 立即克隆消息节点，后续滚动卸载原 DOM 也不会影响导出。 */
		function snapshotElements(elements) {
			return elements.map((element) => {
				return element.cloneNode(true);
			});
		}
		/**
		* 在用户勾选一轮的提问或回答时立即保存消息节点，避免后续滚动加载或视图切换影响导出内容。
		* tail 保留原节点引用，只用于判断会话顺序；真正渲染的问答均使用脱离页面的副本。
		*/
		function snapshotTurnContent(content) {
			return {
				prompts: snapshotElements(content.prompts),
				answers: snapshotElements(content.answers),
				tail: content.tail
			};
		}
		/**
		* 这里集中保存当前 DSH 页面结构的假设，方便上游 DOM 调整后只改一个地方。
		* 从 turn-tail 向前回溯本轮的座位，展开过程分组中的消息节点并保留原始顺序。
		*
		* 一轮不一定是「user + 回答」：通知或续跑唤起的轮次开头是 turn-trigger，轮内补充是 steering，
		* 分页卸载过提问的轮次可能只剩回答。所以只要本轮还有座位就返回，prompts 允许为空，
		* answers 也允许为空；调用方按导出需要各自判定。
		*/
		function findTurnContent(tail) {
			const start = tail.closest("[data-chat-flow-kind=\"turn-tail\"]") ?? tail;
			const turn = turnAttribute(tail, "turnTail");
			const prompts = [];
			const answers = [];
			let sibling = start.previousElementSibling;
			while (sibling instanceof HTMLElement) {
				const siblingTurn = turnAttribute(sibling, "chatTurn");
				if (siblingTurn !== void 0 && turn !== void 0 && siblingTurn !== turn) break;
				const kind = sibling.dataset.chatFlowKind;
				if (kind === "turn-tail") break;
				else if (kind !== void 0 && ANSWER_KINDS.has(kind)) answers.unshift(sibling);
				else if (sibling.hasAttribute("data-step-process")) {
					const members = sibling.querySelectorAll("[data-step-process-content] > [data-chat-flow-kind]");
					answers.unshift(...[...members].filter((member) => ANSWER_KINDS.has(member.dataset.chatFlowKind ?? "")));
				} else if (kind !== void 0 && PROMPT_KINDS.has(kind)) {
					prompts.unshift(sibling);
					if (kind !== "steering") break;
				}
				sibling = sibling.previousElementSibling;
			}
			if (prompts.length === 0 && answers.length === 0) return void 0;
			return {
				prompts,
				answers,
				tail
			};
		}
		/** 页面里这一轮的 turn-tail 座位；已经被宿主卸载时返回 undefined。 */
		function findTurnTail(root, turn) {
			return [...root.querySelectorAll(TURN_TAIL_SELECTOR)].find((tail) => turnAttribute(tail, "turnTail") === turn);
		}
		/** 按轮次号取这一轮的座位内容，用于进入选择模式时按当前 DOM 现算。 */
		function findTurnContentForTurn(root, turn) {
			const tail = findTurnTail(root, turn);
			return tail === void 0 ? void 0 : findTurnContent(tail);
		}
		/**
		* 单轮入口按钮所属的轮次。宿主把操作行装成 turn-tail 的子节点时第一跳就够；
		* 装到 turn-tail 之外（slot 挪位、独立操作行）时退回按钮所在轮次座位上的轮次号。
		*/
		function findActionTurn(action) {
			const tail = action.closest(TURN_TAIL_SELECTOR);
			const fromTail = tail === null ? void 0 : turnAttribute(tail, "turnTail");
			if (fromTail !== void 0) return fromTail;
			const row = action.closest(TURN_ROW_SELECTOR);
			return row === null ? void 0 : turnAttribute(row, "chatTurn");
		}
		/** 从官方 assistant-actions 插槽渲染的按钮定位并收集当前轮内容。 */
		function findTurnContentFromAction(action) {
			const own = action.closest(TURN_TAIL_SELECTOR);
			if (own !== null) return findTurnContent(own);
			const turn = findActionTurn(action);
			if (turn === void 0) return void 0;
			return findTurnContentForTurn(action.closest("[data-conversation-scroll]") ?? action.ownerDocument, turn);
		}
		/** 收集当前会话页面中已经渲染并完成的轮次，按 DSH 原始 turn 排序。 */
		function findRenderedTurns(root) {
			return [...root.querySelectorAll(TURN_TAIL_SELECTOR)].map((tail) => {
				const turn = turnAttribute(tail, "turnTail");
				if (turn === void 0) return void 0;
				const content = findTurnContent(tail);
				return content ? {
					content,
					turn
				} : void 0;
			}).filter((item) => item !== void 0).sort((left, right) => left.turn - right.turn);
		}
		//#endregion
		//#region src/client/content.ts
		const KIND_ORDER = {
			answer: 1,
			question: 0
		};
		/** 一条可选内容的稳定标识，与选择快照里的 id 一致。 */
		function selectionPartId(turn, kind) {
			return `${turn}:${kind}`;
		}
		/** 这一轮实际存在的可选内容：分页卸载过提问的轮次只剩回答，流式中的轮次可能只有提问。 */
		function selectionKinds(content) {
			const kinds = [];
			if (content.prompts.length > 0) kinds.push("question");
			if (content.answers.length > 0) kinds.push("answer");
			return kinds;
		}
		/** 始终按会话顺序输出；同一轮先提问后回答，每条单独选中的内容各成一条消息。 */
		function selectedPartsToShareMessages(selected) {
			const ordered = [...selected].sort((left, right) => left.turn - right.turn || KIND_ORDER[left.kind] - KIND_ORDER[right.kind]);
			let previousTurn;
			return ordered.map((part) => {
				const role = part.kind === "question" ? "user" : "assistant";
				const omittedBefore = previousTurn === void 0 || previousTurn === part.turn ? 0 : Math.max(0, part.turn - previousTurn - 1);
				previousTurn = part.turn;
				return {
					elements: role === "user" ? part.content.prompts : part.content.answers,
					omittedBefore,
					order: part.turn * 2 + KIND_ORDER[part.kind],
					role,
					turn: part.turn
				};
			});
		}
		//#endregion
		//#region src/client/html-style.ts
		/**
		* 归档页自己的样式：只补宿主样式表不提供的页面级行为。
		* 会话排版全部来自宿主同一次构建的样式表，这里不复制任何会话布局规则。
		*/
		const ARCHIVE_STYLE = `
html[data-dsh-archive]{background:var(--dsw-alias-bg-base,#fff)}
html[data-dsh-archive] body{height:auto;min-height:100%;background:var(--dsw-alias-bg-base,#fff);overscroll-behavior:none}
[data-dsh-archive-root]{display:block;min-width:0}
[data-dsh-archive-root][data-dsh-archive-plain]{display:flex;flex-direction:column;gap:24px;max-width:var(--dsh-chat-content-width,748px);margin:0 auto;padding:24px}
[data-dsh-archive-root] :is(button,input,select,textarea,summary){pointer-events:none;cursor:default}
[data-dsh-archive-omitted]{margin:16px 0;color:var(--dsw-alias-label-secondary,#666);font-size:13px;text-align:center}
[data-dsh-archive-notice]{margin:0 0 16px;padding:8px 12px;color:var(--dsw-alias-label-secondary,#666);font-size:12px;text-align:center}
[data-dsh-archive-missing]{display:inline-flex;align-items:center;justify-content:center;min-height:1.5em;padding:2px 8px;border:1px dashed var(--dsw-alias-border-l2,#ddd);border-radius:4px;color:var(--dsw-alias-label-secondary,#666);font-size:.875em}
`;
		//#endregion
		//#region src/client/message.ts
		/** 归档页丢弃的节点：可执行内容与会自己发起加载或导航的宿主元素。 */
		const UNSAFE_TAGS = new Set("script style link meta base iframe object embed frame frameset applet noscript template".split(" "));
		/** 媒体节点无法内联成 data URI，保留盒子去掉来源，归档页因此不会去加载远程媒体。 */
		const MEDIA_TAGS = new Set("video audio source track".split(" "));
		/** 插件自己注入的控件不是会话视图的一部分，归档页不放它们。 */
		const SELF_UI_NODES = "[data-dsh-share-button], [data-dsh-share-turn-select], [data-dsh-share-selection-footer]";
		const UNSAFE_ATTRIBUTE = /^(?:on[a-z-]+|srcdoc|nonce|formaction)$/i;
		/** 会自己发起导航的引用；图片和视频的来源由归档页的内嵌流程统一接管。 */
		const NAVIGATION_ATTRIBUTES = /* @__PURE__ */ new Set([
			"href",
			"xlink:href",
			"action"
		]);
		/** 导航只允许片段、相对地址与普通网页地址。 */
		function navigable(value) {
			const target = value.trim();
			if (!target || target.startsWith("#") || target.startsWith("//")) return true;
			if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) return true;
			return /^(?:https?|mailto|tel):/i.test(target);
		}
		/**
		* 归档页用的消息副本：原样保留宿主渲染的类名、`data-plugin` 锚点和内联样式，
		* 只去掉可执行内容、外链引用与插件自己的控件，不重排任何布局。
		*/
		function cloneForArchive(source, options = {}) {
			const clone = source.cloneNode(true);
			if (options.hideReasoning) for (const reasoning of clone.querySelectorAll("[data-turn-process-inline], [data-variant=\"think\"]")) reasoning.remove();
			for (const control of clone.querySelectorAll(SELF_UI_NODES)) control.remove();
			for (const element of [clone, ...clone.querySelectorAll("*")]) {
				if (UNSAFE_TAGS.has(element.localName)) {
					element.remove();
					continue;
				}
				if (MEDIA_TAGS.has(element.localName)) {
					for (const name of [
						"src",
						"srcset",
						"poster",
						"data"
					]) element.removeAttribute(name);
					continue;
				}
				if (element.hasAttribute("hidden")) element.removeAttribute("hidden");
				element.removeAttribute("data-turn-process-hidden");
				for (const name of element.getAttributeNames()) {
					if (UNSAFE_ATTRIBUTE.test(name) || name.startsWith("data-dsh-share") || name === "contenteditable" || name === "srcset" || name === "imagesrcset") {
						element.removeAttribute(name);
						continue;
					}
					if (NAVIGATION_ATTRIBUTES.has(name) && !navigable(element.getAttribute(name) ?? "")) element.removeAttribute(name);
				}
			}
			return clone;
		}
		/** 与 HTML 和 Markdown 导出共用的回答过程过滤规则。 */
		function visibleAssistantElements(elements, hideProcess) {
			if (!hideProcess) return [...elements];
			const assistantSteps = elements.filter((element) => element.dataset.chatFlowKind === "assistant-step" && element.dataset.chatGroupPart !== "reasoning");
			const explicitAnswers = assistantSteps.filter((element) => element.dataset.turnProcessAnswer === "true");
			if (explicitAnswers.length > 0) return explicitAnswers;
			if (elements.some((element) => element.dataset.turnProcessMember === "true")) {
				const answers = assistantSteps.filter((element) => element.dataset.turnProcessMember !== "true");
				if (answers.length > 0) return answers;
			}
			return assistantSteps.slice(-1);
		}
		//#endregion
		//#region src/client/styles.ts
		const STYLE_ID = "dsh-share-style";
		const STYLE_TEXT = `
/* Match the chat surface and keep translucent themes backed by an opaque color. */
[data-dsh-share-selection-footer],
[data-dsh-share-dialog] {
  --dsh-share-panel-base: #fff;
  background-color: var(--dsh-share-panel-base);
  background-image: linear-gradient(
    var(--dsw-alias-bg-base, transparent),
    var(--dsw-alias-bg-base, transparent)
  );
}
body[data-ds-dark-theme] [data-dsh-share-selection-footer],
body[data-ds-dark-theme] [data-dsh-share-dialog] {
  --dsh-share-panel-base: #151517;
}
[data-dsh-share-button] {
  align-items: center;
  appearance: none;
  background: transparent;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  color: var(--dsw-alias-label-tertiary, currentColor);
  cursor: pointer;
  display: inline-flex;
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  justify-content: center;
  margin: 0;
  padding: 6px;
  width: calc(28px + var(--dsh-content-font-delta, 0px));
}
[data-dsh-share-button] svg {
  width: calc(15px + var(--dsh-content-font-delta, 0px));
  height: calc(15px + var(--dsh-content-font-delta, 0px));
}
[data-clock="end"] [data-dsh-share-button] svg {
  width: calc(17px + var(--dsh-content-font-delta, 0px));
  height: calc(17px + var(--dsh-content-font-delta, 0px));
}
/* 官方 slot 固定在分支按钮前；只调整 flex 视觉顺序，不移动 React 管理的 DOM。 */
[data-dsh-share-button] { order: 1; }
div:has([data-dsh-share-button]) > span { order: 2; }
[data-dsh-share-button]:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, .12));
  color: var(--dsw-alias-label-secondary, currentColor);
  opacity: 1;
}
[data-dsh-share-button]:disabled { cursor: wait; opacity: .38; }
[data-dsh-share-conversation] {
  align-items: center;
  appearance: none;
  background: transparent;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  color: var(--dsw-alias-label-primary, currentColor);
  cursor: pointer;
  display: inline-flex;
  height: 34px;
  justify-content: center;
  padding: 0;
  width: 34px;
}
[data-dsh-share-conversation]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, .12)); }

/* DeepSeek 官网式选择模式：一轮问答作为一组，常规操作和输入区让位给底栏。 */
[data-conversation-scroll][data-dsh-share-selection] [data-composer-seat],
[data-conversation-scroll][data-dsh-share-selection] [data-chat-flow-kind="turn-tail"] {
  pointer-events: none !important;
  visibility: hidden !important;
}
[data-conversation-scroll][data-dsh-share-selection]
  [data-chat-flow-kind="user"] [data-time-hover-root] > :last-child:has(button),
[data-conversation-scroll][data-dsh-share-selection]
  [data-chat-flow-kind="steering"] [data-time-hover-root] > :last-child:has(button) {
  pointer-events: none !important;
  visibility: hidden !important;
}
[data-dsh-share-select-anchor],
[data-dsh-share-select-range-root] { position: relative !important; }
[data-conversation-scroll][data-dsh-share-selection] [data-dsh-share-select-content] {
  cursor: pointer !important;
}
/* 选中的提问或回答各铺一层浅品牌色；外扩只占宿主最小行距（4px）的一半，不越过内容边界。 */
[data-conversation-scroll][data-dsh-share-selection] {
  --dsh-share-selected-bg: rgba(77, 107, 254, .10);
  /* 平台的 brand-primary 是近黑/近白前景色，强调色要用 -new-colorprimary-new-color。 */
  --dsh-share-accent: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
}
body[data-ds-dark-theme] [data-conversation-scroll][data-dsh-share-selection] {
  --dsh-share-selected-bg: rgba(77, 107, 254, .20);
}
[data-conversation-scroll][data-dsh-share-selection]
  [data-dsh-share-select-content][data-dsh-share-selected] {
  background-color: var(--dsh-share-selected-bg);
  border-radius: var(--dsw-radius-md, 8px);
  box-shadow: 0 0 0 2px var(--dsh-share-selected-bg);
}
[data-conversation-scroll][data-dsh-share-selection]
  [data-dsh-share-select-content] > :not([data-dsh-share-turn-select]),
[data-conversation-scroll][data-dsh-share-selection]
  [data-dsh-share-select-content] > :not([data-dsh-share-turn-select]) * {
  cursor: pointer !important;
  pointer-events: none !important;
}
[data-dsh-share-turn-select] {
  align-items: center;
  appearance: none;
  background: transparent;
  border: 0;
  cursor: pointer;
  display: inline-flex;
  height: 44px;
  justify-content: center;
  left: -42px;
  margin: 0;
  padding: 0;
  pointer-events: auto;
  position: absolute;
  top: 0;
  width: 18px;
  z-index: 2;
}
[data-dsh-share-turn-select-box],
[data-dsh-share-select-all-box] {
  align-items: center;
  border: 1.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .48));
  border-radius: var(--dsw-radius-xs, 4px);
  box-sizing: border-box;
  display: inline-flex;
  height: 18px;
  justify-content: center;
  position: relative;
  width: 18px;
}
[data-dsh-share-turn-select][aria-checked="true"] [data-dsh-share-turn-select-box],
[data-dsh-share-select-all][aria-checked="true"] [data-dsh-share-select-all-box] {
  background: var(--dsh-share-accent);
  border-color: var(--dsh-share-accent);
}
[data-dsh-share-turn-select-box] svg,
[data-dsh-share-select-all-box] svg {
  display: block;
  visibility: hidden;
}
[data-dsh-share-turn-select][aria-checked="true"] [data-dsh-share-turn-select-box] svg,
[data-dsh-share-select-all][aria-checked="true"] [data-dsh-share-select-all-box] svg {
  visibility: visible;
}
[data-dsh-share-turn-select]:focus-visible [data-dsh-share-turn-select-box],
[data-dsh-share-select-all]:focus-visible [data-dsh-share-select-all-box] {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsh-share-accent));
  outline-offset: 2px;
}
[data-dsh-share-selection-footer] {
  align-items: center;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .18));
  bottom: 0;
  box-sizing: border-box;
  display: flex;
  flex: none;
  height: 66px;
  justify-content: center;
  margin-top: -66px;
  position: sticky;
  width: 100%;
  z-index: 9;
}
[data-dsh-share-selection-footer-inner] {
  align-items: center;
  display: flex;
  gap: 8px;
  max-width: 840px;
  width: min(840px, calc(100% - 64px));
}
[data-dsh-share-select-all] {
  align-items: center;
  appearance: none;
  background: transparent;
  border: 0;
  color: var(--dsw-alias-label-primary, currentColor);
  cursor: pointer;
  display: inline-flex;
  font: inherit;
  font-size: 13px;
  gap: 10px;
  height: 36px;
  padding: 0 2px;
}
[data-dsh-share-selection-divider] {
  background: var(--dsw-alias-border-l2, rgba(127, 127, 127, .24));
  height: 18px;
  margin: 0 8px 0 6px;
  width: 1px;
}
[data-dsh-share-selection-count] {
  color: var(--dsw-alias-label-primary, currentColor);
  flex: 1 1 auto;
  font-size: 14px;
  line-height: 22px;
}
[data-dsh-share-export-format] {
  appearance: none;
  border-radius: var(--dsw-radius-md, 8px);
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  height: 36px;
  line-height: 22px;
  padding: 6px 18px;
  white-space: nowrap;
}
[data-dsh-share-selection-cancel] {
  align-items: center;
  appearance: none;
  background: transparent;
  border: 0;
  border-radius: var(--dsw-radius-md, 8px);
  color: var(--dsw-alias-label-secondary, currentColor);
  cursor: pointer;
  display: inline-flex;
  flex: none;
  height: 36px;
  justify-content: center;
  padding: 0;
  width: 36px;
}
[data-dsh-share-selection-cancel] svg { height: 16px; width: 16px; }
[data-dsh-share-export-format] {
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .4));
  color: var(--dsw-alias-label-primary, currentColor);
}
[data-dsh-share-export-group] { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }
[data-dsh-share-selection-hide-process] {
  align-items: center;
  color: var(--dsw-alias-label-secondary, currentColor);
  cursor: pointer;
  display: inline-flex;
  font-size: 13px;
  gap: 6px;
  user-select: none;
  white-space: nowrap;
}
[data-dsh-share-selection-hide-process] input {
  accent-color: var(--dsh-share-accent);
  cursor: pointer;
  height: 15px;
  margin: 0;
  width: 15px;
}
[data-dsh-share-selection-cancel]:hover,
[data-dsh-share-export-format]:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, .12)); }
[data-dsh-share-export-format]:disabled { cursor: not-allowed; opacity: .45; }
[data-dsh-share-export-status]:empty { display: none; }
[data-dsh-share-export-status]:not(:empty) {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  padding: 8px 16px;
  font-size: 13px;
  background: var(--dsw-alias-bg-base, var(--dsh-share-panel-base, #fff));
  color: var(--dsw-alias-label-secondary, #68707c);
}
@media (max-width: 720px) {
  [data-dsh-share-selection-footer] {
    height: 148px;
    margin-top: -148px;
    padding: 10px 0;
  }
  /* 窄屏改为三列网格：操作行右侧依次是格式按钮和最右的取消。 */
  [data-dsh-share-selection-footer-inner] {
    display: grid;
    gap: 8px;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-rows: repeat(2, 36px) auto;
    width: calc(100% - 32px);
  }
  [data-dsh-share-select-all] {
    grid-column: 1;
    grid-row: 1;
    justify-self: start;
  }
  [data-dsh-share-selection-divider] { display: none; }
  [data-dsh-share-selection-count] {
    font-size: 13px;
    grid-column: 2 / 4;
    grid-row: 1;
    overflow: hidden;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [data-dsh-share-selection-hide-process] {
    grid-column: 1 / 4;
    grid-row: 3;
    justify-self: start;
  }
  [data-dsh-share-export-format] {
    font-size: 13px;
    padding-inline: 6px;
  }
  /* 格式按钮组贴第二列末端，取消按钮独占最右列。 */
  [data-dsh-share-export-group] {
    grid-column: 2;
    grid-row: 2;
    justify-self: end;
    margin-left: 0;
    min-width: 0;
  }
  [data-dsh-share-selection-cancel] {
    grid-column: 3;
    grid-row: 2;
    justify-self: end;
  }
}
`;
		//#endregion
		//#region src/client/archive.ts
		/** 单个内嵌资源上限。 */
		const MAX_RESOURCE_BYTES = 8388608;
		/** 一次导出的资源总量上限。 */
		const MAX_TOTAL_BYTES = 33554432;
		/** 一次导出的资源数量上限。 */
		const MAX_RESOURCES = 100;
		/** 一次导出的资源读取总时限。 */
		const RESOURCE_DEADLINE_MS = 3e4;
		/** 单个请求的时限。 */
		const MAX_FETCH_MS = 1e4;
		/** 取不到的引用替换成空数据 URI：既不留远程地址，也不改变声明的形状。 */
		const BLANK_RESOURCE = "url(data:,)";
		const IMAGE_TYPE = /^image\/(?:png|jpeg|gif|webp|avif)$/;
		const FONT_TYPE = /^(?:font\/[\w.+-]+|application\/(?:font[\w.+-]*|vnd\.ms-fontobject|x-font[\w.+-]*))$/;
		const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
		const RESOURCE_PROTOCOL = /^(?:https?|blob|dsh-app):$/;
		const MIME_BY_EXTENSION = {
			avif: "image/avif",
			gif: "image/gif",
			jpeg: "image/jpeg",
			jpg: "image/jpeg",
			otf: "font/otf",
			png: "image/png",
			ttf: "font/ttf",
			webp: "image/webp",
			woff: "font/woff",
			woff2: "font/woff2"
		};
		/** 宿主写在祖先内联样式里的宽度轴与字号：脱离宿主后由归档页自己钉住。 */
		const LAYOUT_PROPERTIES = [
			"--dsh-chat-content-width",
			"--dsh-chat-end-inset",
			"--dsh-composer-height",
			"--dsh-composer-side-clearance",
			"--dsh-code-font-size",
			"--dsh-content-font-size",
			"--dsh-conversation-viewport-height",
			"--dsh-conversation-viewport-width",
			"--dsh-scrollbar-width",
			"--dsh-terminal-font-size"
		];
		/** CSS 自定义属性值里不接受的内容。 */
		const UNSAFE_VALUE = /[;{}<>\\]|url\s*\(|expression\s*\(/i;
		function createBudget() {
			return {
				bytes: 0,
				count: 0,
				deadline: Date.now() + RESOURCE_DEADLINE_MS,
				missing: 0
			};
		}
		/** 解析相对引用；片段、空值和不可内联的协议返回 undefined。 */
		function resolveResource(value, base) {
			const target = value.trim();
			if (!target || target.startsWith("#")) return void 0;
			if (target.startsWith("data:")) return target;
			try {
				const url = new URL(target, base);
				if (!RESOURCE_PROTOCOL.test(url.protocol) || url.username || url.password) return void 0;
				return url.href;
			} catch {
				return;
			}
		}
		/** 静态服务可能把字体报成 octet-stream 或干脆不报类型，此时按扩展名判定真实类型。 */
		function resolveType(href, declared) {
			if (declared && !/^(?:application|binary)\/octet-stream$/.test(declared)) return declared;
			const extension = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(href)?.[1]?.toLowerCase() ?? "";
			return MIME_BY_EXTENSION[extension] ?? "";
		}
		function toDataUrl(blob) {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => {
					resolve(String(reader.result));
				};
				reader.onerror = () => {
					reject(/* @__PURE__ */ new Error("resource encoding failed"));
				};
				reader.readAsDataURL(blob);
			});
		}
		/** 限时限量读取一个资源；失败返回 undefined，由调用方计入缺失。 */
		async function readResource(href, budget) {
			const remaining = budget.deadline - Date.now();
			if (remaining <= 0 || budget.count >= MAX_RESOURCES) return void 0;
			budget.count++;
			try {
				const response = await fetch(href, {
					credentials: "omit",
					referrerPolicy: "no-referrer",
					redirect: "error",
					signal: AbortSignal.timeout(Math.min(MAX_FETCH_MS, remaining))
				});
				const type = resolveType(href, (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase());
				if (!response.ok || !response.body || !(IMAGE_TYPE.test(type) || FONT_TYPE.test(type))) return void 0;
				const reader = response.body.getReader();
				const chunks = [];
				let size = 0;
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						size += value.byteLength;
						if (size > MAX_RESOURCE_BYTES || budget.bytes + size > MAX_TOTAL_BYTES) return void 0;
						chunks.push(new Uint8Array(value));
					}
				} finally {
					await reader.cancel();
				}
				const data = await toDataUrl(new Blob(chunks, { type }));
				budget.bytes += size;
				return data;
			} catch {
				return;
			}
		}
		/** 同一地址只读一次；失败也只计一次缺失。 */
		function embed(href, budget, cache) {
			if (href.startsWith("data:")) return Promise.resolve(href);
			const cached = cache.get(href);
			if (cached) return cached;
			const pending = readResource(href, budget).then((data) => {
				if (!data) budget.missing++;
				return data;
			});
			cache.set(href, pending);
			return pending;
		}
		/** 把一段 CSS 里的引用逐个内联；取不到的换成空资源，绝不留下远程地址。 */
		async function inlineCssResources(css, base, budget, cache) {
			const parts = [];
			const pending = [];
			let cursor = 0;
			for (const match of css.matchAll(CSS_URL)) {
				const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
				if (!raw || raw.startsWith("#") || raw.startsWith("data:")) continue;
				parts.push(css.slice(cursor, match.index));
				cursor = match.index + match[0].length;
				const slot = parts.length;
				parts.push("");
				const target = resolveResource(raw, base);
				if (!target) {
					budget.missing++;
					parts[slot] = BLANK_RESOURCE;
					continue;
				}
				pending.push(embed(target, budget, cache).then((data) => {
					parts[slot] = data ? `url("${data}")` : BLANK_RESOURCE;
				}));
			}
			parts.push(css.slice(cursor));
			await Promise.all(pending);
			return parts.join("");
		}
		/** 读出宿主已加载样式表的规则文本；跨源表读不到时退回原始字节。 */
		function serializeSheet(link) {
			const sheet = link.sheet;
			if (!sheet) return void 0;
			try {
				return [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
			} catch {
				return;
			}
		}
		async function fetchSheet(href) {
			try {
				const response = await fetch(href, {
					credentials: "omit",
					referrerPolicy: "no-referrer",
					redirect: "error",
					signal: AbortSignal.timeout(MAX_FETCH_MS)
				});
				return response.ok ? await response.text() : void 0;
			} catch {
				return;
			}
		}
		/**
		* 按文档顺序收集宿主样式：插件注入的 `<style data-plugin>` 以 `document.baseURI` 为基准，
		* 壳层 `<link rel=stylesheet>` 以样式表自身地址为基准，两者的相对 URL 不能混用。
		*/
		async function collectStyles(document, budget) {
			const sources = [];
			const base = document.baseURI;
			for (const node of document.head.querySelectorAll("style, link[rel~=\"stylesheet\"]")) {
				if (node.localName === "style") {
					const element = node;
					if (element.id === "dsh-share-style") continue;
					const text = element.textContent ?? "";
					if (text.trim()) sources.push({
						base,
						text
					});
					continue;
				}
				const link = node;
				const href = link.href;
				if (!href) continue;
				const text = serializeSheet(link) ?? await fetchSheet(href);
				if (text?.trim()) sources.push({
					base: href,
					text
				});
				else budget.missing++;
			}
			return sources;
		}
		/**
		* 找出会话正文的祖先链（正文容器 → … → 消息流容器），用来保留宿主哈希类名的排版上下文。
		* 一轮问答的兄弟节点（提问、回答、过程分组、turn-tail）都挂在同一个消息流容器下，
		* 以 turn-tail 作锚点最稳；过程分组里的成员不可能是这条链的终点。
		*/
		function conversationChain(source) {
			const content = source.querySelector("[data-conversation-content]");
			if (!content) return [];
			const container = (content.querySelector("[data-chat-flow-kind=\"turn-tail\"]") ?? content.querySelector("[data-chat-flow-kind]"))?.parentElement;
			if (!container || !content.contains(container)) return [];
			const chain = [];
			for (let node = container; node; node = node.parentElement) {
				if (node === content) {
					chain.unshift(node);
					return chain;
				}
				if (node === source.documentElement) return [];
				chain.unshift(node);
			}
			return [];
		}
		/** 直接把宿主的祖先链克隆成只有属性没有子节点的骨架。 */
		function cloneChain(chain, output, root) {
			let container = root;
			for (const element of chain) {
				const clone = output.importNode(element, false);
				for (const name of clone.getAttributeNames()) if (/^on/i.test(name) || name === "contenteditable" || name === "inert" || name === "tabindex" || name === "data-conversation-session") clone.removeAttribute(name);
				container.append(clone);
				container = clone;
			}
			return container;
		}
		/** 复制页面级状态：主题、平台、语言、输入模态与 body 上的全部内联变量。 */
		function copyPageState(source, output, locale) {
			const fromHtml = source.documentElement;
			const toHtml = output.documentElement;
			for (const name of [
				"lang",
				"dir",
				"color-scheme",
				"style"
			]) {
				const value = fromHtml.getAttribute(name);
				if (value) toHtml.setAttribute(name, value);
			}
			for (const { name, value } of fromHtml.attributes) if (name.startsWith("data-")) toHtml.setAttribute(name, value);
			if (!toHtml.hasAttribute("lang")) toHtml.setAttribute("lang", locale === "zh" ? "zh-CN" : "en");
			for (const { name, value } of source.body.attributes) if (name === "style" || name.startsWith("data-")) output.body.setAttribute(name, value);
		}
		/**
		* 读出宽度轴与字号在消息节点上的真实值，钉在归档页上，使列宽不依赖宿主的测量脚本。
		* 从最近消息的一层祖先往外收，第一个有值的祖先即宿主最终继承给消息的取值。
		*/
		function readLayoutState(source, chain) {
			const view = source.defaultView;
			if (!view || chain.length === 0) return [];
			const styles = [...chain].reverse().map((element) => view.getComputedStyle(element));
			const state = [];
			for (const name of LAYOUT_PROPERTIES) for (const style of styles) {
				const value = style.getPropertyValue(name).trim();
				if (!value || value === "initial") continue;
				if (UNSAFE_VALUE.test(value)) break;
				state.push([name, value]);
				break;
			}
			return state;
		}
		/** 图标以 `<use href="#symbol">` 引用文档级 sprite，归档页必须带上同一份 sprite。 */
		function importIconSprite(source, output) {
			const sprite = source.querySelector("svg[data-dsh-icon-sprite]");
			if (!sprite) return;
			const clone = output.importNode(sprite, true);
			for (const element of [clone, ...clone.querySelectorAll("*")]) for (const name of element.getAttributeNames()) if (/^on/i.test(name)) element.removeAttribute(name);
			output.body.prepend(clone);
		}
		/** 内联归档 DOM 里的图片与内联样式引用；取不到的图片留可见占位。 */
		async function inlineDomResources(root, base, output, locale, budget, cache) {
			const missingLabel = locale === "zh" ? "[图片未能内嵌]" : "[Image could not be embedded]";
			await Promise.all([...root.querySelectorAll("img")].map(async (image) => {
				const raw = image.getAttribute("src") ?? "";
				if (!raw.trim()) return;
				const target = resolveResource(raw, base);
				const data = target ? await embed(target, budget, cache) : void 0;
				if (data) {
					image.setAttribute("src", data);
					return;
				}
				if (!target) budget.missing++;
				const placeholder = output.createElement("span");
				placeholder.setAttribute("data-dsh-archive-missing", "");
				placeholder.setAttribute("role", "img");
				placeholder.setAttribute("aria-label", missingLabel);
				placeholder.textContent = missingLabel;
				for (const name of [
					"class",
					"style",
					"width",
					"height"
				]) {
					const value = image.getAttribute(name);
					if (value) placeholder.setAttribute(name, value);
				}
				image.replaceWith(placeholder);
			}));
			const styled = [...root.querySelectorAll("[style]")].filter((element) => element.getAttribute("style").includes("url("));
			await Promise.all(styled.map(async (element) => {
				const style = element.getAttribute("style") ?? "";
				element.setAttribute("style", await inlineCssResources(style, base, budget, cache));
			}));
		}
		/** 生成无脚本、无远程依赖、与原会话视图一致的静态归档页。 */
		async function createArchiveHtml(document, messages, locale, settings) {
			const budget = createBudget();
			const cache = /* @__PURE__ */ new Map();
			const snapshots = messages.map((message) => {
				const visible = message.role === "assistant" ? visibleAssistantElements(message.elements, settings.hideProcess) : message.elements;
				const hideReasoning = message.role === "assistant" && settings.hideProcess;
				return {
					elements: visible.map((element) => cloneForArchive(element, { hideReasoning })),
					omittedBefore: message.omittedBefore,
					role: message.role
				};
			});
			const chain = conversationChain(document);
			const layout = readLayoutState(document, chain);
			const styleSources = await collectStyles(document, budget);
			const output = document.implementation.createHTMLDocument(locale === "zh" ? "对话分享" : "Shared conversation");
			copyPageState(document, output, locale);
			output.documentElement.setAttribute("data-dsh-archive", "");
			for (const [name, value] of layout) output.documentElement.style.setProperty(name, value);
			const charset = output.createElement("meta");
			charset.setAttribute("charset", "utf-8");
			const viewport = output.createElement("meta");
			viewport.setAttribute("name", "viewport");
			viewport.setAttribute("content", "width=device-width, initial-scale=1");
			const policy = output.createElement("meta");
			policy.setAttribute("http-equiv", "Content-Security-Policy");
			policy.setAttribute("content", "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
			output.head.append(charset, viewport, policy);
			for (const source of styleSources) {
				const style = output.createElement("style");
				style.setAttribute("data-dsh-archive-host", "");
				style.textContent = await inlineCssResources(source.text, source.base, budget, cache);
				output.head.append(style);
			}
			const archiveStyle = output.createElement("style");
			archiveStyle.setAttribute("data-dsh-archive-style", "");
			archiveStyle.textContent = ARCHIVE_STYLE;
			output.head.append(archiveStyle);
			importIconSprite(document, output);
			const root = output.createElement("main");
			root.setAttribute("data-dsh-archive-root", "");
			root.setAttribute("inert", "");
			const container = cloneChain(chain, output, root);
			if (chain.length === 0) root.setAttribute("data-dsh-archive-plain", "");
			output.body.append(root);
			for (const message of snapshots) {
				if (message.omittedBefore > 0) {
					const omission = output.createElement("p");
					omission.setAttribute("data-dsh-archive-omitted", "");
					omission.textContent = locale === "zh" ? `中间省略 ${message.omittedBefore} 组对话` : `${message.omittedBefore} conversation groups omitted`;
					container.append(omission);
				}
				for (const element of message.elements) container.append(output.importNode(element, true));
			}
			await inlineDomResources(root, document.baseURI, output, locale, budget, cache);
			for (const element of [output.documentElement, output.body]) {
				const style = element.getAttribute("style");
				if (style?.includes("url(")) element.setAttribute("style", await inlineCssResources(style, document.baseURI, budget, cache));
			}
			if (budget.missing > 0) {
				const notice = output.createElement("p");
				notice.setAttribute("data-dsh-archive-notice", "");
				notice.textContent = locale === "zh" ? `有 ${budget.missing} 项资源未能内嵌` : `${budget.missing} resource${budget.missing === 1 ? "" : "s"} could not be embedded`;
				root.prepend(notice);
			}
			output.title = locale === "zh" ? "对话分享" : "Shared conversation";
			return {
				html: `<!doctype html>\n${output.documentElement.outerHTML}`,
				missingImages: budget.missing
			};
		}
		//#endregion
		//#region src/client/html.ts
		/** 生成与原会话视图一致的保真归档页；实现见 `archive.ts`。 */
		async function createShareHtml(document, messages, locale, settings) {
			return createArchiveHtml(document, messages, locale, settings);
		}
		//#endregion
		//#region src/client/filename.ts
		/** 清理跨平台文件名，并为缺少标题的会话生成时间兜底。 */
		function createDownloadFilename(extension, title, page, now = /* @__PURE__ */ new Date()) {
			const clean = (title ?? "").normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
			let safe = "";
			let bytes = 0;
			for (const character of clean) {
				const size = new TextEncoder().encode(character).length;
				if (bytes + size > 180) break;
				safe += character;
				bytes += size;
			}
			safe = safe.replace(/[. ]+$/g, "");
			const pad = (value) => String(value).padStart(2, "0");
			const fallback = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
			return `dsh-${safe || fallback}${page === void 0 ? "" : `-${pad(page)}`}.${extension}`;
		}
		//#endregion
		//#region src/client/download.ts
		function downloadMarkdownFile(document, markdown, title) {
			if (!markdown) return;
			const objectUrl = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
			const anchor = document.createElement("a");
			anchor.href = objectUrl;
			anchor.download = createDownloadFilename("md", title);
			anchor.click();
			document.defaultView?.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
		}
		/** 下载独立HTML文档，给宿主留出读取Blob的时间。 */
		function downloadHtmlFile(document, html, title) {
			const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = createDownloadFilename("html", title);
			anchor.click();
			document.defaultView?.setTimeout(() => URL.revokeObjectURL(url), 6e4);
		}
		/** 下载截取的PNG图片，同样给宿主留出读取Blob的时间。 */
		function downloadImageFile(document, blob, title) {
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = createDownloadFilename("png", title);
			anchor.click();
			document.defaultView?.setTimeout(() => URL.revokeObjectURL(url), 6e4);
		}
		//#endregion
		//#region src/client/settings.ts
		/** 过程默认折叠：导出默认只含提问和最终回答。 */
		const DEFAULT_SHARE_SETTINGS = { hideProcess: true };
		const HIDE_PROCESS_STORAGE_KEY = "dsh-share.hide-process";
		/** 读取失败时回到默认值，避免隐私模式下 localStorage 异常阻断导出功能。 */
		function loadShareSettings(storage) {
			if (!storage) return { ...DEFAULT_SHARE_SETTINGS };
			try {
				const hideProcess = storage.getItem(HIDE_PROCESS_STORAGE_KEY);
				return { hideProcess: hideProcess === null ? DEFAULT_SHARE_SETTINGS.hideProcess : hideProcess === "true" };
			} catch {
				return { ...DEFAULT_SHARE_SETTINGS };
			}
		}
		function saveShareSettings(storage, settings) {
			if (!storage) return;
			try {
				storage.setItem(HIDE_PROCESS_STORAGE_KEY, String(settings.hideProcess));
			} catch {}
		}
		/** 浏览器使用的文档相对路径。 */
		const SHARE_TRANSCRIPT_ROUTE = "/api/share.transcript".slice(1);
		/** 浏览器使用的文档相对路径。 */
		const SHARE_SCREENSHOT_ROUTE = "/api/share.screenshot".slice(1);
		/** 把轮次列表编码成 `turns` 查询参数。 */
		function formatTurnList(turns) {
			return turns.join(",");
		}
		//#endregion
		//#region src/client/transcript.ts
		/**
		* 分享导出的 Markdown 原文链路。
		* 文本来自 Host 读取的 session log 原文，排版在浏览器完成；不再从渲染后的 DOM 反推。
		*/
		/** 单次请求的超时；超时按瞬时故障重试。 */
		const FETCH_TIMEOUT_MS = 2e4;
		/** 依赖本地 Host 路由，连续失败多半是进程重启或背压，这里给有限次退避重试。 */
		const FETCH_ATTEMPTS = 3;
		const RETRY_BASE_DELAY_MS$2 = 300;
		/**
		* transcript 读取失败。
		* `details` 带会话、失败阶段与已尝试次数，供状态行直接显示可定位信息。
		*/
		var ShareTranscriptError = class extends Error {
			details;
			constructor(message, details) {
				super(message);
				this.name = "ShareTranscriptError";
				this.details = details;
			}
		};
		/**
		* 读取指定轮次的会话原文。
		* @param sessionId - 当前会话 ID。
		* @param turns - 需要导出的轮次，顺序不作要求。
		* @param signal - 导出取消信号。
		* @returns 按轮次顺序排列的原文片段，`omittedBefore` 落在每轮第一段上。
		*/
		async function fetchTranscript(sessionId, turns, signal) {
			const requested = normalizeTurns(sessionId, turns);
			const query = new URLSearchParams({
				sessionId,
				turns: formatTurnList(requested)
			});
			const url = `${SHARE_TRANSCRIPT_ROUTE}?${query.toString()}`;
			let lastReason = "";
			for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt += 1) {
				throwIfAborted$2(sessionId, signal, attempt - 1);
				let response;
				try {
					response = await fetch(url, {
						cache: "no-store",
						headers: { accept: "application/json" },
						signal: withTimeout(signal)
					});
				} catch (error) {
					throwIfAborted$2(sessionId, signal, attempt);
					lastReason = `请求失败：${messageOf$2(error)}`;
					if (attempt < FETCH_ATTEMPTS) {
						await delay$2(RETRY_BASE_DELAY_MS$2 * 2 ** (attempt - 1), signal);
						continue;
					}
					throw failure(sessionId, "fetch", attempt, lastReason);
				}
				if (!response.ok) {
					const detail = (await response.text().catch(() => "")).trim();
					lastReason = `HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}`;
					if (response.status < 500 && response.status !== 429) throw failure(sessionId, "fetch", attempt, lastReason, response.status);
					if (attempt < FETCH_ATTEMPTS) {
						await delay$2(RETRY_BASE_DELAY_MS$2 * 2 ** (attempt - 1), signal);
						continue;
					}
					throw failure(sessionId, "fetch", attempt, lastReason, response.status);
				}
				let payload;
				try {
					payload = await response.json();
				} catch (error) {
					lastReason = `响应不是合法 JSON：${messageOf$2(error)}`;
					if (attempt < FETCH_ATTEMPTS) {
						await delay$2(RETRY_BASE_DELAY_MS$2 * 2 ** (attempt - 1), signal);
						continue;
					}
					throw failure(sessionId, "parse", attempt, lastReason);
				}
				return turnsFromPayload(payload, sessionId, requested, attempt);
			}
			throw failure(sessionId, "fetch", FETCH_ATTEMPTS, lastReason === "" ? "未知失败" : lastReason);
		}
		/**
		* 把原文片段排成 Markdown。
		* 标题、角色标题、分隔线与省略提示沿用既有产物约定；正文原样写入，不再二次转义。
		* 不展示过程时每轮只保留最后一段回答的正文；展开过程时按会话顺序渲染该轮全部段落、
		* 思考引用块与工具摘要行。
		* @param turns - 按轮次顺序排列的原文片段。
		* @param locale - 导出语言。
		* @param settings - 导出设置。
		* @returns 以单个换行结尾的 Markdown；没有任何内容时返回空串。
		*/
		function createShareMarkdownFromTranscript(turns, locale, settings) {
			const sections = [];
			let index = 0;
			while (index < turns.length) {
				const turn = turns[index].turn;
				const group = [];
				while (index < turns.length && turns[index].turn === turn) group.push(turns[index++]);
				const prompts = group.filter((item) => item.role === "user").map((item) => trimBlankLines(item.text)).filter((text) => text !== "");
				const assistantItems = group.filter((item) => item.role === "assistant");
				const answers = settings.hideProcess ? finalAnswer(assistantItems) : assistantItems.map(renderAnswer).filter((block) => block !== "");
				const omittedBefore = group[0]?.omittedBefore ?? 0;
				if (omittedBefore > 0) sections.push(omissionNotice(omittedBefore, locale));
				if (prompts.length > 0) sections.push(`${locale === "zh" ? "## 用户" : "## User"}\n\n${prompts.join("\n\n")}`);
				if (answers.length > 0) sections.push(`## DeepSeek\n\n${answers.join("\n\n")}`);
			}
			if (sections.length === 0) return "";
			return `${locale === "zh" ? "# 对话分享" : "# Shared conversation"}\n\n${sections.join("\n\n---\n\n")}\n`;
		}
		/** 不展示过程时只取最后一个有正文的回答段落，思考与工具调用一律不出现。 */
		function finalAnswer(assistants) {
			const final = assistants.map((item) => trimBlankLines(item.text)).filter((text) => text !== "").at(-1);
			return final === void 0 ? [] : [final];
		}
		/** 展开过程时的一段回答：思考引用块、正文、工具摘要行，顺序与原生会话一致。 */
		function renderAnswer(item) {
			const parts = [];
			for (const reasoning of item.reasoning ?? []) {
				const quoted = quoteBlock(reasoning);
				if (quoted !== "") parts.push(quoted);
			}
			const text = trimBlankLines(item.text);
			if (text !== "") parts.push(text);
			for (const tool of item.tools ?? []) {
				const quoted = quoteBlock(tool);
				if (quoted !== "") parts.push(quoted);
			}
			return parts.join("\n\n");
		}
		function quoteBlock(text) {
			const body = trimBlankLines(text);
			if (body === "") return "";
			return body.split("\n").map((line) => line === "" ? ">" : `> ${line}`).join("\n");
		}
		function omissionNotice(count, locale) {
			return locale === "zh" ? `> 中间省略 ${count} 组对话` : `> ${count} conversation ${count === 1 ? "group was" : "groups were"} omitted`;
		}
		function normalizeTurns(sessionId, turns) {
			const unique = /* @__PURE__ */ new Set();
			for (const turn of turns) {
				if (!Number.isSafeInteger(turn) || turn < 1) throw new ShareTranscriptError(`分享导出失败：轮次参数非法（会话 ${sessionId}，轮次 ${String(turn)}，阶段 request）`, {
					attempts: 0,
					sessionId,
					stage: "request"
				});
				unique.add(turn);
			}
			if (unique.size === 0) throw new ShareTranscriptError(`分享导出失败：没有可导出的对话轮次（会话 ${sessionId}，阶段 request）`, {
				attempts: 0,
				sessionId,
				stage: "request"
			});
			return [...unique].sort((left, right) => left - right);
		}
		function turnsFromPayload(payload, sessionId, requested, attempt) {
			const root = recordOf(payload);
			const rawSegments = root?.["segments"];
			if (root?.["sessionId"] !== sessionId || !Array.isArray(rawSegments)) throw failure(sessionId, "parse", attempt, "transcript 响应与请求的会话不匹配");
			const allowed = new Set(requested);
			const byTurn = /* @__PURE__ */ new Map();
			for (const raw of rawSegments) {
				const record = recordOf(raw);
				const turn = record?.["turn"];
				const role = record?.["role"];
				const text = record?.["text"];
				if (typeof turn !== "number" || !Number.isSafeInteger(turn) || turn < 1 || role !== "user" && role !== "assistant" || typeof text !== "string") throw failure(sessionId, "parse", attempt, "transcript 响应包含无法识别的段落");
				if (!allowed.has(turn)) throw failure(sessionId, "parse", attempt, `transcript 响应包含未请求的轮次 ${turn}`);
				const reasoning = stringsOf(record?.["reasoning"]);
				const tools = stringsOf(record?.["tools"]);
				if (reasoning === null || tools === null) throw failure(sessionId, "parse", attempt, `transcript 响应的思考或工具段落格式非法（轮次 ${turn}）`);
				const segments = byTurn.get(turn);
				if (segments === void 0) byTurn.set(turn, [{
					reasoning,
					role,
					text,
					tools,
					turn
				}]);
				else segments.push({
					reasoning,
					role,
					text,
					tools,
					turn
				});
			}
			const result = [];
			let previous;
			for (const turn of requested) {
				const omittedBefore = previous === void 0 ? 0 : Math.max(0, turn - previous - 1);
				previous = turn;
				const segments = byTurn.get(turn);
				if (segments === void 0) continue;
				segments.forEach((segment, index) => {
					result.push({
						omittedBefore: index === 0 ? omittedBefore : 0,
						reasoning: segment.reasoning,
						role: segment.role,
						text: segment.text,
						tools: segment.tools,
						turn
					});
				});
			}
			return result;
		}
		function withTimeout(signal) {
			const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
			return signal === void 0 ? timeout : AbortSignal.any([signal, timeout]);
		}
		function delay$2(ms, signal) {
			return new Promise((resolve) => {
				const cleanup = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};
				const onAbort = () => {
					cleanup();
					resolve();
				};
				const timer = setTimeout(() => {
					cleanup();
					resolve();
				}, ms);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
		function throwIfAborted$2(sessionId, signal, attempt) {
			if (signal?.aborted !== true) return;
			throw new ShareTranscriptError("分享导出已取消", {
				attempts: attempt,
				sessionId,
				stage: "abort"
			});
		}
		function failure(sessionId, stage, attempts, reason, status) {
			return new ShareTranscriptError(`分享导出失败：${reason}（会话 ${sessionId}，阶段 ${stage}，尝试 ${attempts} 次）`, status === void 0 ? {
				attempts,
				sessionId,
				stage
			} : {
				attempts,
				sessionId,
				stage,
				status
			});
		}
		function messageOf$2(error) {
			return error instanceof Error ? error.message : String(error);
		}
		function recordOf(value) {
			return typeof value === "object" && value !== null ? value : void 0;
		}
		/** 可选字符串数组字段：缺省返回 undefined，格式非法返回 null。 */
		function stringsOf(value) {
			if (value === void 0) return void 0;
			if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return null;
			return value;
		}
		/** 只去掉首尾空行，保留原文首行缩进与行内空行。 */
		function trimBlankLines(text) {
			const lines = text.replace(/\r\n?/gu, "\n").split("\n");
			while (lines.length > 0 && lines[0].trim() === "") lines.shift();
			while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
			return lines.join("\n");
		}
		//#endregion
		//#region src/client/screenshot-request.ts
		/**
		* 归档页截图链路：把保真归档页的 HTML 交给宿主的截图路由，由宿主侧的 Chromium 渲染成一张 PNG 回传。
		* 浏览器端只负责发请求和校验产物，不再抓取屏幕，也不再依赖 Region Capture 之类的选区能力。
		*/
		/** 宿主启动 Chromium 并渲染整页是重操作，单次请求给足时间。 */
		const REQUEST_TIMEOUT_MS = 6e4;
		/**
		* 一次截图可能连带着拉起浏览器：只对网络错误、5xx 与 429 重试一次，4xx 立即失败。
		* 超时不重试——重试只会让用户多等一个超时周期，Chromium 卡住时重发也不会自愈。
		*/
		const REQUEST_ATTEMPTS = 2;
		const RETRY_BASE_DELAY_MS$1 = 500;
		/** PNG 文件头，用来确认响应真的是图片，而不是 JSON 错误体或代理页。 */
		const PNG_MAGIC = [
			137,
			80,
			78,
			71,
			13,
			10,
			26,
			10
		];
		/**
		* 截图失败。
		* `message` 自带阶段、尝试次数与 HTTP 状态，状态行直接显示即可定位。
		*/
		var ShareScreenshotError = class extends Error {
			details;
			constructor(reason, details) {
				super(`${reason}（阶段 ${details.stage}，尝试 ${details.attempts} 次）`);
				this.name = "ShareScreenshotError";
				this.details = details;
			}
		};
		/**
		* 把归档页 HTML 渲染成 PNG。
		* @param html - 归档页完整 HTML；Host 用它启动渲染，不需要浏览器再拼一份。
		* @param signal - 导出取消信号。
		* @returns 宿主回传的 PNG 字节。
		*/
		async function requestShareScreenshot(html, signal) {
			let lastReason = "";
			for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
				throwIfAborted$1(signal, attempt - 1);
				let timedOut = false;
				const timeout = new AbortController();
				const timeoutId = setTimeout(() => {
					timedOut = true;
					timeout.abort();
				}, REQUEST_TIMEOUT_MS);
				let response;
				try {
					response = await fetch(SHARE_SCREENSHOT_ROUTE, {
						body: JSON.stringify({ html }),
						cache: "no-store",
						headers: { "content-type": "application/json" },
						method: "POST",
						signal: signal === void 0 ? timeout.signal : AbortSignal.any([signal, timeout.signal])
					});
				} catch (error) {
					clearTimeout(timeoutId);
					if (timedOut) throw new ShareScreenshotError(`等待宿主渲染超过 ${REQUEST_TIMEOUT_MS / 1e3} 秒`, {
						attempts: attempt,
						stage: "timeout"
					});
					throwIfAborted$1(signal, attempt);
					lastReason = `请求失败：${messageOf$1(error)}`;
					if (attempt < REQUEST_ATTEMPTS) {
						await delay$1(RETRY_BASE_DELAY_MS$1 * 2 ** (attempt - 1), signal);
						continue;
					}
					throw new ShareScreenshotError(lastReason, {
						attempts: attempt,
						stage: "fetch"
					});
				}
				clearTimeout(timeoutId);
				if (!response.ok) {
					const detail = (await response.text().catch(() => "")).trim();
					lastReason = `HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}`;
					if (response.status < 500 && response.status !== 429) throw new ShareScreenshotError(lastReason, {
						attempts: attempt,
						stage: "http",
						status: response.status
					});
					if (attempt < REQUEST_ATTEMPTS) {
						await delay$1(RETRY_BASE_DELAY_MS$1 * 2 ** (attempt - 1), signal);
						continue;
					}
					throw new ShareScreenshotError(lastReason, {
						attempts: attempt,
						stage: "http",
						status: response.status
					});
				}
				const bytes = new Uint8Array(await response.arrayBuffer());
				if (!isPng(bytes)) throw new ShareScreenshotError(`响应不是 PNG（content-type: ${response.headers.get("content-type") ?? "缺失"}，${bytes.byteLength} 字节）`, {
					attempts: attempt,
					stage: "payload"
				});
				return new Blob([bytes], { type: "image/png" });
			}
			throw new ShareScreenshotError(lastReason === "" ? "未知失败" : lastReason, {
				attempts: REQUEST_ATTEMPTS,
				stage: "fetch"
			});
		}
		function isPng(bytes) {
			return PNG_MAGIC.every((byte, index) => bytes[index] === byte);
		}
		function delay$1(ms, signal) {
			return new Promise((resolve) => {
				const cleanup = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};
				const onAbort = () => {
					cleanup();
					resolve();
				};
				const timer = setTimeout(() => {
					cleanup();
					resolve();
				}, ms);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
		function throwIfAborted$1(signal, attempt) {
			if (signal?.aborted !== true) return;
			throw new ShareScreenshotError("导出已取消", {
				attempts: attempt,
				stage: "abort"
			});
		}
		function messageOf$1(error) {
			return error instanceof Error ? error.message : String(error);
		}
		//#endregion
		//#region src/client/normalize.ts
		/**
		* 归档采集前的宿主状态归一。
		*
		* 保真归档页搬运的是宿主当下 DOM 的克隆，而宿主的渲染是有保留的：
		* - 历史按页加载，没加载过的轮次根本不在页面上；
		* - 长代码、长输出与搜索结果只画首尾各 8 行，中段被折叠控件取代；
		* - 代码高亮受视口门控，没滚到过的代码块仍是纯文本。
		* 这里把「当前屏幕状态」补齐成「完整、展开、已高亮」的冻结态，并在采集后还原宿主状态。
		*/
		/** 补载历史：宿主连续给不出更早的轮次时，退避重试的次数。 */
		const HISTORY_ATTEMPTS = 3;
		/** 一页历史落到页面上的等待上限。 */
		const HISTORY_SETTLE_MS = 5e3;
		/** 整段补载的总时限；超过就显式失败，不产出半成品。 */
		const HISTORY_DEADLINE_MS = 6e4;
		/** 退避基数。 */
		const RETRY_BASE_DELAY_MS = 300;
		/** 把一块代码送进视口后，等宿主完成高亮提交的次数。 */
		const HIGHLIGHT_ATTEMPTS = 2;
		/**
		* 归一失败的类型化原因。
		* `stage` 区分「宿主历史加载」与「内容整理」，`attempts` 是已重试次数。
		*/
		var ShareNormalizeError = class extends Error {
			stage;
			attempts;
			constructor(message, details) {
				super(message);
				this.name = "ShareNormalizeError";
				this.stage = details.stage;
				this.attempts = details.attempts;
			}
		};
		/**
		* 把「全部展开」状态下的历史补进页面：一页一页向前加载，直到宿主报告到达会话开头。
		* @param history - 宿主历史入口。
		* @param options - 页面进度读取、提交等待与取消信号。
		* @returns 实际加载的页数。
		*/
		async function hydrateHistory(history, options) {
			const deadline = Date.now() + HISTORY_DEADLINE_MS;
			let pages = 0;
			while (history.hasMore()) {
				throwIfAborted(options.signal, "history", 0);
				if (Date.now() >= deadline) throw timeout(`已加载 ${pages} 页`);
				const before = options.renderedTurns();
				let reason = "";
				let page = 0;
				for (let attempt = 1; attempt <= HISTORY_ATTEMPTS; attempt += 1) {
					throwIfAborted(options.signal, "history", attempt);
					if (Date.now() >= deadline) throw timeout(`已加载 ${pages} 页`);
					if (attempt > 1) await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 2), options.signal);
					reason = await loadPage(history, options, before, attempt);
					if (reason === "") {
						page = 1;
						break;
					}
				}
				if (page === 0) throw new ShareNormalizeError(`补载更早对话失败：${reason}（已重试 ${HISTORY_ATTEMPTS} 次，已加载 ${pages} 页）`, {
					attempts: HISTORY_ATTEMPTS,
					stage: "history"
				});
				pages += 1;
				options.onProgress?.(pages);
			}
			return pages;
		}
		/**
		* 采集前把内容补成完整可复现的冻结态：展开折叠中段、把未高亮的代码块送进视口。
		* @param options - 归一范围、滚动容器与提交等待。
		* @returns 采集结束后还原宿主状态的还原器。
		*/
		async function normalizeArchiveState(options) {
			const savedScrollTop = options.scroll.scrollTop;
			const toggles = expandFolds(options.roots);
			let restored = false;
			const restore = () => {
				if (restored) return;
				restored = true;
				for (const toggle of toggles) if (toggle.getAttribute("aria-expanded") === "true") toggle.click();
				options.scroll.scrollTop = savedScrollTop;
			};
			try {
				await options.settle();
				await activateHighlights(options);
				return { restore };
			} catch (error) {
				restore();
				throw error;
			}
		}
		/** 加载一页并确认它落在页面上；成功返回空串，失败返回可定位的原因。 */
		async function loadPage(history, options, before, attempt) {
			try {
				await history.loadOlder();
			} catch (error) {
				return messageOf(error);
			}
			if (history.failed()) return "宿主报告该页加载失败";
			const landed = await waitForPage(options, before);
			throwIfAborted(options.signal, "history", attempt);
			return landed ? "" : `页面在 ${HISTORY_SETTLE_MS}ms 内没有出现更早的轮次`;
		}
		async function waitForPage(options, before) {
			const deadline = Date.now() + HISTORY_SETTLE_MS;
			for (;;) {
				if (options.renderedTurns() > before) return true;
				if (Date.now() >= deadline || options.signal?.aborted === true) return false;
				await options.settle();
			}
		}
		/** 点开折叠中段；返回本次点开的控件，供采集后还原。 */
		function expandFolds(roots) {
			const toggles = /* @__PURE__ */ new Set();
			for (const root of roots) for (const toggle of root.querySelectorAll(FOLD_TOGGLE_SELECTOR)) {
				if (toggle.getAttribute("aria-expanded") !== "false") continue;
				if (toggle.closest("[data-read], [data-terminal], [data-search], [data-diff]") === null) continue;
				toggle.click();
				toggles.add(toggle);
			}
			return [...toggles];
		}
		/**
		* 逐块把未高亮的代码送进视口；宿主在进入视口的那一帧才会生成高亮 DOM。
		* 语言没有语法、或宿主迟迟不给高亮时，内容本身仍是完整的纯文本，不因此判定导出失败。
		*/
		async function activateHighlights(options) {
			for (const block of collectHighlightBlocks(options.roots)) {
				if (!needsHighlighting(block)) continue;
				bringIntoViewport(options.scroll, block);
				for (let attempt = 1; attempt <= HIGHLIGHT_ATTEMPTS; attempt += 1) {
					throwIfAborted(options.signal, "content", attempt);
					await options.settle();
					if (!needsHighlighting(block)) break;
				}
			}
		}
		function collectHighlightBlocks(roots) {
			const blocks = /* @__PURE__ */ new Set();
			for (const root of roots) for (const block of root.querySelectorAll(HIGHLIGHT_BLOCK_SELECTOR)) blocks.add(block);
			return [...blocks];
		}
		/**
		* 围栏代码块在没上色时画的是 `<pre>` 纯文本，上色后换成宿主生成的 HTML；
		* diff 行同样是 `<pre>`，但只有上色后才会出现带内联样式的 token。
		* 读文件卡片平时就是文本行，上色后每行变成带内联样式的 span。
		*/
		function needsHighlighting(block) {
			const content = block.matches("[data-code-block-content]") ? block : block.querySelector("[data-code-block-content]");
			if (content !== null) {
				const body = content.firstElementChild;
				if (body === null || body.localName !== "pre") return false;
				return body.querySelector("span[style]") === null;
			}
			return block.querySelector("span[style]") === null;
		}
		/** 用相对位移把块送进视口：不调用 scrollIntoView，避免连带滚动外层文档。 */
		function bringIntoViewport(scroll, block) {
			const box = scroll.getBoundingClientRect();
			const rect = block.getBoundingClientRect();
			if (rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom) return;
			const delta = (rect.height > box.height ? rect.top : rect.top - (box.height - rect.height) / 2) - box.top;
			if (!Number.isFinite(delta) || delta === 0) return;
			scroll.scrollTop += delta;
		}
		function timeout(detail) {
			return new ShareNormalizeError(`补载更早对话超过 ${Math.round(HISTORY_DEADLINE_MS / 1e3)} 秒（${detail}）`, {
				attempts: HISTORY_ATTEMPTS,
				stage: "history"
			});
		}
		function throwIfAborted(signal, stage, attempts) {
			if (signal?.aborted !== true) return;
			throw new ShareNormalizeError("归档采集已取消", {
				attempts,
				stage
			});
		}
		function messageOf(error) {
			if (error instanceof Error) return error.message === "" ? error.name : `${error.name}: ${error.message}`;
			return String(error);
		}
		/** 取消时立即结束等待，由调用点统一抛出取消错误。 */
		function delay(ms, signal) {
			return new Promise((resolve) => {
				const cleanup = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};
				const onAbort = () => {
					cleanup();
					resolve();
				};
				const timer = setTimeout(() => {
					cleanup();
					resolve();
				}, ms);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
		//#endregion
		//#region src/client/runtime.ts
		/** 三种产物共用一个格式按钮组，只有图片的标签随界面语言变化。 */
		function formatLabels(strings) {
			return {
				html: "HTML",
				image: strings.image,
				markdown: "Markdown"
			};
		}
		/** 单轮入口定位不到轮次时的范围标记：只这一组，但没有可预选的轮次。 */
		const UNRESOLVED_TURN = NaN;
		function selectableTurns(root) {
			return findRenderedTurns(root).map(({ content, turn }) => ({
				content,
				id: String(turn),
				turn
			}));
		}
		/** 已渲染的轮次数量：加载一页历史落地时它会增加，用来确认这一页真的到了页面上。 */
		function renderedTurnCount(controller) {
			return controller.scroll?.querySelectorAll("[data-turn-tail]").length ?? 0;
		}
		/**
		* 采集前的实时快照：归一（展开折叠、补高亮）作用于页面 DOM，
		* 所以导出必须重新克隆当前节点，而不是复用勾选当时的残缺副本。
		*/
		function snapshotLivePart(controller, part) {
			const live = controller.available.get(String(part.turn));
			return live === void 0 ? part : {
				...part,
				content: snapshotTurnContent(live.content)
			};
		}
		/**
		* 只保留选中的提问或回答片段，并按保留的轮次重算省略提示。
		* transcript 侧按轮次返回全部原文，单侧选择在进入排版前完成过滤。
		*/
		function selectTranscriptSegments(turns, selected) {
			const rolesByTurn = /* @__PURE__ */ new Map();
			for (const part of selected) {
				const role = part.kind === "question" ? "user" : "assistant";
				const roles = rolesByTurn.get(part.turn) ?? /* @__PURE__ */ new Set();
				roles.add(role);
				rolesByTurn.set(part.turn, roles);
			}
			const result = [];
			let previousTurn;
			let currentTurn;
			for (const item of turns) {
				if (!rolesByTurn.get(item.turn)?.has(item.role)) continue;
				const firstOfTurn = item.turn !== currentTurn;
				const omittedBefore = firstOfTurn && previousTurn !== void 0 ? Math.max(0, item.turn - previousTurn - 1) : 0;
				result.push({
					...item,
					omittedBefore
				});
				if (firstOfTurn) {
					previousTurn = item.turn;
					currentTurn = item.turn;
				}
			}
			return result;
		}
		const SELECTION_OWNED_SELECTOR = ["[data-dsh-share-selection-footer]", "[data-dsh-share-turn-select]"].join(",");
		function isSelectionOwnedNode(node) {
			const element = node instanceof Element ? node : node.parentElement;
			return Boolean(element?.matches(SELECTION_OWNED_SELECTOR) || element?.closest(SELECTION_OWNED_SELECTOR));
		}
		/** 按钮被宿主移出/移入内容节点或折叠状态变化时必须重新对账，其余自有节点变化不触发整轮扫描。 */
		function mutationNeedsSelectionRefresh(record) {
			if (isSelectionOwnedNode(record.target)) return false;
			if (record.type === "attributes") return record.attributeName === "hidden";
			const changedNodes = [...record.addedNodes, ...record.removedNodes];
			return changedNodes.length === 0 || changedNodes.some((node) => !isSelectionOwnedNode(node) || node instanceof Element && node.matches("[data-dsh-share-turn-select]"));
		}
		function makeButton(document, dataName) {
			const button = document.createElement("button");
			button.type = "button";
			button.dataset[dataName] = "";
			return button;
		}
		/** 对勾固定白色以压在强调色实底上；取消图标跟随按钮前景色。 */
		function createIcon(document, kind, size) {
			const namespace = "http://www.w3.org/2000/svg";
			const svg = document.createElementNS(namespace, "svg");
			svg.setAttribute("viewBox", "0 0 16 16");
			svg.setAttribute("width", String(size));
			svg.setAttribute("height", String(size));
			svg.setAttribute("fill", "none");
			svg.setAttribute("stroke", kind === "check" ? "#fff" : "currentColor");
			svg.setAttribute("stroke-width", "2");
			svg.setAttribute("stroke-linecap", "round");
			svg.setAttribute("stroke-linejoin", "round");
			svg.setAttribute("aria-hidden", "true");
			svg.setAttribute("data-dsh-share-icon", kind);
			const path = document.createElementNS(namespace, "path");
			path.setAttribute("d", kind === "check" ? "M3 8.5 6.5 12 13 4.5" : "M4 4 12 12 M12 4 4 12");
			svg.append(path);
			return svg;
		}
		function createShareRuntime(document, options = {}) {
			const style = document.createElement("style");
			style.id = STYLE_ID;
			style.textContent = STYLE_TEXT;
			document.head.append(style);
			const currentLocale = options.getLocale ?? (() => getDocumentLocale(document));
			const selections = /* @__PURE__ */ new Map();
			/** 等宿主把状态更新提交到 DOM 并完成一次绘制；后台标签页不派发动画帧，用定时器兜住。 */
			const settleAfterPaint = () => new Promise((resolve) => {
				let settled = false;
				const finish = () => {
					if (settled) return;
					settled = true;
					resolve();
				};
				const view = document.defaultView;
				const requestFrame = view?.requestAnimationFrame;
				if (view && requestFrame) requestFrame.call(view, () => {
					requestFrame.call(view, finish);
				});
				setTimeout(finish, 100);
			});
			const preserveScrollPosition = (scroll, scrollTop) => {
				const previousOverflowAnchor = scroll.style.overflowAnchor;
				scroll.style.overflowAnchor = "none";
				scroll.scrollTop = scrollTop;
				const requestFrame = document.defaultView?.requestAnimationFrame;
				if (!requestFrame) {
					scroll.style.overflowAnchor = previousOverflowAnchor;
					return;
				}
				requestFrame(() => {
					scroll.scrollTop = scrollTop;
					requestFrame(() => {
						scroll.scrollTop = scrollTop;
						scroll.style.overflowAnchor = previousOverflowAnchor;
					});
				});
			};
			const selectionFor = (sessionId) => {
				const existing = selections.get(sessionId);
				if (existing) return existing;
				const listeners = /* @__PURE__ */ new Set();
				const controller = {
					available: /* @__PURE__ */ new Map(),
					historyIntent: false,
					refreshScheduled: false,
					selected: /* @__PURE__ */ new Map(),
					selectNewTurns: true,
					sessionId,
					snapshots: /* @__PURE__ */ new Map(),
					snapshot: {
						active: false,
						allSelected: false,
						count: 0,
						selectedIds: /* @__PURE__ */ new Set(),
						total: 0
					},
					listeners,
					getSnapshot: () => controller.snapshot,
					subscribe: (listener) => {
						listeners.add(listener);
						return () => listeners.delete(listener);
					}
				};
				selections.set(sessionId, controller);
				return controller;
			};
			const syncExportButtons = (controller) => {
				const footer = controller.footer;
				const disabled = controller.selected.size === 0 || footer?.hasAttribute("data-dsh-share-export-busy");
				for (const button of footer?.querySelectorAll("[data-dsh-share-export-format]") ?? []) button.disabled = Boolean(disabled);
			};
			const refreshSelectionCopy = (controller) => {
				const strings = t(currentLocale());
				if (controller.scroll) {
					for (const button of controller.scroll.querySelectorAll("[data-dsh-share-turn-select]")) {
						const kind = button.dataset.dshShareTurnSelectKind;
						const id = selectionPartId(button.dataset.turnId ?? "", kind);
						const selected = controller.selected.has(id);
						button.setAttribute("aria-checked", String(selected));
						button.ariaLabel = kind === "question" ? selected ? strings.unselectQuestion : strings.selectQuestion : selected ? strings.unselectAnswer : strings.selectAnswer;
					}
					for (const content of controller.scroll.querySelectorAll("[data-dsh-share-select-content]")) {
						const kind = content.dataset.dshShareSelectContent;
						const id = selectionPartId(content.dataset.dshShareSelectTurnId ?? "", kind);
						if (controller.selected.has(id)) content.dataset.dshShareSelected = "";
						else delete content.dataset.dshShareSelected;
					}
				}
				if (controller.footer) {
					const all = controller.footer.querySelector("[data-dsh-share-select-all]");
					const allLabel = controller.footer.querySelector("[data-dsh-share-select-all-label]");
					const count = controller.footer.querySelector("[data-dsh-share-selection-count]");
					const cancel = controller.footer.querySelector("[data-dsh-share-selection-cancel]");
					if (all) {
						all.setAttribute("aria-checked", String(controller.snapshot.allSelected));
						if (all.ariaLabel !== strings.selectAll) all.ariaLabel = strings.selectAll;
					}
					if (allLabel && allLabel.textContent !== strings.selectAll) allLabel.textContent = strings.selectAll;
					const nextCount = strings.selectedCount(controller.selected.size);
					if (count && count.textContent !== nextCount) count.textContent = nextCount;
					if (cancel) {
						if (cancel.ariaLabel !== strings.cancelSelection) cancel.ariaLabel = strings.cancelSelection;
						if (cancel.title !== strings.cancelSelection) cancel.title = strings.cancelSelection;
					}
					const labels = formatLabels(strings);
					for (const button of controller.footer.querySelectorAll("[data-dsh-share-export-format]")) {
						const label = labels[button.dataset.dshShareExportFormat];
						if (!label) continue;
						if (button.textContent === label) continue;
						button.textContent = label;
						button.ariaLabel = label;
					}
					syncExportButtons(controller);
				}
			};
			const publishSelection = (controller, active) => {
				const total = [...controller.available.values()].reduce((sum, turn) => sum + selectionKinds(turn.content).length, 0);
				controller.snapshot = {
					active,
					allSelected: total > 0 && controller.selected.size === total,
					count: controller.selected.size,
					selectedIds: new Set(controller.selected.keys()),
					total
				};
				refreshSelectionCopy(controller);
				for (const listener of controller.listeners) listener();
			};
			let unsubscribeLocale;
			const subscribeSelectionLocale = () => {
				if (unsubscribeLocale || !options.subscribeLocale) return;
				unsubscribeLocale = options.subscribeLocale(() => {
					for (const controller of selections.values()) if (controller.snapshot.active) refreshSelectionCopy(controller);
				});
			};
			const unsubscribeSelectionLocaleIfIdle = () => {
				if ([...selections.values()].some((controller) => controller.snapshot.active)) return;
				unsubscribeLocale?.();
				unsubscribeLocale = void 0;
			};
			const cleanupSelectionDom = (controller) => {
				const scroll = controller.scroll;
				const scrollTop = scroll?.scrollTop;
				controller.observer?.disconnect();
				controller.observer = void 0;
				controller.resizeObserver?.disconnect();
				controller.resizeObserver = void 0;
				controller.footer?.remove();
				controller.footer = void 0;
				if (scroll) {
					if (controller.contentClickHandler) scroll.removeEventListener("click", controller.contentClickHandler);
					controller.contentClickHandler = void 0;
					for (const button of scroll.querySelectorAll("[data-dsh-share-turn-select]")) button.remove();
					for (const content of scroll.querySelectorAll("[data-dsh-share-select-content]")) {
						delete content.dataset.dshShareSelectContent;
						delete content.dataset.dshShareSelectTurnId;
						delete content.dataset.dshShareSelected;
					}
					for (const anchor of scroll.querySelectorAll("[data-dsh-share-select-anchor]")) delete anchor.dataset.dshShareSelectAnchor;
					for (const root of scroll.querySelectorAll("[data-dsh-share-select-range-root]")) delete root.dataset.dshShareSelectRangeRoot;
					delete scroll.dataset.dshShareSelection;
					if (scrollTop !== void 0) preserveScrollPosition(scroll, scrollTop);
				}
				controller.scroll = void 0;
				controller.refreshScheduled = false;
			};
			const resetSelection = (controller) => {
				controller.exportAbort?.abort();
				controller.exportAbort = void 0;
				cleanupSelectionDom(controller);
				controller.available.clear();
				controller.historyIntent = false;
				controller.selected.clear();
				controller.selectNewTurns = true;
				controller.snapshots.clear();
				publishSelection(controller, false);
				unsubscribeSelectionLocaleIfIdle();
			};
			const snapshotTurn = (controller, turn) => {
				const existing = controller.snapshots.get(turn.id);
				if (existing) return existing;
				const snapshot = snapshotTurnContent(turn.content);
				controller.snapshots.set(turn.id, snapshot);
				return snapshot;
			};
			const selectPart = (controller, turn, kind) => {
				const id = selectionPartId(turn.turn, kind);
				controller.selected.set(id, {
					content: snapshotTurn(controller, turn),
					id,
					kind,
					turn: turn.turn
				});
			};
			const togglePart = (controller, turn, kind) => {
				if (!controller.snapshot.active) return;
				if (!selectionKinds(turn.content).includes(kind)) return;
				controller.selectNewTurns = false;
				const id = selectionPartId(turn.turn, kind);
				if (controller.selected.has(id)) controller.selected.delete(id);
				else selectPart(controller, turn, kind);
				publishSelection(controller, true);
			};
			const toggleAll = (controller) => {
				if (controller.snapshot.allSelected) {
					controller.selected.clear();
					controller.selectNewTurns = false;
				} else {
					const selected = /* @__PURE__ */ new Map();
					for (const turn of controller.available.values()) for (const kind of selectionKinds(turn.content)) {
						const id = selectionPartId(turn.turn, kind);
						selected.set(id, {
							content: snapshotTurn(controller, turn),
							id,
							kind,
							turn: turn.turn
						});
					}
					controller.selected = selected;
					controller.selectNewTurns = true;
				}
				publishSelection(controller, true);
			};
			const createTurnSelectionButton = (controller, turn, kind) => {
				const button = makeButton(document, "dshShareTurnSelect");
				button.role = "checkbox";
				button.dataset.turnId = turn.id;
				button.dataset.dshShareTurnSelectKind = kind;
				const box = document.createElement("span");
				box.dataset.dshShareTurnSelectBox = "";
				box.append(createIcon(document, "check", 14));
				button.append(box);
				button.addEventListener("click", (event) => {
					event.preventDefault();
					event.stopPropagation();
					togglePart(controller, turn, kind);
				});
				return button;
			};
			const attachSelectionContent = (turn, anchor, kind) => {
				anchor.dataset.dshShareSelectContent = kind;
				anchor.dataset.dshShareSelectTurnId = turn.id;
			};
			const attachQuestionSelectionButton = (controller, turn, liveButtons) => {
				const anchor = turn.content.prompts[0];
				if (anchor === void 0) return;
				anchor.dataset.dshShareSelectAnchor = "";
				attachSelectionContent(turn, anchor, "question");
				let button = anchor.querySelector(":scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind=\"question\"]");
				if (!button) {
					button = createTurnSelectionButton(controller, turn, "question");
					anchor.prepend(button);
				}
				button.dataset.turnId = turn.id;
				liveButtons.add(button);
			};
			/**
			* 每个按钮直接挂在所属内容节点内，宿主分页卸载或复用该轮内容时按钮随之生灭，
			* 不会留在共享容器里变成孤立的框。
			*/
			const attachAnswerSelectionButton = (controller, turn, liveButtons) => {
				if (turn.content.answers.length === 0) return;
				const anchor = turn.content.answers.find((answer) => answer.closest("[hidden]") === null) ?? turn.content.answers[0];
				for (const content of turn.content.answers) {
					attachSelectionContent(turn, content, "answer");
					delete content.dataset.dshShareSelectRangeRoot;
				}
				anchor.dataset.dshShareSelectRangeRoot = "";
				let button;
				for (const content of turn.content.answers) {
					const existing = content.querySelector(":scope > [data-dsh-share-turn-select][data-dsh-share-turn-select-kind=\"answer\"]");
					if (!existing) continue;
					if (content === anchor) button = existing;
					else existing.remove();
				}
				if (!button) {
					button = createTurnSelectionButton(controller, turn, "answer");
					anchor.prepend(button);
				} else if (button.parentElement !== anchor) anchor.prepend(button);
				button.dataset.turnId = turn.id;
				liveButtons.add(button);
			};
			const attachSelectionButtons = (controller, turn, liveButtons) => {
				attachQuestionSelectionButton(controller, turn, liveButtons);
				attachAnswerSelectionButton(controller, turn, liveButtons);
			};
			const refreshSelection = (controller) => {
				const scroll = controller.scroll;
				if (!scroll || !controller.snapshot.active) return;
				const previous = controller.available;
				const available = /* @__PURE__ */ new Map();
				const previousParts = /* @__PURE__ */ new Set();
				for (const turn of previous.values()) for (const kind of selectionKinds(turn.content)) previousParts.add(selectionPartId(turn.turn, kind));
				const liveButtons = /* @__PURE__ */ new Set();
				for (const turn of selectableTurns(scroll)) {
					available.set(turn.id, turn);
					if (controller.selectNewTurns) for (const kind of selectionKinds(turn.content)) {
						const id = selectionPartId(turn.turn, kind);
						if (!previousParts.has(id)) selectPart(controller, turn, kind);
					}
					attachSelectionButtons(controller, turn, liveButtons);
				}
				controller.available = available;
				for (const button of scroll.querySelectorAll("[data-dsh-share-turn-select]")) if (!liveButtons.has(button)) button.remove();
				publishSelection(controller, true);
			};
			const scheduleRefresh = (controller) => {
				if (controller.refreshScheduled) return;
				controller.refreshScheduled = true;
				Promise.resolve().then(() => {
					controller.refreshScheduled = false;
					refreshSelection(controller);
				});
			};
			/** 按轮次号从当前 DOM 现算这一轮，挂上选择框并登记到 available。 */
			const adoptTurn = (controller, initialTurn) => {
				const scroll = controller.scroll;
				if (scroll === void 0) return void 0;
				const content = findTurnContentForTurn(scroll, initialTurn);
				if (content === void 0) return void 0;
				const turn = {
					content,
					id: String(initialTurn),
					turn: initialTurn
				};
				controller.available.set(turn.id, turn);
				attachSelectionButtons(controller, turn, /* @__PURE__ */ new Set());
				return turn;
			};
			/**
			* 单轮入口预选这一轮的提问和回答：`available` 里没有就按当前 DOM 现算一次；
			* 仍定位不到时把缺失写进状态行，既不静默不选，也不退回整段选择。
			*/
			const preselectTurn = (controller, initialTurn) => {
				const turn = controller.available.get(String(initialTurn)) ?? adoptTurn(controller, initialTurn);
				if (turn === void 0) {
					const status = controller.footer?.querySelector("[data-dsh-share-export-status]");
					if (status) status.textContent = t(currentLocale()).turnUnavailable;
					console.warn("[dsh-share] 单轮入口定位不到这一轮，未预选任何对话", {
						sessionId: controller.sessionId,
						initialTurn,
						renderedTurns: renderedTurnCount(controller)
					});
					return;
				}
				for (const kind of selectionKinds(turn.content)) selectPart(controller, turn, kind);
			};
			const createSelectionFooter = (controller) => {
				const strings = t(currentLocale());
				const footer = document.createElement("div");
				footer.dataset.dshShareSelectionFooter = "";
				const inner = document.createElement("div");
				inner.dataset.dshShareSelectionFooterInner = "";
				const selectAll = makeButton(document, "dshShareSelectAll");
				selectAll.role = "checkbox";
				selectAll.ariaLabel = strings.selectAll;
				const selectAllBox = document.createElement("span");
				selectAllBox.dataset.dshShareSelectAllBox = "";
				selectAllBox.append(createIcon(document, "check", 14));
				const selectAllLabel = document.createElement("span");
				selectAllLabel.dataset.dshShareSelectAllLabel = "";
				selectAllLabel.textContent = strings.selectAll;
				selectAll.append(selectAllBox, selectAllLabel);
				selectAll.addEventListener("click", () => toggleAll(controller));
				const divider = document.createElement("span");
				divider.dataset.dshShareSelectionDivider = "";
				const count = document.createElement("span");
				count.dataset.dshShareSelectionCount = "";
				const cancel = makeButton(document, "dshShareSelectionCancel");
				cancel.ariaLabel = strings.cancelSelection;
				cancel.title = strings.cancelSelection;
				cancel.append(createIcon(document, "close", 16));
				cancel.addEventListener("click", () => resetSelection(controller));
				const exportGroup = document.createElement("div");
				exportGroup.dataset.dshShareExportGroup = "";
				const exportButtons = /* @__PURE__ */ new Map();
				const labels = formatLabels(strings);
				for (const format of [
					"markdown",
					"html",
					"image"
				]) {
					const button = makeButton(document, "dshShareExportFormat");
					button.dataset.dshShareExportFormat = format;
					button.ariaLabel = labels[format];
					button.textContent = labels[format];
					exportButtons.set(format, button);
					exportGroup.append(button);
				}
				const hideProcessToggle = document.createElement("label");
				hideProcessToggle.dataset.dshShareSelectionHideProcess = "";
				const hideProcessInput = document.createElement("input");
				hideProcessInput.type = "checkbox";
				hideProcessInput.dataset.dshShareSelectionHideProcessInput = "";
				const hideProcessLabel = document.createElement("span");
				hideProcessLabel.dataset.dshShareSelectionHideProcessLabel = "";
				hideProcessLabel.textContent = strings.hideProcess;
				hideProcessToggle.append(hideProcessInput, hideProcessLabel);
				const selectionStorage = () => {
					try {
						return document.defaultView?.localStorage;
					} catch {
						return;
					}
				};
				const readSelectionSettings = () => ({
					...loadShareSettings(selectionStorage()),
					hideProcess: hideProcessInput.checked
				});
				const syncHideProcess = () => {
					hideProcessInput.checked = loadShareSettings(selectionStorage()).hideProcess;
					hideProcessLabel.textContent = t(currentLocale()).hideProcess;
				};
				syncHideProcess();
				hideProcessInput.addEventListener("change", () => {
					saveShareSettings(selectionStorage(), readSelectionSettings());
				});
				const exportStatus = document.createElement("span");
				exportStatus.role = "status";
				exportStatus.dataset.dshShareExportStatus = "";
				const setExportBusy = (busy) => {
					if (busy) footer.dataset.dshShareExportBusy = "";
					else delete footer.dataset.dshShareExportBusy;
					footer.ariaBusy = String(busy);
					if (controller.footer === footer) syncExportButtons(controller);
				};
				/** 失败文案带上异常类型，避免只剩一句「失败」看不出原因。 */
				const describeFailure = (error) => {
					if (error instanceof Error) return error.message ? `${error.name}: ${error.message}` : error.name;
					return String(error);
				};
				/**
				* 归一与截图失败自带阶段、尝试次数与 HTTP 状态，直接用它写好的原因；其余错误补上异常类型。
				*/
				const failureDetail = (error) => error instanceof ShareNormalizeError || error instanceof ShareScreenshotError ? error.message : describeFailure(error);
				/**
				* 整段会话入口要把更早的历史补进页面：加载到会话开头之前导出会静默缺前半段，
				* 所以按页补载，失败就显式失败。单轮入口的范围只在已渲染的轮次内，不需要补载。
				*/
				const hydrateForArchive = async (copy, signal) => {
					if (!controller.historyIntent) return;
					const history = options.history?.(controller.sessionId);
					if (history === void 0 || !history.hasMore()) return;
					await hydrateHistory(history, {
						renderedTurns: () => renderedTurnCount(controller),
						settle: settleAfterPaint,
						signal,
						onProgress: (pages) => {
							exportStatus.textContent = copy.historyLoading(pages);
						}
					});
				};
				/** 把选中内容补成「完整、展开、已高亮」，返回采集后还原宿主状态的还原器。 */
				const normalizeForArchive = async (selected, settings, copy, signal) => {
					const scroll = controller.scroll;
					if (!scroll) return void 0;
					const roots = selected.flatMap((part) => {
						const live = controller.available.get(String(part.turn));
						if (live === void 0) return [];
						return part.kind === "question" ? live.content.prompts : visibleAssistantElements(live.content.answers, settings.hideProcess);
					});
					if (roots.length === 0) return void 0;
					exportStatus.textContent = copy.archiveNormalizing;
					return normalizeArchiveState({
						roots,
						scroll,
						settle: settleAfterPaint,
						signal
					});
				};
				/** 采集用的消息：从归一后的实时 DOM 重新克隆，采完立刻还原宿主状态。 */
				const archiveMessages = (selected, normalization) => {
					try {
						return selectedPartsToShareMessages(selected.map((part) => snapshotLivePart(controller, part)));
					} finally {
						normalization?.restore();
					}
				};
				const exportInFormat = async (format) => {
					if (footer.hasAttribute("data-dsh-share-export-busy")) return;
					if (controller.selected.size === 0) return;
					const locale = currentLocale();
					const copy = t(locale);
					const title = controller.title;
					const settings = readSelectionSettings();
					const abort = new AbortController();
					controller.exportAbort?.abort();
					controller.exportAbort = abort;
					setExportBusy(true);
					exportStatus.textContent = format === "markdown" ? copy.markdownExporting : format === "html" ? copy.htmlExporting : copy.imageExporting;
					try {
						await hydrateForArchive(copy, abort.signal);
						if (!footer.isConnected) return;
						refreshSelection(controller);
						const selected = [...controller.selected.values()].sort((left, right) => left.turn - right.turn);
						if (!selected.length) throw new Error("没有选中任何对话");
						if (format === "markdown") {
							const turns = await fetchTranscript(controller.sessionId, [...new Set(selected.map((item) => item.turn))], abort.signal);
							if (!footer.isConnected) return;
							const markdown = createShareMarkdownFromTranscript(selectTranscriptSegments(turns, selected), locale, settings);
							if (!markdown) throw new Error("会话原文为空，无法生成 Markdown");
							downloadMarkdownFile(document, markdown, title);
							resetSelection(controller);
							return;
						}
						const normalization = await normalizeForArchive(selected, settings, copy, abort.signal);
						const archive = await createShareHtml(document, archiveMessages(selected, normalization), locale, settings);
						if (!footer.isConnected) return;
						if (format === "html") {
							downloadHtmlFile(document, archive.html, title);
							resetSelection(controller);
							return;
						}
						exportStatus.textContent = copy.imageRendering;
						const blob = await requestShareScreenshot(archive.html, abort.signal);
						if (!footer.isConnected) return;
						downloadImageFile(document, blob, title);
						resetSelection(controller);
					} catch (error) {
						if (!footer.isConnected || abort.signal.aborted) return;
						exportStatus.textContent = format === "markdown" ? copy.markdownFailed(failureDetail(error)) : format === "html" ? copy.htmlFailed(failureDetail(error)) : copy.imageFailed(failureDetail(error));
					} finally {
						if (controller.exportAbort === abort) controller.exportAbort = void 0;
						setExportBusy(false);
					}
				};
				for (const [format, button] of exportButtons) button.addEventListener("click", () => {
					exportInFormat(format);
				});
				inner.append(selectAll, divider, count, hideProcessToggle, exportGroup, cancel, exportStatus);
				footer.append(inner);
				return footer;
			};
			const enterSelection = (sessionId, source, initialTurn, title) => {
				for (const [id, other] of selections) if (id !== sessionId && other.snapshot.active) resetSelection(other);
				const controller = selectionFor(sessionId);
				if (controller.snapshot.active) return;
				resetSelection(controller);
				controller.title = title;
				const root = source?.closest("[data-phase]");
				const scroll = root?.querySelector("[data-conversation-scroll]") ?? document.querySelector("[data-conversation-scroll]");
				if (!scroll) {
					console.warn("[dsh-share] 找不到 [data-conversation-scroll]，无法进入选择模式", {
						sessionId,
						hasPhaseRoot: Boolean(root)
					});
					return;
				}
				subscribeSelectionLocale();
				const scrollTop = scroll.scrollTop;
				controller.scroll = scroll;
				controller.historyIntent = initialTurn === void 0;
				controller.selectNewTurns = initialTurn === void 0;
				scroll.dataset.dshShareSelection = "";
				controller.contentClickHandler = (event) => {
					const target = event.target;
					if (!(target instanceof Element)) return;
					if (target.closest("[data-dsh-share-turn-select]")) return;
					const content = target.closest("[data-dsh-share-select-content]");
					if (!content || !scroll.contains(content)) return;
					const kind = content.dataset.dshShareSelectContent;
					if (kind !== "question" && kind !== "answer") return;
					const turn = controller.available.get(content.dataset.dshShareSelectTurnId ?? "");
					if (!turn) return;
					event.preventDefault();
					event.stopPropagation();
					togglePart(controller, turn, kind);
				};
				scroll.addEventListener("click", controller.contentClickHandler);
				const ResizeObserverConstructor = document.defaultView?.ResizeObserver;
				if (ResizeObserverConstructor) {
					controller.resizeObserver = new ResizeObserverConstructor(() => scheduleRefresh(controller));
					controller.resizeObserver.observe(scroll);
				}
				publishSelection(controller, true);
				refreshSelection(controller);
				controller.footer = createSelectionFooter(controller);
				scroll.append(controller.footer);
				if (initialTurn !== void 0) preselectTurn(controller, initialTurn);
				publishSelection(controller, true);
				const MutationObserverConstructor = document.defaultView?.MutationObserver;
				if (MutationObserverConstructor) {
					controller.observer = new MutationObserverConstructor((records) => {
						if (records.some(mutationNeedsSelectionRefresh)) scheduleRefresh(controller);
					});
					controller.observer.observe(scroll, {
						attributeFilter: ["hidden"],
						attributes: true,
						childList: true,
						subtree: true
					});
				}
				preserveScrollPosition(scroll, scrollTop);
			};
			let disposed = false;
			return {
				document,
				getLocale: currentLocale,
				selectionFor,
				enterSelection,
				cancelSelection: (sessionId) => {
					resetSelection(selectionFor(sessionId));
				},
				toggleSelection: (sessionId, turnId, kind) => {
					const controller = selectionFor(sessionId);
					const turn = controller.available.get(turnId);
					if (turn) togglePart(controller, turn, kind);
				},
				dispose: () => {
					if (disposed) return;
					disposed = true;
					for (const controller of selections.values()) {
						controller.exportAbort?.abort();
						cleanupSelectionDom(controller);
						controller.listeners.clear();
						controller.available.clear();
						controller.selected.clear();
						controller.snapshots.clear();
					}
					selections.clear();
					unsubscribeLocale?.();
					unsubscribeLocale = void 0;
					style.remove();
				}
			};
		}
		//#endregion
		//#region src/client/markdown.ts
		/**
		* 兼容层：把已渲染的消息节点取成纯文本后交给 transcript 排版器。
		* 导出的主路径由 runtime 直接调用 `createShareMarkdownFromTranscript`，这里只保留旧入口可用，
		* 不再做 DOM→Markdown 的格式反推。
		*/
		function createShareMarkdown(messages, locale, settings) {
			return createShareMarkdownFromTranscript(messages.map((message) => ({
				omittedBefore: message.omittedBefore,
				role: message.role,
				text: textOf(message.role === "assistant" ? visibleAssistantElements(message.elements, settings.hideProcess) : message.elements),
				turn: message.turn
			})), locale, settings);
		}
		function textOf(elements) {
			return elements.map((element) => element.textContent ?? "").filter((text) => text.trim() !== "").join("\n\n");
		}
		//#endregion
		//#region src/client/index.ts
		const name = "dsh-share/client";
		const inject = [
			"slots",
			"locale",
			"sessions"
		];
		/** 官方 assistant-actions 插槽中的分享入口。 */
		function ShareAction({ sessionId, shareRuntime, useShareLocale, useSessions }) {
			const conversationTitle = useSessions((snapshot) => snapshot.byId[sessionId]?.title);
			const strings = t(normalizeShareLocale(useShareLocale((snapshot) => snapshot.active)));
			const button = (0, react.createElement)("button", {
				type: "button",
				"data-dsh-share-button": "",
				"aria-label": strings.share,
				onClick: (event) => {
					const source = event.currentTarget;
					const turn = findActionTurn(source);
					if (event.detail > 0) source.blur();
					if (turn === void 0) {
						console.warn("[dsh-share] 单轮分享按钮定位不到所属轮次，不预选任何对话", {
							sessionId: String(sessionId),
							hasTurnTail: source.closest("[data-turn-tail]") !== null,
							hasTurnRow: source.closest("[data-chat-turn]") !== null
						});
						shareRuntime.enterSelection(String(sessionId), source, UNRESOLVED_TURN, conversationTitle);
						return;
					}
					shareRuntime.enterSelection(String(sessionId), source, turn, conversationTitle);
				}
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives_client.IconShareOutlineRegular, { size: 16 }));
			return (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives_client.Tooltip, {
				label: strings.shareTooltip,
				side: "bottom",
				children: button
			});
		}
		/** 官方 Session Header 右侧 utilities 插槽中的多轮分享入口。 */
		function ShareConversationAction({ sessionId, shareRuntime, useShareLocale, useShareSelection, useSessions }) {
			const conversationTitle = useSessions((snapshot) => snapshot.byId[sessionId]?.title);
			const strings = t(normalizeShareLocale(useShareLocale((snapshot) => snapshot.active)));
			if (useShareSelection((snapshot) => snapshot.active)) return (0, react.createElement)(react.Fragment);
			const button = (0, react.createElement)("button", {
				type: "button",
				"data-dsh-share-conversation": "",
				"aria-label": strings.shareConversation,
				onClick: (event) => {
					if (event.detail > 0) event.currentTarget.blur();
					shareRuntime.enterSelection(String(sessionId), event.currentTarget, void 0, conversationTitle);
				}
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives_client.IconShareOutlineRegular, { size: 16 }));
			return (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives_client.Tooltip, {
				label: strings.shareConversation,
				side: "bottom",
				children: button
			});
		}
		function apply(ctx) {
			let sharedRuntime;
			let registrations = 0;
			/**
			* 归档页要覆盖整段会话，需要宿主把更早的历史灌进页面。
			* 加载器由会话服务提供（`loadOlder` 自带串行约束），这里只把它折成页面推进所需的三件事。
			*/
			const historyFor = (sessionId) => {
				const binding = ctx.sessions.binding(sessionId);
				if (binding === void 0) return void 0;
				const session = binding.session;
				return {
					failed: () => session.getSnapshot().historyLoadStatus === "error",
					hasMore: () => session.getSnapshot().hasMore,
					loadOlder: () => session.loadOlder()
				};
			};
			const runtimeForRegistration = () => {
				sharedRuntime ??= createShareRuntime(document, {
					getLocale: () => normalizeShareLocale(ctx.locale.getLocale().active),
					history: historyFor,
					subscribeLocale: (listener) => ctx.locale.subscribe(listener)
				});
				return sharedRuntime;
			};
			const injectFace = (sessionId) => {
				const runtime = runtimeForRegistration();
				return {
					hooks: {
						shareLocale: ctx.locale,
						shareSelection: runtime.selectionFor(String(sessionId))
					},
					shareRuntime: runtime
				};
			};
			const cleanup = (disposeRegistration) => {
				registrations += 1;
				return () => {
					disposeRegistration();
					registrations -= 1;
					if (registrations === 0) {
						sharedRuntime?.dispose();
						sharedRuntime = void 0;
					}
				};
			};
			ctx.slots.inject("conversation.chat.assistant-actions", () => {
				const disposeRegistration = ctx.slots.register({
					name: "conversation.chat.assistant-actions",
					id: "share",
					order: 20,
					inject: injectFace
				}, ShareAction);
				return cleanup(disposeRegistration);
			});
			ctx.slots.inject("conversation.session.header.utilities", () => {
				const disposeRegistration = ctx.slots.register({
					name: "conversation.session.header.utilities",
					id: "share-conversation",
					order: -10,
					inject: injectFace
				}, ShareConversationAction);
				return cleanup(disposeRegistration);
			});
		}
		//#endregion
		exports.DEFAULT_SHARE_SETTINGS = DEFAULT_SHARE_SETTINGS;
		exports.ShareAction = ShareAction;
		exports.ShareConversationAction = ShareConversationAction;
		exports.UNRESOLVED_TURN = UNRESOLVED_TURN;
		exports.apply = apply;
		exports.createShareMarkdown = createShareMarkdown;
		exports.createShareRuntime = createShareRuntime;
		exports.findTurnContent = findTurnContent;
		exports.findTurnContentFromAction = findTurnContentFromAction;
		exports.inject = inject;
		exports.loadShareSettings = loadShareSettings;
		exports.name = name;
		exports.saveShareSettings = saveShareSettings;
		return module.exports;
	}
});
