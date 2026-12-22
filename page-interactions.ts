import type { Page } from "playwright";
import type { Command, PageContext, Point, Reply } from "./protocol.ts";

type Interaction = Extract<Command, { action: "context" | "link" | "selection" | "edit" | "find" }>;

// Runs in Chromium. A link lookup must not move the pointer or change focus.
function hitTest({ x, y, action }: Point & { action: "context" | "link" }): Omit<PageContext, "handled"> {
	let target = document.elementFromPoint(x, y);
	while (target?.shadowRoot) {
		const child = target.shadowRoot.elementFromPoint(x, y);
		if (!child || child === target) break;
		target = child;
	}
	function webURL(value?: string | null) {
		const url = value == null ? null : URL.parse(value, document.baseURI);
		if (url?.protocol === "http:" || url?.protocol === "https:") return url.href;
	}
	const info: Omit<PageContext, "handled"> = { editable: false, selected: false };
	const link = webURL(target?.closest("a[href], area[href]")?.getAttribute("href"));
	if (link) info.link = link;
	if (action === "link") return info;
	if (target instanceof HTMLImageElement && target.complete && target.naturalWidth) info.image = true;
	if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
		info.editable =
			!target.matches(":disabled, [readonly]") &&
			["textarea", "text", "search", "tel", "url", "email", "password", "number"].includes(target.type);
		if (target.type === "password") return info;
	} else info.editable = target instanceof HTMLElement && target.isContentEditable;
	info.selected = !!window.getSelection()?.toString();
	return info;
}

async function rightClick(page: Page, { x, y }: Point) {
	// Capture before site handlers stop propagation, but inspect the event only after dispatch.
	await using observer = await page.evaluateHandle(() => {
		let event: MouseEvent | undefined;
		function capture(e: MouseEvent) {
			if (e.isTrusted) event = e;
		}
		window.addEventListener("contextmenu", capture, true);
		return () => {
			window.removeEventListener("contextmenu", capture, true);
			return event?.defaultPrevented ?? false;
		};
	});
	let handled: boolean;
	try {
		await page.mouse.click(x, y, { button: "right" });
	} finally {
		handled = await observer.evaluate((finish) => finish());
	}
	return handled;
}

function selection(deleteIf: string | null) {
	let active = document.activeElement;
	while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
	if (active instanceof HTMLInputElement && active.type === "password") return "";
	const text =
		(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
		active.selectionStart !== null &&
		active.selectionEnd !== null
			? active.value.slice(active.selectionStart, active.selectionEnd)
			: (window.getSelection()?.toString() ?? "");
	if (deleteIf === null) return text;
	// Compare and delete in the same page task. A collapsed selection would backspace a character.
	if (text && text === deleteIf) document.execCommand("delete");
	return "";
}

export async function pageInteraction(page: Page, command: Interaction): Promise<Reply> {
	switch (command.action) {
		case "find":
			return {
				result: await page.evaluate(({ query, backwards }) => {
					// Chromium's native text search selects and scrolls the match, wrapping at either end.
					const browser = window as unknown as {
						find(text: string, matchCase: boolean, backwards: boolean, wrap: boolean): boolean;
					};
					return browser.find(query, false, !!backwards, true);
				}, command),
			};
		case "link": {
			const { link } = await page.evaluate(hitTest, command);
			return link ? { link } : {};
		}
		case "context": {
			const handled = await rightClick(page, command);
			return { context: { handled, ...(await page.evaluate(hitTest, command)) } };
		}
		case "selection":
			return { text: await page.evaluate(selection, null) };
		case "edit":
			if (command.operation === "selectAll") await page.keyboard.press("ControlOrMeta+a");
			else if (command.operation === "paste" && command.text) await page.keyboard.insertText(command.text);
			else if (command.operation === "deleteSelection" && command.text) await page.evaluate(selection, command.text);
			return {};
	}
}
