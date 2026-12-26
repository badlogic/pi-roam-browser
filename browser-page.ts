import { createWriteStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Page, Request } from "playwright";
import { copiedBy } from "./copied.ts";
import { copies, systemKey } from "./keys.ts";
import { pasteInto } from "./pasted.ts";
import type { Command, Panel, Point, Region, Reply, Scope } from "./protocol.ts";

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

export async function pageAction(
	page: Page,
	command: Command,
	{ folder, agent }: Scope,
	signal?: AbortSignal,
): Promise<Reply> {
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
			await page.reload(navigation);
			break;
		case "click":
			await page.locator(command.selector).click({ signal });
			break;
		case "fill":
			await page.locator(command.selector).fill(command.text, { signal });
			break;
		case "type":
			await page.keyboard.type(command.text);
			break;
		case "paste":
			await pasteInto(page, command.text, command.picture);
			break;
		case "key": {
			const press = () => pressKey(page, systemKey(command.key, process.platform), agent);
			if (!agent && copies(command.key)) return { copied: await copiedBy(page, press) };
			await press();
			break;
		}
		case "mouse": {
			const { x, y, event, button } = command;
			if (event === "click") await page.mouse.click(x, y, { button });
			else {
				await page.mouse.move(x, y);
				signal?.throwIfAborted();
				if (event === "down") await page.mouse.down({ button });
				if (event === "up") await page.mouse.up({ button });
			}
			break;
		}
		case "scroll":
			if (command.x !== undefined && command.y !== undefined) await page.mouse.move(command.x, command.y);
			signal?.throwIfAborted();
			await page.mouse.wheel(command.dx, command.dy);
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
					viewport: page.viewportSize()!,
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
			const [download] = await Promise.all([
				page.waitForEvent("download", { signal }),
				page.locator(command.selector).click({ signal }),
			]);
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
