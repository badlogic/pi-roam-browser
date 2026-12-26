import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import type { BrowserContext, CDPSession, chromium, Frame, Page } from "playwright";
import { diagnostics, pageAction } from "./browser-page.ts";
import { ProfileIndex } from "./profiles.ts";
import type { BrowserState, Command, Point, Reply, Scope, Viewport } from "./protocol.ts";
import { launchRemote } from "./remote.ts";
import { TabStore } from "./tab-store.ts";
import { Turns } from "./turns.ts";
import { CAPTURE_ARGS, Capturer, packChunks, TabVideo } from "./video.ts";

// Before a pane connects, agent-only tabs still need a deterministic viewport.
const viewport = { width: 1280, height: 800 };
const idleTimeout = 30 * 60 * 1000;
/** A session's id, which names its profile folder. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Copies what sign-ins need from the machine's default Chrome profile (macOS or Linux) into profile folder $1 ($2 =
// use), or removes that folder ($2 = remove). It only reads the original: databases through sqlite3's backup where it
// can (a consistent copy while Chrome runs), else as files. Prints the sizes in KiB.
const PROFILE_COPY = `
set -e
dst="$1"
# A Chrome that just ended may still be letting go of its files.
clear() { rm -rf "$dst" 2>/dev/null || { sleep 1; rm -rf "$dst" 2>/dev/null; } || { sleep 2; rm -rf "$dst"; }; }
if [ "$2" = remove ]; then clear; echo "removed"; exit 0; fi
if [ "$(uname)" = Darwin ]; then src="$HOME/Library/Application Support/Google/Chrome"; else src="$HOME/.config/google-chrome"; fi
[ -d "$src/Default" ] || { echo "There is no Chrome profile at $src/Default on this machine." >&2; exit 3; }
clear
mkdir -p "$dst/Default"
for d in "Local Storage" "Network"; do
  [ -d "$src/Default/$d" ] && cp -R "$src/Default/$d" "$dst/Default/$d" || true
done
for f in Preferences "Secure Preferences"; do
  [ -f "$src/Default/$f" ] && cp "$src/Default/$f" "$dst/Default/$f" || true
done
for f in "Network/Cookies" "Cookies" "Login Data" "Web Data"; do
  [ -f "$src/Default/$f" ] || continue
  mkdir -p "$(dirname "$dst/Default/$f")"
  rm -f "$dst/Default/$f" "$dst/Default/$f-journal"
  if command -v sqlite3 >/dev/null 2>&1 && sqlite3 -readonly "$src/Default/$f" ".backup '$dst/Default/$f'" 2>/dev/null; then :; else cp "$src/Default/$f" "$dst/Default/$f"; fi
done
cp "$src/Local State" "$dst/Local State"
echo "copied $(du -sk "$dst" | cut -f1) KiB of a $(du -sk "$src/Default" | cut -f1) KiB profile"
`;
// How long a pane's request waits for a frame before it answers without one: how late a pane without frames learns of
// a pause, a new tab or Pi at work.
const frameWaitMs = 250;
const titleIntervalMs = 500;
let revision = 0;

/** What one mounted pane was sent of a tab's video, and its requests waiting for more, oldest first. */
type Viewer = {
	waiting: ((frame: Uint8Array<ArrayBuffer> | undefined) => void)[];
	/** The revision of the newest chunk it was sent: what is on its screen. */
	revision?: number;
	/** The last chunk it was sent (-1: it waits for a key frame). */
	seq: number;
};

class Tab {
	readonly id = randomUUID();
	readonly page: Page;
	readonly logs: ReturnType<typeof diagnostics>;
	readonly turns = new Turns();
	/** The newest revision when each frame last loaded a page: a picture up to that one shows what was there before. */
	readonly loaded = new WeakMap<Frame, number>();
	timer?: NodeJS.Timeout;
	fitPane = true;
	scroll?: Point;
	title = "";
	private titleAt = 0;
	private readonly viewers = new Map<string, Viewer>();
	private input?: Promise<CDPSession>;
	/** The tab as video, the only way a pane sees it. */
	readonly video: TabVideo;
	private videoRevision = 0;
	private watching = false;
	private windowSize: Viewport = viewport;
	/** The size last asked for (a pane's, an agent's): the page's real one may differ by a few pixels. */
	private requested: Viewport = viewport;
	/** The size each pane last reported: only one that changed (a pane resized, or opened) resizes the page. */
	private readonly panes = new Map<string, string>();

	/** The default size for a new tab, unless a pane or an agent sized it already. */
	async startSize() {
		if (!this.sized) await this.resize(viewport, true);
	}

	/** Back to the panes' size: the next one to report it resizes the page. */
	refit() {
		this.panes.clear();
	}

	/** A pane's size, from its poll: the last pane to resize or open wins; the others show the page letterboxed. */
	async offer(viewer: string | undefined, size: Viewport) {
		// Only a mounted pane (it names itself) sizes the page: never an agent's call or a request without one.
		if (viewer === undefined) return;
		const key = `${size.width}x${size.height}`;
		if (this.panes.get(viewer) === key) return;
		this.panes.set(viewer, key);
		await this.resize(size);
	}
	/** A pane gave this tab its size (or it has a fixed one): the video starts only then, at that size. */
	private sized = false;
	private resizing?: Promise<void>;
	private resizeChain: Promise<void> = Promise.resolve();
	private wasLive = false;

	constructor(page: Page, paused: () => boolean, capturer: Capturer) {
		this.page = page;
		this.video = new TabVideo(
			this.id,
			page,
			capturer,
			() => this.videoChanged(),
			() => {
				this.videoRevision = ++revision;
				return this.videoRevision;
			},
		);
		this.logs = diagnostics(page, paused);
		// A page that only changes its address navigates too, but asks for nothing.
		const asked = new WeakSet<Frame>();
		page.on("request", (request) => {
			if (!request.isNavigationRequest()) return;
			try {
				asked.add(request.frame());
			} catch {
				asked.add(page.mainFrame()); // a page that just opened has no frame to name yet
			}
		});
		page.on("framenavigated", (frame) => {
			if (asked.delete(frame) || /^(about|data|blob):/.test(frame.url())) this.loaded.set(frame, revision);
		});
	}

	/** The page's size in CSS pixels: no emulated viewport, the window is the size. */
	size(): Viewport {
		return this.windowSize;
	}

	async resize({ width, height }: Viewport, force = false) {
		if (![width, height].every((size) => Number.isInteger(size) && size >= 100 && size <= 4096))
			throw new Error("Viewport dimensions must be integers between 100 and 4096");
		if (!force && this.requested.width === width && this.requested.height === height && this.sized) return;
		this.requested = { width, height };
		this.windowSize = { width, height };
		this.sized = true;
		// One resize at a time, in order: two at once would measure each other's window and get the frame wrong.
		const resizing = this.resizeChain.then(async () => {
			if (this.requested.width !== width || this.requested.height !== height) return; // a newer one follows
			this.input ??= this.page.context().newCDPSession(this.page);
			const session = await this.input;
			const { windowId } = await session.send("Browser.getWindowForTarget");
			const read = async () =>
				(
					await session.send("Runtime.evaluate", {
						expression: "[innerWidth, innerHeight, outerWidth, outerHeight, devicePixelRatio]",
						returnByValue: true,
					})
				).result.value as [number, number, number, number, number];
			// What the window adds around its page (its bars; a headless Chrome on a Mac has some too), from one reading of
			// both, so a page that hasn't followed the window yet can't make it wrong.
			const clamp = (n: number) => Math.min(400, Math.max(0, n));
			let w = 0;
			let h = 0;
			let dpr = 1;
			// A page that just opened may not show its window's bars yet: measured again until the page has the size.
			for (let attempt = 0; attempt < 3 && (w !== width || h !== height); attempt++) {
				const [innerW, innerH, outerW, outerH] = await read();
				const frame = { width: clamp(outerW - innerW), height: clamp(outerH - innerH) };
				await session.send("Browser.setWindowBounds", {
					windowId,
					bounds: { width: width + frame.width, height: height + frame.height, windowState: "normal" },
				});
				// Until the page has the size (or a moment passed): its real size is what everyone lays out by.
				[w, h, , , dpr] = await read();
				for (let i = 0; i < 10 && (w !== width || h !== height); i++) {
					await new Promise((resolve) => setTimeout(resolve, 50));
					[w, h, , , dpr] = await read();
				}
			}
			// The page's real size is what panes lay out by: a window may not get exactly the size asked for.
			this.windowSize = { width: w, height: h };
			// The video starts over at the new size: nothing from before it is shown.
			this.video.resized(Math.round(w * dpr), Math.round(h * dpr), dpr);
		});
		this.resizeChain = resizing.catch(() => {});
		this.resizing = resizing;
		await resizing.catch(() => {});
		if (this.watching && this.resizing === resizing) void this.video.start();
	}

	// A busy page answers late, so a pane's stream shows the last title known and never waits for it.
	refreshTitle() {
		if (performance.now() - this.titleAt < titleIntervalMs) return;
		this.titleAt = performance.now();
		void this.page.title().then(
			(title) => {
				this.title = title;
			},
			() => {},
		);
		void this.page
			.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))
			.then(
				(scroll) => {
					this.scroll = scroll;
				},
				() => {},
			);
	}

	/** The newest revision a pane may have seen. */
	get shown(): number {
		return this.videoRevision;
	}

	/** The revision of what pane `id` was sent last, else the newest. */
	revisionFor(id: string | undefined): number {
		return (id && this.viewers.get(id)?.revision) || this.videoRevision;
	}

	private videoChanged() {
		// A capture that just started measures the page again: its first frames must have the pane's size.
		const live = this.video.live;
		if (live && !this.wasLive && this.sized) void this.resize(this.requested, true).catch(() => {});
		this.wasLive = live;
		for (const viewer of this.viewers.values()) this.deliver(viewer);
	}

	/** The video chunks `id`'s request gets that it was not sent yet; waits up to `frameWaitMs`. */
	next(id: string, since?: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
		const viewer = this.viewers.get(id) ?? { waiting: [], seq: -1 };
		this.viewers.set(id, viewer);
		if (since === undefined) viewer.seq = -1; // a new or recovered pane has nothing on screen
		return new Promise((resolve) => {
			const answer = (frame: Uint8Array<ArrayBuffer> | undefined) => {
				clearTimeout(timer);
				resolve(frame);
			};
			const timer = setTimeout(() => {
				viewer.waiting.splice(viewer.waiting.indexOf(answer), 1);
				resolve(undefined);
			}, frameWaitMs);
			viewer.waiting.push(answer);
			this.deliver(viewer);
		});
	}

	private deliver(viewer: Viewer) {
		if (!viewer.waiting.length || !this.video.live || !this.video.ready) return;
		// Every chunk from a key frame on, in order: a pane that joins or falls behind waits for a new key frame.
		const chunks = this.video.chunks;
		if (!chunks.length) return;
		let from: number;
		if (viewer.seq < 0 || viewer.seq < chunks[0]!.seq - 1) {
			if (chunks.length > 30) return this.video.key();
			from = 0;
		} else {
			from = chunks.findIndex((chunk) => chunk.seq > viewer.seq);
			if (from < 0) return;
			if (chunks.length - from > 45) {
				viewer.seq = -1;
				return this.video.key();
			}
		}
		const sent = chunks.slice(from);
		viewer.seq = sent.at(-1)!.seq;
		viewer.revision = sent.at(-1)!.revision;
		viewer.waiting.shift()!(packChunks(sent));
	}

	/** Captures only for panes that are watching. */
	async watch() {
		clearTimeout(this.timer);
		// A pane polls several times a second: one that stopped (closed) ends the capture a moment later.
		this.timer = setTimeout(() => this.stop(), 1200).unref();
		this.watching = true;
		// With the pane's size first: a capture started at another one would show the page at the wrong size.
		if (this.sized || !this.fitPane) void this.video.start();
	}

	/** A wheel turn in one round trip, at the point given (Playwright moves the mouse there first: two). */
	async wheel(x: number, y: number, deltaX: number, deltaY: number) {
		this.input ??= this.page.context().newCDPSession(this.page);
		const session = await this.input;
		// Not waited for: Chrome answers once the page scrolled, a round trip that would hold up the next turn.
		void session.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY }).catch(() => {});
	}

	stop() {
		clearTimeout(this.timer);
		this.watching = false;
		this.video.stop();
		for (const { waiting } of this.viewers.values()) for (const answer of waiting) answer(undefined);
		this.viewers.clear();
		this.panes.clear();
	}
}

type Group = { tabs: Tab[]; active?: Tab; opening?: Promise<void>; agents: number };

// A persistent Chromium profile can only be opened once. Conversations have
// independent tab groups, but share authentication and the pause: people and agents use
// the pages side by side until someone pauses the agents.
class Project {
	private groups = new Map<string, Group>();
	private context?: Promise<BrowserContext>;
	private capturer?: Capturer;
	private blank?: Page;
	private timer?: NodeJS.Timeout;
	private closing?: Promise<void>;
	private expired = false;
	private access = new AbortController();
	launch: () => Promise<BrowserContext>;
	private idleMs: number;

	private store?: { tabs: TabStore; key: string };
	constructor(launch: () => Promise<BrowserContext>, idleMs: number, store?: { tabs: TabStore; key: string }) {
		this.store = store;
		this.launch = launch;
		this.idleMs = idleMs;
	}

	private touch() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			void this.close();
		}, this.idleMs).unref();
	}

	async close() {
		if (this.closing) return this.closing;
		clearTimeout(this.timer);
		this.expired = true;
		this.blank = undefined;
		this.groups.clear();
		const context = this.context;
		this.context = undefined;
		if (context) {
			this.closing = context.then((value) => value.close());
			try {
				await this.closing;
			} finally {
				this.closing = undefined;
			}
		}
	}

	/** Takes `page` as a tab of `group`; its default size is set by the time the answer comes. */
	private track(group: Group, page: Page): Promise<void> {
		const tab = new Tab(page, () => this.access.signal.aborted, this.capturer!);
		// A new window has whatever size Chrome gives it (a Mac's may be 500 wide): every tab starts at the default,
		// unless a pane sized it first.
		const sized = tab.startSize().catch(() => {});
		group.tabs.push(tab);
		group.active = tab;
		page.on("popup", (popup) => void this.track(group, popup));
		page.on("close", () => {
			tab.stop();
			group.tabs.splice(group.tabs.indexOf(tab), 1);
			if (group.active === tab) group.active = group.tabs.at(-1);
		});
		return sized;
	}

	private async create(group: Group) {
		if (!this.context) {
			const opening: Promise<BrowserContext> = this.launch()
				.then((context) => {
					context.setDefaultTimeout(10_000);
					context.setDefaultNavigationTimeout(30_000);
					this.blank = context.pages()[0];
					this.capturer = new Capturer(context);
					// A browser that ended (Chrome on a machine whose connection dropped) is started again at the next use.
					context.once("close", () => {
						if (this.context !== opening) return;
						this.context = undefined;
						this.blank = undefined;
						this.groups.clear();
					});
					return context;
				})
				.catch((error) => {
					this.context = undefined;
					throw error;
				});
			this.context = opening;
		}
		const context = await this.context;
		const blank = this.blank;
		this.blank = undefined;
		await this.track(group, blank ?? (await context.newPage()));
	}

	/** Opens the conversation's tabs as they were kept, or one blank one; tells whether there were any. */
	private async reopen(group: Group, conversation: string): Promise<boolean> {
		await this.create(group);
		const saved = this.store?.tabs.get(this.store.key, conversation)?.tabs.slice(0, 20) ?? [];
		if (!saved.some(({ url }) => /^https?:/.test(url))) return false;
		for (let i = 1; i < saved.length; i++) await this.create(group);
		const tabs = group.tabs.slice(-saved.length);
		await Promise.all(
			tabs.map(async (tab, i) => {
				const { url, scroll } = saved[i]!;
				if (!/^https?:/.test(url)) return;
				await tab.page.goto(url, { waitUntil: "commit" }).catch(() => {});
				if (scroll && (scroll.x || scroll.y))
					void tab.page
						.waitForLoadState("load")
						.then(() => tab.page.evaluate(({ x, y }) => window.scrollTo(x, y), scroll))
						.catch(() => {});
			}),
		);
		const active = this.store?.tabs.get(this.store.key, conversation)?.active ?? 0;
		group.active = tabs[active] ?? group.tabs.at(-1);
		return true;
	}

	/** Keeps the conversation's tabs as they are now. */
	private remember(group: Group, conversation: string) {
		if (!this.store || this.expired || !this.context || this.groups.get(conversation) !== group) return;
		const tabs = group.tabs.map((tab) => ({
			url: tab.page.url(),
			...(tab.scroll && { scroll: tab.scroll }),
		}));
		const active = group.active ? group.tabs.indexOf(group.active) : 0;
		this.store.tabs.set(this.store.key, conversation, { tabs, active: Math.max(0, active) });
	}

	private async state(group: Group): Promise<BrowserState> {
		await Promise.all(
			group.tabs.map(async (tab) => {
				tab.title = await tab.page.title().catch(() => "");
			}),
		);
		return this.snapshot(group);
	}

	/** What a pane shows, with the newest frame it has not seen. */
	private async watch(group: Group, since?: number, viewer?: string, video?: boolean): Promise<BrowserState> {
		const active = group.active;
		await active?.watch();
		for (const tab of group.tabs) tab.refreshTitle();
		void video;
		const frame = active && viewer ? await active.next(viewer, since) : undefined;
		// Another tab may have become active while this one waited.
		const current = group.active === active;
		return this.snapshot(group, current ? frame : undefined, current ? active?.revisionFor(viewer) : undefined);
	}

	private snapshot(group: Group, frame?: Uint8Array<ArrayBuffer>, revision?: number): BrowserState {
		const active = group.active;
		return {
			tabs: group.tabs.map((tab) => ({ id: tab.id, title: tab.title, url: tab.page.url() })),
			active: active?.id ?? "",
			fitPane: active?.fitPane ?? true,
			viewport: active?.size() ?? viewport,
			control: this.access.signal.aborted ? "paused" : group.agents ? "agent" : "idle",
			revision: revision ?? active?.shown ?? 0,
			scroll: active?.scroll,
			frame,
			...(active?.video.failed && { error: `The page can't be shown: ${active.video.failed}` }),
		};
	}

	async run(scope: Scope, command: Command): Promise<Reply> {
		const { agent, conversation } = scope;
		const { action } = command;
		if (agent && ["state", "pause", "resume", "install", "fit"].includes(action))
			throw new Error("This action is reserved for people");
		if (this.closing) await this.closing;
		const signal = agent ? this.access.signal : undefined;
		signal?.throwIfAborted();
		const poll = !agent && (action === "state" || action === "diagnostics");
		if (!poll) this.touch();
		if (action === "resume") {
			if (this.access.signal.aborted) {
				const tabs = [...this.groups.values()].flatMap((group) => group.tabs);
				await Promise.all(
					tabs.map((tab) => tab.page.evaluate(() => performance.clearResourceTimings()).catch(() => {})),
				);
				for (const group of this.groups.values()) {
					for (const tab of group.tabs) {
						tab.stop();
						tab.logs.clearPrivate();
					}
				}
				this.access = new AbortController();
			}
			return {};
		}
		if (action === "pause") {
			this.access.abort(new Error("Pi is paused in this browser. Wait for a person to resume it."));
			return {};
		}
		const group: Group = this.groups.get(conversation) ?? { tabs: [], agents: 0 };
		if (this.expired && poll) return command.action === "state" ? { state: await this.state(group) } : { result: [] };
		this.expired = false;
		if (agent) group.agents++;
		try {
			const first = !this.groups.has(conversation);
			let restored = false;
			if (first) {
				this.touch();
				this.groups.set(conversation, group);
				group.opening = this.reopen(group, conversation)
					.then((again) => {
						restored = again;
					})
					.catch((error) => {
						this.groups.delete(conversation);
						throw error;
					});
			}
			await group.opening;
			signal?.throwIfAborted();
			if ((!first || restored) && (action === "new" || (action === "navigate" && !group.active)))
				await this.create(group);
			signal?.throwIfAborted();
			const reply = await this.act(group, command, scope, signal);
			this.remember(group, conversation);
			return reply;
		} finally {
			if (agent) group.agents--;
			// Never deliver an answer (including an error containing page content)
			// from an operation that was still in flight when someone paused.
			signal?.throwIfAborted();
		}
	}

	private async act(group: Group, command: Command, scope: Scope, signal?: AbortSignal): Promise<Reply> {
		if (command.action === "state") {
			if (group.active?.fitPane && command.pane) await group.active.offer(command.viewer, command.pane);
			const state = await this.watch(group, command.since, command.viewer, command.video);
			this.remember(group, scope.conversation);
			return { state };
		}
		if (command.action === "tabs") return { result: await this.state(group) };
		if (command.action === "switch" || command.action === "close") {
			const tab = group.tabs.find((tab) => tab.id === command.tab);
			if (!tab) throw new Error("Tab not found in this conversation");
			if (command.action === "close") await tab.page.close();
			else group.active = tab;
			return { result: await this.state(group) };
		}
		const named = "tab" in command ? command.tab : undefined;
		const tab = named ? group.tabs.find((tab) => tab.id === named) : group.active;
		if (!tab) {
			if (command.action === "mouse" && command.event === "up") return {}; // what it was pressed on is gone
			throw new Error(named ? "This tab is closed" : "Open a new browser tab first");
		}
		if (command.action === "diagnostics") return { result: tab.logs.read(command.panel) };
		if (command.action === "fit") {
			tab.fitPane = true;
			tab.refit();
			return {};
		}
		if (command.action === "resize") {
			await tab.resize(command);
			tab.fitPane = false;
			return { result: tab.size() };
		}
		const seen = "revision" in command ? command.revision : undefined;
		const changed = "The page changed just before, so nothing was copied or pasted.";
		function check(frames: Frame[]) {
			if (seen !== undefined && frames.some((frame) => (tab!.loaded.get(frame) ?? -1) >= seen))
				throw new Error(changed);
		}
		try {
			return await pageAction(tab, command, scope, check, signal);
		} catch (error) {
			// The page's own answer can come before the news of its successor.
			if (seen !== undefined && String(error).includes("context was destroyed")) throw new Error(changed);
			throw error;
		}
	}
}

export class BrowserEngine {
	private projects = new Map<string, Project>();
	private root: string;
	private chromium: typeof chromium;
	private idleMs: number;
	private tabs: TabStore;
	private index: ProfileIndex;
	private scales = new Map<string, number>();
	constructor(root: string, browser: typeof chromium, idleMs = idleTimeout) {
		this.root = root;
		this.tabs = new TabStore(join(root, "tabs.json"));
		this.index = new ProfileIndex(join(root, "machines.json"));
		this.chromium = browser;
		this.idleMs = idleMs;
	}
	/** Runs `command`; with `remote`, in Chrome on that machine (`reach` reaches it now). */
	async run(
		scope: Scope,
		command: Command,
		remote?: { machine: string; reach: () => Promise<MachineHost> },
	): Promise<Reply> {
		const key = remote ? `${scope.project}@${remote.machine}` : scope.project;
		const scale = (key: string) => this.scales.get(key) ?? 1;
		// The device pixel ratio of the panes, for Chrome when it starts.
		if (command.action === "state" && command.dpr)
			this.scales.set(key, Math.min(2, Math.max(1, Math.round(command.dpr * 2) / 2)));
		// A session's profile is named by its id (a UUID); one named by its hash (earlier) is renamed.
		const name = scope.project;
		const legacy = createHash("sha256").update(scope.project).digest("hex");
		if (remote) this.index.add(scope.project, remote.machine);
		const launch = remote
			? () => launchRemote(this.chromium, remote.reach, name, scale(key), legacy)
			: async () => {
					if (existsSync(join(this.root, legacy)) && !existsSync(join(this.root, name)))
						await rename(join(this.root, legacy), join(this.root, name)).catch(() => {});
					return this.chromium.launchPersistentContext(join(this.root, name), {
						channel: "chromium",
						chromiumSandbox: true,
						// No emulated viewport: a tab's window is its size (`Tab.resize`), so its capture is what the page shows.
						viewport: null,
						headless: true,
						args: [
							...CAPTURE_ARGS,
							`--window-size=${viewport.width},${viewport.height}`,
							...(scale(key) !== 1 ? [`--force-device-scale-factor=${scale(key)}`] : []),
						],
					});
				};
		let project = this.projects.get(key);
		if (!project) {
			project = new Project(launch, this.idleMs, { tabs: this.tabs, key });
			this.projects.set(key, project);
		}
		// The newest caller's way to the machine: an older one's may be gone.
		project.launch = launch;
		return project.run(scope, command);
	}
	/**
	 * Copies the machine's own default Chrome profile (what sign-ins need) into this session's browser profile, or with
	 * `use: false` removes it for a fresh one. The browser stops first and opens again at the next use, its tabs with it.
	 */
	async profile(
		scope: Scope,
		use: boolean,
		remote?: { machine: string; reach: () => Promise<MachineHost> },
	): Promise<string> {
		const key = remote ? `${scope.project}@${remote.machine}` : scope.project;
		// A new browser takes over at the next request, a pane's included, with the conversations' tabs.
		const running = this.projects.get(key);
		this.projects.delete(key);
		await running?.close();
		const name = scope.project;
		if (!remote) {
			const target = join(this.root, name);
			return await new Promise((resolve, reject) =>
				execFile("/bin/sh", ["-c", PROFILE_COPY, "sh", target, use ? "use" : "remove"], (error, stdout, stderr) =>
					error ? reject(new Error(stderr.trim() || String(error))) : resolve(stdout.trim()),
				),
			);
		}
		const host = await remote.reach();
		let output = "";
		const result = await host.env.exec(
			["/bin/sh", "-c", PROFILE_COPY, "sh", `${host.home}/.pi-roam-browser/${name}`, use ? "use" : "remove"],
			{
				onOutput: (text) => {
					output += text;
				},
			},
			BACKGROUND_CONTEXT,
		);
		if (!result.ok) throw new Error(String(result.error));
		if (result.value.exitCode !== 0) throw new Error(output.trim() || `exit ${result.value.exitCode}`);
		return output.trim();
	}

	/**
	 * Session `session` was archived or removed: its browsers stop, and its profiles go, here and (through
	 * `removeRemote`, which removes the named folders in `~/.pi-roam-browser` on a machine) on every machine that held
	 * one. A machine that can't be reached now keeps its turn for the next catch-up. Safe to repeat.
	 */
	async forget(session: string, removeRemote: (machine: string, names: string[]) => Promise<void>) {
		for (const [key, project] of [...this.projects]) {
			if (key !== session && !key.startsWith(`${session}@`)) continue;
			this.projects.delete(key);
			await project.close().catch(() => {});
		}
		const legacy = createHash("sha256").update(session).digest("hex");
		for (const name of [session, legacy]) await rm(join(this.root, name), { recursive: true, force: true });
		this.tabs.dropSession(session);
		for (const machine of this.index.machines(session)) {
			try {
				await removeRemote(machine, [session, legacy]);
				this.index.drop(session, machine);
			} catch {
				// Kept: the next catch-up tries that machine again.
			}
		}
	}

	/** The sessions this engine may hold anything of: profiles here, on other machines, and kept tabs. */
	async sessions(): Promise<string[]> {
		const named = (await readdir(this.root).catch(() => [] as string[])).filter((name) => UUID.test(name));
		const kept = this.tabs.keys().map((key) => key.split("@")[0]!);
		return [...new Set([...named, ...this.index.sessions(), ...kept])];
	}

	async close() {
		this.tabs.flush();
		await Promise.all([...this.projects.values()].map((project) => project.close()));
		this.projects.clear();
	}
}
