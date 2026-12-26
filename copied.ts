import type { ElementHandle, Frame, Page } from "playwright";

/** The frame the keyboard types into. */
export async function focusedFrame(page: Page): Promise<Frame> {
	let frame = page.mainFrame();
	for (;;) {
		const focused = await frame.evaluateHandle(() => {
			let element = document.activeElement;
			while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
			return element;
		});
		const inner = await (focused.asElement() as ElementHandle | null)?.contentFrame();
		if (!inner) return frame;
		frame = inner;
	}
}

// Runs in the page: hears its next copy or cut, whatever the page does with the event.
function listen() {
	const listening = new AbortController();
	const { signal } = listening;
	let copied = "";
	const read = (event: Event) => {
		const { defaultPrevented, clipboardData } = event as ClipboardEvent;
		const [target] = event.composedPath() as HTMLInputElement[];
		if (defaultPrevented) copied = clipboardData?.getData("text/plain") ?? "";
		// Nothing is cut where nothing can be edited.
		else if (event.type === "cut" && !target.isContentEditable && (target.readOnly ?? true)) copied = "";
		else copied = String(getSelection());
	};
	// The last listener of each element on the way, so it reads what the page made of the event, wherever that stops.
	const follow = (event: Event) => {
		for (const target of event.composedPath()) target.addEventListener(event.type, read, { signal });
	};
	addEventListener("copy", follow, { capture: true, signal });
	addEventListener("cut", follow, { capture: true, signal });
	return {
		stop() {
			listening.abort();
			return copied;
		},
	};
}

/** Presses a key that copies or cuts, and answers the text the page put into its clipboard for it, if any. */
export async function copiedBy(page: Page, press: () => Promise<void>): Promise<string | undefined> {
	// The key works also where the page can't be asked: it is just closing or loading.
	const listening = await focusedFrame(page)
		.then((frame) => frame.evaluateHandle(listen))
		.catch(() => undefined);
	const stop = () => listening?.evaluate((page) => page.stop()).catch(() => undefined);
	await press().catch(async (error) => {
		await stop();
		throw error;
	});
	return (await stop()) || undefined;
}
