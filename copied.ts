import type { JSHandle, Page } from "playwright";

/**
 * Hands `use` the element the keyboard types into, in whichever frame, or that frame's document. What is evaluated with
 * it fails once its document is gone, so it never lands in the next one.
 */
export async function atFocus<T>(page: Page, use: (focused: JSHandle<Node>) => Promise<T>): Promise<T> {
	let frame = page.mainFrame();
	for (;;) {
		const focused = await frame.evaluateHandle((): Node => {
			let element = document.activeElement;
			while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
			return element ?? document;
		});
		try {
			const inner = await focused.asElement()?.contentFrame();
			if (!inner) return await use(focused);
			frame = inner;
		} finally {
			await focused.dispose().catch(() => {});
		}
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

/**
 * Presses a key that copies or cuts, once `check` found this is still the page the person meant. Answers the text the
 * page put into its clipboard for it, if any.
 */
export function copiedBy(page: Page, check: () => void, press: () => Promise<void>): Promise<string | undefined> {
	return atFocus(page, async (focused) => {
		const listening = await focused.evaluateHandle(listen);
		// The key may have closed the page or left it: then nothing was copied.
		const stop = () => listening.evaluate((page) => page.stop()).catch(() => "");
		try {
			check();
			await press();
			return (await stop()) || undefined;
		} finally {
			await stop();
			await listening.dispose().catch(() => {});
		}
	});
}
