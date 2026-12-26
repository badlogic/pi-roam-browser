import type { Frame, JSHandle, Page } from "playwright";

/**
 * Hands `use` the element the keyboard types into, or its document, and the frames that is in, from the outermost. What
 * is evaluated with it fails once its document is gone, so it never lands in the next one.
 */
export async function atFocus<T>(
	page: Page,
	use: (focused: JSHandle<Node>, frames: Frame[]) => Promise<T>,
): Promise<T> {
	const frames = [page.mainFrame()];
	for (;;) {
		const focused = await frames.at(-1)!.evaluateHandle((): Node => {
			let element = document.activeElement;
			while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
			return element ?? document;
		});
		try {
			const inner = await focused.asElement()?.contentFrame();
			if (!inner) return await use(focused, frames);
			frames.push(inner);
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
	// The text goes to the person alone: Chromium's own clipboard is shared by all conversations of the project.
	const taken = new WeakSet<Event>();
	const take = (event: Event) => {
		if (taken.has(event)) return;
		taken.add(event);
		const { type, defaultPrevented, clipboardData } = event as ClipboardEvent;
		const [target] = event.composedPath() as HTMLInputElement[];
		const cut = type === "cut" && !defaultPrevented;
		if (defaultPrevented) copied = clipboardData?.getData("text/plain") ?? "";
		// Nothing is cut where nothing can be edited.
		else if (cut && !target.isContentEditable && (target.readOnly ?? true)) copied = "";
		else copied = String(getSelection());
		clipboardData?.items.clear();
		event.preventDefault();
		if (!cut || !copied) return;
		// As Chromium cuts, which it no longer does itself. The command calls it a press of Backspace.
		const inputType = "deleteByCut";
		const init = { inputType, bubbles: true, cancelable: true, composed: true };
		if (!target.dispatchEvent(new InputEvent("beforeinput", init))) return;
		const describe = (event: Event) => Object.defineProperty(event, "inputType", { value: inputType });
		addEventListener("input", describe, true);
		document.execCommand("delete");
		removeEventListener("input", describe, true);
	};
	// The last listener of each element on the way, down and up: it takes what the page made of the event where that stops.
	const last = (event: Event) => {
		if (event.cancelBubble || (event.currentTarget === window && event.eventPhase === Event.BUBBLING_PHASE))
			take(event);
	};
	const followed = new WeakSet<EventTarget>();
	const follow = (event: Event) => {
		if (event.cancelBubble) take(event);
		for (const target of event.composedPath()) {
			followed.add(target);
			for (const capture of [true, false]) target.addEventListener(event.type, last, { capture, signal });
		}
	};
	// That one doesn't come where the event stops at once, or inside a closed shadow root.
	const { stopPropagation, stopImmediatePropagation } = Event.prototype;
	const stops = { stopPropagation, stopImmediatePropagation };
	for (const name of ["stopPropagation", "stopImmediatePropagation"] as const)
		Event.prototype[name] = function () {
			stops[name].call(this);
			const unheard = name === "stopImmediatePropagation" || !followed.has(this.currentTarget!);
			if (unheard && (this.type === "copy" || this.type === "cut")) queueMicrotask(() => take(this));
		};
	addEventListener("copy", follow, { capture: true, signal });
	addEventListener("cut", follow, { capture: true, signal });
	return {
		stop() {
			listening.abort();
			Object.assign(Event.prototype, stops);
			return copied;
		},
	};
}

/**
 * Presses a key that copies or cuts, once `ready` found nothing against it. Answers the text the page would have put
 * into Chromium's clipboard for it, if any.
 */
export function copiedBy(
	page: Page,
	ready: (frames: Frame[]) => void,
	press: () => Promise<void>,
): Promise<string | undefined> {
	return atFocus(page, async (focused, frames) => {
		const listening = await focused.evaluateHandle(listen);
		// The key may have closed the page or left it: then nothing was copied.
		const stop = () => listening.evaluate((page) => page.stop()).catch(() => "");
		try {
			ready(frames);
			await press();
			return (await stop()) || undefined;
		} finally {
			await stop();
			await listening.dispose().catch(() => {});
		}
	});
}
