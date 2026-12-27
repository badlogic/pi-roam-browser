import { createWriteStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { Frame, Locator, Page, Request } from "playwright";
import { arriving, blocked, isBlocked, mouseAt, reopen } from "./blocked.ts";
import { copiedBy } from "./copied.ts";
import { copies, systemKey } from "./keys.ts";
import { pasteInto } from "./pasted.ts";
import type { Command, Panel, Point, Region, Reply, Scope } from "./protocol.ts";
import { type Turns, unanswered, within } from "./turns.ts";

// Track requests from their start, not just their response: a request made during
// a pause can complete after the agent has been allowed back in.
export function diagnostics(page: Page, paused: () => boolean) {
	const panels: Record<Panel, string[]> = { console: [], errors: [], network: [] };
	const privatePanels: Record<Panel, string[]> = { console: [], errors: [], network: [] };
	const requests = new WeakMap<Request, boolean>();
	function record(panel: Panel, value: string) {
		const entries = (paused() ? privatePanels : panels)[panel];
		entries.push(value.slice(0, 2048));
		if (entries.length > 100) entries.shift();
	}
	function network(request: Request, status: string) {
		if (requests.get(request) === paused())
			record("network", `${request.method()} ${status} ${request.resourceType()} ${request.url()}`);
	}
	page.on("request", (request) => {
		requests.set(request, paused());
	});
	page.on("response", (response) => network(response.request(), String(response.status())));
	page.on("requestfailed", (request) => network(request, request.failure()?.errorText ?? "failed"));
	page.on("console", (message) => {
		record("console", `${message.type()}: ${message.text()}`);
		if (message.type() === "error") record("errors", message.text());
	});
	page.on("pageerror", (error) => record("errors", error.stack ?? error.message));
	return {
		read(panel: Panel) {
			return paused() ? panels[panel].concat(privatePanels[panel]).slice(-100) : panels[panel].slice();
		},
		clearPrivate() {
			for (const entries of Object.values(privatePanels)) entries.length = 0;
		},
	};
}

async function projectFile(folder: string, path: string, download: boolean) {
	const root = await realpath(folder);
	const target = resolve(folder, path);
	// Downloads are created exclusively, so canonicalize their existing parent.
	const file = download ? join(await realpath(dirname(target)), basename(target)) : await realpath(target);
	const local = relative(root, file);
	if (!local || isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`))
		throw new Error("File must be inside the project folder");
	if (!download && !(await stat(file)).isFile()) throw new Error("Upload a regular file");
	return file;
}

function capture(page: Page, signal?: AbortSignal) {
	return page.screenshot({ type: "jpeg", quality: 85, signal }).then((image) => image.toString("base64"));
}

// Runs in the page. Return selected metadata rather than copying inputs or an entire DOM subtree.
function describeElement({ x, y }: Point) {
	const element = document.elementFromPoint(x, y);
	if (!element) return;
	const path: string[] = [];
	let node: Element | null = element;
	while (node) {
		if (node.id) {
			path.unshift(`#${CSS.escape(node.id)}`);
			break;
		}
		const parent: Element | null = node.parentElement;
		const index = parent ? Array.from(parent.children).indexOf(node) + 1 : 0;
		path.unshift(node.localName + (index ? `:nth-child(${index})` : ""));
		node = parent;
	}
	const style = getComputedStyle(element);
	const styles = Object.fromEntries(
		[
			"display",
			"position",
			"color",
			"background-color",
			"font-family",
			"font-size",
			"font-weight",
			"line-height",
			"padding",
			"margin",
			"gap",
			"border",
			"border-radius",
			"width",
			"height",
		].map((key) => [key, style.getPropertyValue(key)]),
	);
	const { x: left, y: top, width, height } = element.getBoundingClientRect();
	const region = { x: left, y: top, width, height };
	const details = {
		selector: path.join(" > "),
		tag: element.localName,
		classes: element.getAttribute("class"),
		role: element.getAttribute("role"),
		label: element.getAttribute("aria-label"),
		text: element.textContent?.trim().slice(0, 300),
	};
	return { element: JSON.stringify(details), region, styles, scroll: { x: window.scrollX, y: window.scrollY } };
}

function selectedRegion(point: Point & Partial<Region>, element?: Region): Region {
	if (point.width && point.height) return { x: point.x, y: point.y, width: point.width, height: point.height };
	if (!element) throw new Error("No element at this point");
	return element;
}

// Cmd+Backspace deletes back to the start of the line, or just the selection. No key does that off a Mac, but Chromium
// has the command everywhere, undone in one step.
async function deleteToLineStart(page: Page) {
	const session = await page.context().newCDPSession(page);
	const key = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, modifiers: 4 };
	try {
		const commands = ["deleteToBeginningOfLine"];
		await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands });
		await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
	} finally {
		await session.detach();
	}
}

// Playwright knows the keys of a US keyboard. It holds a chord's modifiers down before it looks its key up, and leaves
// them down when it doesn't know it: whatever is typed next would be lost.
async function pressKey(page: Page, key: string, agent: boolean) {
	if (process.platform !== "darwin" && key === "Meta+Backspace") return deleteToLineStart(page);
	try {
		await page.keyboard.press(key);
	} catch (error) {
		if (!(error instanceof Error && error.message.includes("Unknown key"))) throw error;
		for (const modifier of ["Alt", "Control", "Meta", "Shift"])
			if (key.includes(modifier)) await page.keyboard.up(modifier);
		if ([...key].length === 1) await page.keyboard.type(key);
		else if (agent) throw error; // a person's keyboard may have any key, but Pi should learn of its mistake
	}
}

// Input that waits for something in the page gives up after `inputMs`, and with it its turn. Before that, Pi's clicks and
// fills wait up to `elementMs` for their element, as Playwright does.
const inputMs = 1000;
const elementMs = 10_000;
const typedAtOnce = 50;
/** While a person types or moves, whether it arrives is asked only so often; for a press of the mouse or Pi, always. */
const heardMs = 1000;
const heardAt = new WeakMap<Page, number>();

/** Does `command` in `page`, its input in turn. `check` throws where a frame no longer has the page a person saw. */
export async function pageAction(
	tab: {
		page: Page;
		turns: Turns;
		remote?: boolean;
		wheel?: (x: number, y: number, dx: number, dy: number) => Promise<void>;
		size?: () => { width: number; height: number };
	},
	command: Command,
	{ folder, agent }: Scope,
	check: (frames: Frame[]) => void,
	signal?: AbortSignal,
): Promise<Reply> {
	const { page, turns } = tab;
	const remote = tab.remote && tab.wheel ? { wheel: tab.wheel.bind(tab) } : undefined;
	function input<T>(act: () => Promise<T>) {
		return turns.take(() => {
			signal?.throwIfAborted();
			return act();
		});
	}
	/** Real input, in turn: throws where Chrome lets none into the tab. */
	function arrives<T>(act: () => Promise<T>, always = agent) {
		return input(async () => {
			if (!always && performance.now() - (heardAt.get(page) ?? Number.NEGATIVE_INFINITY) < heardMs) return act();
			const done = await arriving(page, act);
			heardAt.set(page, performance.now());
			return done;
		});
	}
	/**
	 * Input that first asks the page something, and calls `ready` before it acts. Chromium leaves a page's questions open
	 * while it loads another one: an answer that comes too late must not act any more.
	 */
	function asking<T>(act: (ready: (frames: Frame[]) => void) => Promise<T>) {
		return input(async () => {
			let state: "asking" | "acting" | "late" = "asking";
			const acted = act((frames) => {
				if (state === "late") throw unanswered();
				check(frames);
				state = "acting";
			});
			if (!(await within(acted, inputMs)) && state === "asking") {
				state = "late";
				acted.catch(() => {});
				throw unanswered();
			}
			return acted;
		});
	}
	/**
	 * Acts on an element once it is `usable`. It waits for that without touching the page, and outside its turn; then it has
	 * one try, so that it never acts on what a person has made of the page since.
	 */
	async function onElement(
		selector: string,
		usable: "isEnabled" | "isEditable",
		act: (element: Locator, options: { timeout: number; signal?: AbortSignal }) => Promise<void>,
	) {
		const element = page.locator(selector);
		const end = performance.now() + elementMs;
		const left = () => ({ timeout: Math.max(1, end - performance.now()), signal });
		for (;;) {
			await element.waitFor({ state: "visible", ...left() });
			if (await element[usable](left())) break;
			if (performance.now() >= end) throw new Error(`The element ${selector} stayed disabled or read-only.`);
			await delay(100, undefined, { signal });
		}
		await input(() => act(element, { timeout: inputMs, signal }));
	}
	const click = (selector: string) =>
		onElement(selector, "isEnabled", (element, options) =>
			arriving(page, () => element.click({ ...options, noWaitAfter: true })),
		);
	const navigation = { waitUntil: "domcontentloaded", signal } as const;
	switch (command.action) {
		case "new":
		case "navigate": {
			if (!command.url) break;
			const url = new URL(command.url);
			if (!["http:", "https:"].includes(url.protocol) && url.href !== "about:blank")
				throw new Error("Only HTTP and HTTPS URLs are allowed");
			await page.goto(url.href, navigation);
			break;
		}
		case "back":
			await page.goBack(navigation);
			break;
		case "forward":
			await page.goForward(navigation);
			break;
		case "reload":
			// Chrome's dialogs stay while the tab stays on the site, also through a reload.
			if (await isBlocked(page)) await reopen(page, navigation);
			else await page.reload(navigation);
			break;
		case "click":
			await click(command.selector);
			// Where that leads to another page, its answer comes from there.
			await within(
				page.evaluate(() => {}).catch(() => page.evaluate(() => {}).catch(() => {})),
				elementMs,
			);
			break;
		case "fill":
			await onElement(command.selector, "isEditable", (element, options) => element.fill(command.text, options));
			break;
		case "type": {
			// A long text takes its time, so others get their turn in between.
			const text = [...command.text];
			for (let at = 0; at < text.length; at += typedAtOnce)
				await arrives(() => page.keyboard.type(text.slice(at, at + typedAtOnce).join("")));
			break;
		}
		case "paste":
			// A paste goes in through the page, also where no key does: it would add to what the person meant to replace.
			if (await turns.take(() => isBlocked(page))) throw blocked();
			if (command.text || command.picture)
				await asking((ready) => pasteInto(page, ready, command.text, command.picture));
			break;
		case "key": {
			const press = () => pressKey(page, systemKey(command.key, process.platform), agent);
			if (agent || !copies(command.key)) await arrives(press);
			else return { copied: await asking((ready) => copiedBy(page, ready, press)) };
			break;
		}
		case "mouse": {
			const { x, y, event, button } = command;
			const act = async () => {
				mouseAt(page, x, y);
				if (event === "click") return page.mouse.click(x, y, { button });
				await page.mouse.move(x, y);
				signal?.throwIfAborted();
				if (event === "down") await page.mouse.down({ button });
				if (event === "up") await page.mouse.up({ button });
			};
			// A person's move or release says nothing: the press did.
			if (agent || event === "down" || event === "click") await arrives(act, true);
			else await input(act);
			break;
		}
		case "scroll":
			await input(async () => {
				if (remote && command.x !== undefined && command.y !== undefined)
					return remote.wheel(command.x, command.y, command.dx, command.dy);
				if (command.x !== undefined && command.y !== undefined) await page.mouse.move(command.x, command.y);
				signal?.throwIfAborted();
				await page.mouse.wheel(command.dx, command.dy);
			});
			break;
		case "evaluate":
			return { result: await page.evaluate(command.script) };
		case "screenshot":
			return { screenshot: await capture(page, signal) };
		case "read":
			return { result: await page.ariaSnapshot({ signal }) };
		case "inspect":
		case "annotate": {
			const { x, y } = command;
			const info = await page.evaluate(
				describeElement,
				command.action === "annotate"
					? { x: x + (command.width ?? 0) / 2, y: y + (command.height ?? 0) / 2 }
					: { x, y },
			);
			if (command.action === "inspect")
				return {
					result: info
						? `${info.element}\n${JSON.stringify({ region: info.region, styles: info.styles }, null, 2)}`
						: "No element at this point",
				};
			const region = selectedRegion(command, info?.region);
			return {
				annotation: {
					...info,
					region,
					viewport: tab.size?.() ?? page.viewportSize()!,
					url: page.url(),
					comment: "",
					screenshot: await capture(page, signal),
				},
			};
		}
		case "upload": {
			const path = await projectFile(folder, command.path, false);
			await page.locator(command.selector).setInputFiles(path, { signal });
			break;
		}
		case "download": {
			const path = await projectFile(folder, command.path, true);
			const [download] = await Promise.all([page.waitForEvent("download", { signal }), click(command.selector)]);
			const source = await download.createReadStream();
			signal?.throwIfAborted();
			await pipeline(source, createWriteStream(path, { flags: "wx" }), { signal });
			break;
		}
		default:
			throw new Error(`Unknown page action: ${command.action}`);
	}
	return { result: page.url() };
}
