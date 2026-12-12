import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
//#region src/client/host-route.ts
/**
* Host 与 Client 共用的路由契约。
* transcript 侧把 session log 原文按轮次聚合成 JSON，screenshot 侧把归档页 HTML 渲染成 PNG；
* 两侧共用同一份路径常量，避免各写一份。
*/
/** Host 注册的绝对路径；`/api` 前缀由 Connection 的共享 Fetch 通道承载并完成认证。 */
const SHARE_TRANSCRIPT_PATH = "/api/share.transcript";
SHARE_TRANSCRIPT_PATH.slice(1);
/** Host 注册的截图绝对路径；`/api` 前缀由 Connection 的共享 Fetch 通道承载并完成认证。 */
const SHARE_SCREENSHOT_PATH = "/api/share.screenshot";
SHARE_SCREENSHOT_PATH.slice(1);
/**
* 解析 `turns` 查询参数。
* @param value - 逗号分隔的正整数轮次列表。
* @returns 去重后的轮次列表；空值或非法项返回 undefined。
*/
function parseTurnList(value) {
	const turns = [];
	for (const part of value.split(",")) {
		const text = part.trim();
		if (text === "") return void 0;
		const turn = Number(text);
		if (!Number.isSafeInteger(turn) || turn < 1) return void 0;
		if (!turns.includes(turn)) turns.push(turn);
	}
	return turns.length === 0 ? void 0 : turns;
}
//#endregion
//#region src/screenshot.ts
/**
* Host 侧截图：用真实 Chromium 渲染 Client 传来的自包含归档页，整页取成一张 PNG。
*
* 归档页保留宿主同一次构建的 DOM 与样式，只有真实渲染引擎才能给出与导出 HTML 一致的结果，
* 所以 Host 自己起一个无头实例，全程走 DevTools 协议，不写临时 HTML 文件：
* 启动 → 读 `DevToolsActivePort` → `/json/list` → WebSocket → `Page.setDocumentContent`
* → 字体与排版就绪 → 量出内容宽高 → `Emulation.setDeviceMetricsOverride` → `Page.captureScreenshot`。
*
* 每一步失败都带阶段显式抛出 {@link ScreenshotError}：截图是重操作，静默产出空图或半张图
* 会让用户拿到坏产物还以为是成功。
*/
/** 单边设备像素上限：超过它 Chromium 无法整页出图，只能显式失败。 */
const MAX_SIDE_DEVICE_PIXELS = 32768;
/** 等 `DevToolsActivePort` 出现的轮询间隔；端口一般在几百毫秒内写好。 */
const DEVTOOLS_POLL_INTERVAL_MS = 20;
/** 结束进程树时给 SIGTERM 的宽限。 */
const TERMINATION_GRACE_MS = 2e3;
/** PNG 文件头，用来确认 DevTools 回的是图片而不是错误文本。 */
const PNG_SIGNATURE = [
	137,
	80,
	78,
	71,
	13,
	10,
	26,
	10
];
/** PATH 里可能出现的 Chromium 可执行文件名。 */
const EXECUTABLE_NAMES = [
	"chrome-headless-shell",
	"chromium",
	"chromium-browser",
	"google-chrome",
	"google-chrome-stable"
];
var ScreenshotError = class extends Error {
	stage;
	constructor(stage, message, options) {
		super(message, options);
		this.name = "ScreenshotError";
		this.stage = stage;
	}
};
/**
* 把归档页 HTML 渲染成 PNG 字节。
* @param options - 归档页、渲染参数与取消信号。
* @returns PNG 字节；尺寸与内容不符、Chromium 报错或超时都会抛出 {@link ScreenshotError}。
*/
async function captureScreenshot(options) {
	const guard = new AbortController();
	const timer = setTimeout(() => {
		guard.abort(new ScreenshotError("timeout", `screenshot did not finish within ${options.timeoutMs}ms`));
	}, options.timeoutMs);
	const cancel = () => {
		guard.abort(new ScreenshotError("cancelled", "the screenshot request was cancelled"));
	};
	options.signal?.addEventListener("abort", cancel, { once: true });
	if (options.signal?.aborted === true) cancel();
	let child;
	let client;
	let profile;
	try {
		if (guard.signal.aborted) throw guard.signal.reason;
		const runtime = await resolveRuntime(options);
		profile = await mkdtemp(join(tmpdir(), "dsh-share-")).catch((error) => {
			throw new ScreenshotError("launch-chromium", "failed to create the temporary Chromium profile", { cause: error });
		});
		child = launchChromium(runtime, profile);
		client = await connectDevTools(await readDevToolsPort(profile, child, guard), guard);
		return await renderScreenshot(client, options, guard);
	} finally {
		try {
			client?.close();
		} finally {
			if (child !== void 0) await terminate(child);
			if (profile !== void 0) await removeProfile(profile);
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", cancel);
		}
	}
}
async function resolveRuntime(options) {
	return {
		executable: await resolveChromium(options.chromiumPath),
		libraryPath: await resolveLibraryPath(options.chromiumLibPath)
	};
}
/**
* 定位 Chromium：显式配置优先，其次 Playwright 的版本缓存目录，最后 PATH。
* 只内置常见布局，其余平台上的安装位置靠 `chromiumPath` 配置。
*/
async function resolveChromium(configured) {
	if (configured !== void 0 && configured !== "") {
		if (!await isExecutable(configured)) throw new ScreenshotError("resolve-runtime", "the configured chromiumPath is not an executable file");
		return configured;
	}
	for (const candidate of await playwrightCandidates()) if (await isExecutable(candidate)) return candidate;
	for (const name of EXECUTABLE_NAMES) {
		const found = await findByPath(name);
		if (found !== void 0) return found;
	}
	throw new ScreenshotError("resolve-runtime", "no Chromium executable found; set chromiumPath in the plugin config");
}
/**
* Playwright 缓存里的 Chromium，headless shell 优先：它启动更快，渲染结果与完整版一致。
* 同一种布局下按版本号倒序，取最新安装的那份。
*/
async function playwrightCandidates() {
	const root = join(homedir(), ".cache", "ms-playwright");
	let entries;
	try {
		entries = await readdir(root);
	} catch {
		return [];
	}
	const layouts = [{
		pattern: /^chromium_headless_shell-(\d+)$/,
		relative: ["chrome-headless-shell-linux64", "chrome-headless-shell"]
	}, {
		pattern: /^chromium-(\d+)$/,
		relative: ["chrome-linux64", "chrome"]
	}];
	const found = [];
	for (const entry of entries) for (const [preference, layout] of layouts.entries()) {
		const matched = layout.pattern.exec(entry);
		if (matched === null) continue;
		found.push({
			path: join(root, entry, ...layout.relative),
			preference,
			version: Number(matched[1])
		});
	}
	found.sort((left, right) => right.version - left.version || left.preference - right.preference);
	return found.map((candidate) => candidate.path);
}
async function resolveLibraryPath(configured) {
	if (configured !== void 0 && configured !== "") {
		if (!await isDirectory(configured)) throw new ScreenshotError("resolve-runtime", "the configured chromiumLibPath is not a directory");
		return configured;
	}
	const fallback = join(homedir(), ".dsh", "tools", "chromium-libs");
	return await isDirectory(fallback) ? fallback : void 0;
}
function launchChromium(runtime, profile) {
	const environment = { ...process.env };
	if (runtime.libraryPath !== void 0) {
		const existing = environment["LD_LIBRARY_PATH"];
		environment["LD_LIBRARY_PATH"] = existing === void 0 || existing === "" ? runtime.libraryPath : `${runtime.libraryPath}${delimiter}${existing}`;
	}
	return spawn(runtime.executable, [
		"--headless",
		"--no-sandbox",
		"--disable-gpu",
		"--disable-dev-shm-usage",
		"--hide-scrollbars",
		"--remote-debugging-port=0",
		`--user-data-dir=${profile}`,
		"about:blank"
	], {
		detached: true,
		env: environment,
		stdio: [
			"ignore",
			"ignore",
			"ignore"
		]
	});
}
/**
* 读 Chromium 写下的调试端口。
* 文件出现前也可能直接等到进程退出或启动失败，这两种情况立刻显式失败，不空等到总时限。
*/
async function readDevToolsPort(profile, child, guard) {
	const file = join(profile, "DevToolsActivePort");
	let failure;
	const onError = (error) => {
		failure = error;
	};
	const onExit = (code, signal) => {
		failure = /* @__PURE__ */ new Error(`chromium exited before the DevTools port appeared (code ${String(code)}, signal ${String(signal)})`);
	};
	child.once("error", onError);
	child.once("exit", onExit);
	try {
		for (;;) {
			if (guard.signal.aborted) throw guard.signal.reason;
			if (failure !== void 0) throw new ScreenshotError("launch-chromium", `chromium could not be started: ${failure.message}`, { cause: failure });
			const port = await readPort(file);
			if (port !== void 0) return port;
			await delay(DEVTOOLS_POLL_INTERVAL_MS);
		}
	} finally {
		child.off("error", onError);
		child.off("exit", onExit);
	}
}
async function readPort(file) {
	let text;
	try {
		text = await readFile(file, "utf8");
	} catch {
		return;
	}
	const port = Number(text.split("\n", 1)[0]?.trim());
	return Number.isSafeInteger(port) && port > 0 ? port : void 0;
}
/** 连到页面 target：`/json/list` 里挑一个 page，拿它的 WebSocket 地址。 */
async function connectDevTools(port, guard) {
	const targets = await step(guard, "connect-devtools", "the DevTools target list", fetchTargets(port));
	const target = targets.find((item) => item["type"] === "page" && typeof item["webSocketDebuggerUrl"] === "string") ?? targets.find((item) => typeof item["webSocketDebuggerUrl"] === "string");
	if (target === void 0) throw new ScreenshotError("connect-devtools", "Chromium exposed no page target to attach to");
	return DevToolsClient.open(target["webSocketDebuggerUrl"], guard);
}
async function fetchTargets(port) {
	const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`);
	if (!response.ok) throw new Error(`the DevTools target list answered ${String(response.status)}`);
	const body = await response.json();
	return Array.isArray(body) ? body.filter(isRecord) : [];
}
/**
* 一次页面的最小 CDP 流程。
* 归档页无脚本、无远程资源，需要的只有注入、等字体、量尺寸、取图这四步。
*/
async function renderScreenshot(client, options, guard) {
	await step(guard, "inject-document", "Page.enable", client.send("Page.enable"));
	const frameId = recordOf$1(recordOf$1((await step(guard, "inject-document", "Page.getFrameTree", client.send("Page.getFrameTree")))["frameTree"])?.["frame"])?.["id"];
	if (typeof frameId !== "string") throw new ScreenshotError("inject-document", "DevTools reported no root frame to inject into");
	await step(guard, "inject-document", "Page.setDocumentContent", client.send("Page.setDocumentContent", {
		frameId,
		html: options.html
	}));
	await settleDocument(client, guard);
	const size = await measurePage(client, guard, options.deviceScaleFactor);
	await step(guard, "measure-page", "Emulation.setDeviceMetricsOverride", client.send("Emulation.setDeviceMetricsOverride", {
		deviceScaleFactor: options.deviceScaleFactor,
		height: size.height,
		mobile: false,
		width: size.width
	}));
	const data = (await step(guard, "capture", "Page.captureScreenshot", client.send("Page.captureScreenshot", {
		captureBeyondViewport: true,
		format: "png"
	})))["data"];
	if (typeof data !== "string" || data === "") throw new ScreenshotError("capture", "Chromium returned no screenshot data");
	const bytes = Buffer.from(data, "base64");
	assertPng(bytes);
	return bytes;
}
/**
* 等字体与首轮排版稳定。
* 用定时器而不是 `requestAnimationFrame`：无头 shell 不保证推进帧调度，定时器一定会跑。
* 归档页的字体与图片都是 data URI，所以这里不需要等任何网络。
*/
async function settleDocument(client, guard) {
	await step(guard, "inject-document", "document.fonts.ready", client.send("Runtime.evaluate", {
		awaitPromise: true,
		expression: `(() => {
  const ready = typeof document.fonts?.ready?.then === 'function' ? document.fonts.ready : Promise.resolve()
  return ready.then(() => new Promise(resolve => setTimeout(() => setTimeout(resolve, 0), 0))).then(() => true)
})()`,
		returnByValue: true
	}));
}
/**
* 量整页内容尺寸。
* `Page.getLayoutMetrics` 的 `cssContentSize` 在内容不足一屏时给的是视口尺寸，所以再读一次滚动尺寸；
* 两个来源取较大值，长归档页既不会只截一屏，也不会缩到视口大小。
*/
async function measurePage(client, guard, scale) {
	const css = recordOf$1((await step(guard, "measure-page", "Page.getLayoutMetrics", client.send("Page.getLayoutMetrics")))["cssContentSize"]);
	const scrolled = recordOf$1(recordOf$1((await step(guard, "measure-page", "the document scroll size", client.send("Runtime.evaluate", {
		expression: `(() => {
  const root = document.documentElement
  const body = document.body
  return {
    height: Math.ceil(Math.max(root ? root.scrollHeight : 0, body ? body.scrollHeight : 0)),
    width: Math.ceil(Math.max(root ? root.scrollWidth : 0, body ? body.scrollWidth : 0)),
  }
})()`,
		returnByValue: true
	})))["result"])?.["value"]);
	const width = Math.max(1, Math.ceil(Math.max(numberOf(css?.["width"]), numberOf(scrolled?.["width"]))));
	const height = Math.max(1, Math.ceil(Math.max(numberOf(css?.["height"]), numberOf(scrolled?.["height"]))));
	for (const [axis, cssPixels] of [["width", width], ["height", height]]) {
		const pixels = Math.ceil(cssPixels * scale);
		if (pixels > MAX_SIDE_DEVICE_PIXELS) throw new ScreenshotError("measure-page", `${axis} would be ${String(pixels)} device pixels, above the Chromium limit of ${String(MAX_SIDE_DEVICE_PIXELS)} (content ${String(cssPixels)} CSS px at scale ${String(scale)})`);
	}
	return {
		height,
		width
	};
}
function assertPng(bytes) {
	if (!(bytes.byteLength > PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte))) throw new ScreenshotError("capture", `Chromium returned ${String(bytes.byteLength)} bytes that are not a PNG`);
}
/** 一条命令或一次等待，超时与取消都换成带阶段或取消原因的错误。 */
function step(guard, stage, what, work) {
	if (guard.signal.aborted) return Promise.reject(guard.signal.reason);
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(guard.signal.reason);
		guard.signal.addEventListener("abort", onAbort, { once: true });
		work.then((value) => {
			guard.signal.removeEventListener("abort", onAbort);
			resolve(value);
		}, (error) => {
			guard.signal.removeEventListener("abort", onAbort);
			reject(error instanceof ScreenshotError ? error : new ScreenshotError(stage, `${what} failed: ${messageOf(error)}`, { cause: error }));
		});
	});
}
/** 极简 CDP 客户端：自增 id、待决表、错误应答转成失败。 */
var DevToolsClient = class DevToolsClient {
	socket;
	pending = /* @__PURE__ */ new Map();
	nextId = 1;
	closed;
	constructor(socket) {
		this.socket = socket;
	}
	static async open(url, guard) {
		const socket = new WebSocket(url);
		const client = new DevToolsClient(socket);
		socket.addEventListener("message", (event) => {
			client.receive(event.data);
		});
		socket.addEventListener("close", () => {
			client.fail(new ScreenshotError("connect-devtools", "the DevTools connection closed unexpectedly"));
		});
		await step(guard, "connect-devtools", "the DevTools WebSocket", new Promise((resolve, reject) => {
			socket.addEventListener("open", () => {
				resolve();
			}, { once: true });
			socket.addEventListener("error", () => {
				reject(/* @__PURE__ */ new Error("the DevTools WebSocket could not be opened"));
			}, { once: true });
		}));
		return client;
	}
	send(method, params = {}) {
		if (this.closed !== void 0) return Promise.reject(this.closed);
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, {
				reject,
				resolve
			});
			try {
				this.socket.send(JSON.stringify({
					id,
					method,
					params
				}));
			} catch (error) {
				this.pending.delete(id);
				reject(error);
			}
		});
	}
	close() {
		this.fail(new ScreenshotError("connect-devtools", "the DevTools connection was closed"));
		this.socket.close();
	}
	fail(error) {
		this.closed ??= error;
		for (const [id, pending] of this.pending) {
			this.pending.delete(id);
			pending.reject(error);
		}
	}
	receive(data) {
		if (typeof data !== "string") return;
		let message;
		try {
			message = JSON.parse(data);
		} catch {
			return;
		}
		const record = recordOf$1(message);
		const id = record?.["id"];
		if (typeof id !== "number") {
			if (record?.["method"] === "Inspector.targetCrashed") this.fail(new ScreenshotError("renderer-crashed", "the Chromium renderer crashed while rendering the archive page"));
			return;
		}
		const pending = this.pending.get(id);
		if (pending === void 0) return;
		this.pending.delete(id);
		const error = recordOf$1(record?.["error"]);
		if (error !== void 0) {
			pending.reject(/* @__PURE__ */ new Error(`${String(error["message"] ?? "DevTools command failed")} (${String(error["code"] ?? "unknown")})`));
			return;
		}
		pending.resolve(recordOf$1(record?.["result"]) ?? {});
	}
};
/** 终止 Chromium 进程树：先 SIGTERM 给有界宽限，进程忽略它再 SIGKILL。 */
async function terminate(child) {
	const pid = child.pid;
	if (pid === void 0 || child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise((resolve) => {
		child.once("exit", () => {
			resolve();
		});
	});
	for (const signal of ["SIGTERM", "SIGKILL"]) {
		try {
			process.kill(-pid, signal);
		} catch {
			child.kill(signal);
		}
		if (await settledWithin(exited, TERMINATION_GRACE_MS)) return;
	}
}
function settledWithin(done, ms) {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			resolve(false);
		}, ms);
		done.then(() => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}
async function removeProfile(profile) {
	await rm(profile, {
		force: true,
		maxRetries: 3,
		recursive: true
	}).catch(() => {});
}
async function isExecutable(path) {
	return access(path, constants.X_OK).then(() => true, () => false);
}
async function isDirectory(path) {
	return access(path, constants.R_OK).then(() => true, () => false);
}
async function findByPath(name) {
	for (const directory of (process.env["PATH"] ?? "").split(delimiter)) {
		if (directory === "") continue;
		const candidate = join(directory, name);
		if (await isExecutable(candidate)) return candidate;
	}
}
function delay(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}
function numberOf(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function isRecord(value) {
	return typeof value === "object" && value !== null;
}
function recordOf$1(value) {
	return isRecord(value) ? value : void 0;
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
//#endregion
//#region src/host.ts
/** session-query 用稳定的机器码报告会话不存在，Host 据此区分 404 与其他失败。 */
const SESSION_NOT_FOUND_CODE = "SESSION_QUERY_SESSION_NOT_FOUND";
/** 工具摘要只保留一行，长参数按字符截断。 */
const TOOL_SUMMARY_MAX_CHARS = 120;
/**
* 注册 transcript 与 screenshot 路由。
* @param ctx - Host 上下文，需已注入 `connection`。
* @param options - 截图链路的可调值。
*/
function applyShareHost(ctx, options = {}) {
	const connection = ctx.get("connection");
	if (connection === void 0) throw new Error("dsh-share: connection service is unavailable, the share transcript route was not registered");
	ctx.effect(() => connection.fetch.register({
		path: SHARE_TRANSCRIPT_PATH,
		methods: ["GET", "HEAD"],
		requestBody: "buffered",
		fetch: async (request) => {
			const response = await transcriptResponse(ctx, request);
			if (request.method === "GET") return response;
			await response.body?.cancel();
			return new Response(null, {
				status: response.status,
				headers: response.headers
			});
		}
	}), "dsh-share: share transcript route");
	ctx.effect(() => connection.fetch.register({
		path: SHARE_SCREENSHOT_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: async (request) => screenshotResponse(request, options)
	}), "dsh-share: share screenshot route");
}
/**
* 把一次截图请求转成 PNG 响应。
* 请求体不是合法 JSON 或缺 `html` 返回 400；渲染链路失败返回 500 并带上阶段。
* 两类失败都不回显底层路径与异常文本，避免把宿主环境带进浏览器。
*/
async function screenshotResponse(request, options) {
	let body;
	try {
		body = await request.json();
	} catch {
		return failure(400, "dsh-share screenshot: request body is not valid JSON (stage: parse-request)");
	}
	const html = recordOf(body)?.["html"];
	if (typeof html !== "string" || html.trim() === "") return failure(400, "dsh-share screenshot: missing html in the request body (stage: parse-request)");
	let bytes;
	try {
		bytes = await captureScreenshot({
			chromiumLibPath: options.chromiumLibPath,
			chromiumPath: options.chromiumPath,
			deviceScaleFactor: options.deviceScaleFactor ?? 2,
			html,
			signal: request.signal,
			timeoutMs: options.timeoutMs ?? 3e4
		});
	} catch (error) {
		const stage = error instanceof ScreenshotError ? error.stage : "capture";
		if (!(error instanceof ScreenshotError) || error.stage !== "cancelled") console.warn("[dsh-share] screenshot failed", error);
		return failure(500, `dsh-share screenshot: failed to render the archive page (stage: ${stage})`);
	}
	return new Response(new Uint8Array(bytes), { headers: {
		"cache-control": "no-store",
		"content-type": "image/png"
	} });
}
/**
* 把一次 transcript 请求转成 JSON 响应。
* 未找到会话返回 404，读取或聚合失败返回 500，请求本身有问题返回 400；所有失败都带会话与失败阶段，
* 但不回显底层异常文本，避免把宿主路径带进浏览器。
*/
async function transcriptResponse(ctx, request) {
	const url = new URL(request.url);
	const sessionId = url.searchParams.get("sessionId") ?? "";
	const turnsValue = url.searchParams.get("turns");
	if (sessionId === "") return failure(400, "dsh-share transcript: missing sessionId query parameter (stage: parse-request)");
	const requested = turnsValue === null ? void 0 : parseTurnList(turnsValue);
	if (turnsValue !== null && requested === void 0) return failure(400, `dsh-share transcript: invalid turns query parameter for session ${sessionId} (stage: parse-request)`);
	const sessionQuery = ctx.get("sessionQuery");
	if (sessionQuery === void 0) return failure(500, `dsh-share transcript: session-query service is unavailable (session: ${sessionId}, stage: resolve-service)`);
	let events;
	try {
		request.signal.throwIfAborted();
		const snapshot = await sessionQuery.readSession(sessionId);
		request.signal.throwIfAborted();
		events = snapshot.events;
	} catch (error) {
		request.signal.throwIfAborted();
		if (isSessionNotFound(error)) return failure(404, `dsh-share transcript: session ${sessionId} not found (stage: read-session)`);
		return failure(500, `dsh-share transcript: failed to read session ${sessionId} (stage: read-session)`);
	}
	const collected = collectSegments(events, requested);
	if ("missing" in collected) return failure(404, `dsh-share transcript: session ${sessionId} has no turn ${collected.missing.join(", ")} (stage: aggregate-turns)`);
	const payload = {
		segments: collected.segments,
		sessionId
	};
	return new Response(JSON.stringify(payload), { headers: {
		"cache-control": "no-store",
		"content-type": "application/json; charset=utf-8"
	} });
}
/**
* 按轮次聚合原文。
* 只取追加进原文的 `user/message`、`assistant/message` 与 `tool/call`：压缩产生的 replace
* 会重复既有消息，注入的上下文与 goal 续轮不是用户提问，二者都不进入导出。
* @param events - 一次 readSession 的完整事件快照。
* @param requested - 需要导出的轮次；缺省表示全部轮次。
* @returns 按轮次与顺序排列的原文段落，或日志中不存在的轮次。
*/
function collectSegments(events, requested) {
	const texts = /* @__PURE__ */ new Map();
	const opened = /* @__PURE__ */ new Set();
	let open;
	for (const event of events) {
		const record = recordOf(event);
		const data = recordOf(record?.["data"]);
		if (record === void 0 || data === void 0) continue;
		const type = record["type"];
		if (type === "turn/start") {
			open = turnOf(data);
			if (open !== void 0) opened.add(open);
			continue;
		}
		if (type === "turn/end") {
			open = void 0;
			continue;
		}
		if (type === "tool/call") {
			const turn = turnOf(data) ?? open;
			const step = stepOf(data);
			if (turn === void 0 || step === void 0) continue;
			const entry = entryOf(texts, turn);
			let draft = entry.answersByStep.get(step);
			if (draft === void 0) {
				draft = {
					reasoning: [],
					text: "",
					tools: []
				};
				entry.answers.push(draft);
				entry.answersByStep.set(step, draft);
			}
			draft.tools.push(toolSummary(data["name"], data["arguments"]));
			continue;
		}
		if (record["surfaceOp"] !== "append") continue;
		if (type === "user/message") {
			if (open === void 0) continue;
			if (recordOf(data["source"])?.["kind"] !== "user") continue;
			const text = textOfContent(data["content"]);
			if (text !== "") entryOf(texts, open).user.push(text);
			continue;
		}
		if (type === "assistant/message") {
			const turn = turnOf(data) ?? open;
			if (turn === void 0) continue;
			const content = messageContent(data["message"]);
			if (content.text === "" && content.reasoning.length === 0) continue;
			const entry = entryOf(texts, turn);
			const draft = {
				reasoning: content.reasoning,
				text: content.text,
				tools: []
			};
			entry.answers.push(draft);
			const step = stepOf(data);
			if (step !== void 0) entry.answersByStep.set(step, draft);
		}
	}
	const turns = requested ?? [...opened].sort((left, right) => left - right);
	const missing = turns.filter((turn) => !opened.has(turn));
	if (missing.length > 0) return { missing };
	const segments = [];
	for (const turn of turns) {
		const entry = texts.get(turn);
		if (entry === void 0) continue;
		if (entry.user.length > 0) segments.push({
			role: "user",
			text: entry.user.join("\n\n"),
			turn
		});
		for (const answer of entry.answers) segments.push({
			role: "assistant",
			text: answer.text,
			turn,
			...answer.reasoning.length === 0 ? {} : { reasoning: answer.reasoning },
			...answer.tools.length === 0 ? {} : { tools: answer.tools }
		});
	}
	return { segments };
}
function entryOf(texts, turn) {
	const existing = texts.get(turn);
	if (existing !== void 0) return existing;
	const created = {
		answers: [],
		answersByStep: /* @__PURE__ */ new Map(),
		user: []
	};
	texts.set(turn, created);
	return created;
}
/** 逐块取 TextBlock 原文并保持原样：这里不做任何 Markdown 转义或改写。 */
function textOfContent(content) {
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const block of content) {
		const record = recordOf(block);
		if (record === void 0 || record["type"] !== "text") continue;
		const text = record["text"];
		if (typeof text === "string" && text.trim() !== "") parts.push(text);
	}
	return parts.join("\n\n");
}
function recordOf(value) {
	return typeof value === "object" && value !== null ? value : void 0;
}
function turnOf(data) {
	const turn = data["turn"];
	return typeof turn === "number" && Number.isSafeInteger(turn) && turn > 0 ? turn : void 0;
}
function stepOf(data) {
	const step = data["step"];
	return typeof step === "number" && Number.isSafeInteger(step) && step > 0 ? step : void 0;
}
/** 取 assistant 消息的正文与思考原文；两者都保持原样，不做 Markdown 改写。 */
function messageContent(message) {
	const content = recordOf(message)?.["content"];
	if (!Array.isArray(content)) return {
		reasoning: [],
		text: ""
	};
	const texts = [];
	const reasonings = [];
	for (const block of content) {
		const record = recordOf(block);
		if (record === void 0) continue;
		const text = record["text"];
		if (typeof text !== "string" || text.trim() === "") continue;
		if (record["type"] === "text") texts.push(text);
		else if (record["type"] === "reasoning") reasonings.push(text);
	}
	return {
		reasoning: reasonings,
		text: texts.join("\n\n")
	};
}
/** 工具调用的单行摘要，沿用 `名字 · 参数` 的既有摘要约定。 */
function toolSummary(name, args) {
	const tool = typeof name === "string" && name !== "" ? name : "tool";
	const detail = argumentSummary(args);
	return detail === "" ? tool : `${tool} · ${detail}`;
}
/**
* 把工具参数压成一行摘要。
* 各工具通常把主要参数放在首位，取第一个字符串参数（Bash 的 command、Read 的 path 等）作摘要，
* 避免整段 JSON 撑开引用行；没有字符串参数时退回紧凑 JSON。
*/
function argumentSummary(args) {
	if (typeof args !== "string" || args.trim() === "") return "";
	let parsed;
	try {
		parsed = JSON.parse(args);
	} catch {
		return compact(args);
	}
	const record = recordOf(parsed);
	for (const value of record === void 0 ? [] : Object.values(record)) if (typeof value === "string" && value.trim() !== "") return compact(value);
	return compact(JSON.stringify(parsed) ?? "");
}
function compact(text) {
	const line = text.replace(/\s+/gu, " ").trim();
	return line.length > TOOL_SUMMARY_MAX_CHARS ? `${line.slice(0, 119)}…` : line;
}
function isSessionNotFound(error) {
	return error instanceof Error && "code" in error && error.code === SESSION_NOT_FOUND_CODE;
}
function failure(status, message) {
	return new Response(`${message}\n`, {
		headers: {
			"cache-control": "no-store",
			"content-type": "text/plain; charset=utf-8"
		},
		status
	});
}
//#endregion
//#region src/index.ts
const name = "dsh-share";
/** Client 半运行在 Web；Host 半只注册路由，不渲染任何内容。 */
const inject = ["connection"];
/**
* 插件配置的 Standard Schema 声明：DSH 的 Loader 启动前按它校验 `cordis.patch.yml` 里的 config，
* 写错类型或越界时直接报配置错误，而不是被静默忽略。
*
* 这里不 import `@deepseek-ai/schemastery`：它是 DSH 侧的 peer，本包依赖清单里没有，
* 引入会把 DSH 的依赖再打一份进 `lib/index.js`，而 Loader 只要求 `~standard` 这一个接口。
*/
const Config = { "~standard": {
	vendor: "dsh-share",
	version: 1,
	validate: validateConfig
} };
function apply(ctx, config = {}) {
	applyShareHost(ctx, config);
}
/**
* 校验并规整插件配置。
* @param value - `cordis.patch.yml` 里给出的 config。
* @returns 只含已知字段的配置，或逐字段的问题列表。
*/
function validateConfig(value) {
	if (value === void 0 || value === null) return { value: {} };
	if (typeof value !== "object") return { issues: [{
		message: "the dsh-share config must be an object",
		path: []
	}] };
	const source = value;
	const config = {};
	const issues = [];
	for (const key of ["chromiumPath", "chromiumLibPath"]) {
		const raw = source[key];
		if (raw === void 0) continue;
		if (typeof raw !== "string" || raw.trim() === "") {
			issues.push({
				message: `${key} must be a non-empty path string`,
				path: [key]
			});
			continue;
		}
		config[key] = raw;
	}
	const scale = source["deviceScaleFactor"];
	if (scale !== void 0) {
		if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0 || scale > 4) issues.push({
			message: "deviceScaleFactor must be a number greater than 0 and at most 4",
			path: ["deviceScaleFactor"]
		});
		else config.deviceScaleFactor = scale;
	}
	const timeout = source["timeoutMs"];
	if (timeout !== void 0) {
		if (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout <= 0) issues.push({
			message: "timeoutMs must be a positive integer",
			path: ["timeoutMs"]
		});
		else config.timeoutMs = timeout;
	}
	return issues.length > 0 ? { issues } : { value: config };
}
//#endregion
export { Config, apply, inject, name };
