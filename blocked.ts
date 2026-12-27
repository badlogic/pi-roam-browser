// Chrome asks some questions in a dialog over the tab: a passkey, a payment, which screen to share, whether to open an
// app, a site's user name and password. Nobody sees one here (Chrome runs without a window, or with hidden ones), and
// until it is answered Chrome drops every key and mouse event for the tab, without a word to who sent them. So pages
// don't get to ask what can be known beforehand, and input that reaches no page says so.
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, JSHandle, Page } from "playwright";
import type { Point } from "./protocol.ts";
import { within } from "./turns.ts";
import { ORIGIN } from "./video.ts";

// Runs in every frame before its page's own scripts: what would ask is missing or answers as if the person declined, so
// that a page goes on with what else it has (its password form).
function unasked(capturer: string) {
	const declined = () => Promise.reject(new DOMException("The request is not allowed here.", "NotAllowedError"));
	const replace = (on: object | undefined, name: string, by: (native: (...args: unknown[]) => unknown) => unknown) => {
		const native = on && (on as Record<string, unknown>)[name];
		if (typeof native !== "function") return;
		const value = by(native as (...args: unknown[]) => unknown);
		Object.defineProperty(on, name, { value, configurable: true, enumerable: true, writable: true });
	};
	for (const name of ["PublicKeyCredential", "PaymentRequest"])
		delete (window as unknown as Record<string, unknown>)[name];
	const credentials = window.CredentialsContainer?.prototype;
	for (const name of ["get", "create"])
		replace(
			credentials,
			name,
			(native) =>
				function (this: unknown, options?: { publicKey?: unknown; mediation?: string }) {
					// A conditional request only adds to a field's suggestions: it never asks by itself.
					if (options?.publicKey && options.mediation !== "conditional") return declined();
					return native.call(this, options);
				},
		);
	// The plugin's own page captures the tabs for the pane.
	if (location.origin !== capturer) replace(window.MediaDevices?.prototype, "getDisplayMedia", () => declined);
	// An address for an app (`zoommtg:`): Chrome would ask whether to open it. Mail has its app without a question.
	const pages = /^(https?|about|blob|data|file|mailto|filesystem|view-source|chrome(-[a-z]+)?|javascript):/i;
	const { navigation } = window as { navigation?: EventTarget };
	navigation?.addEventListener("navigate", (event) => {
		const { url } = (event as Event & { destination: { url: string } }).destination;
		if (pages.test(url) || !event.cancelable) return;
		event.preventDefault();
		console.warn(`Not opened, because it needs an app: ${url.slice(0, 200)}`);
	});
}

/** Keeps the pages of `context` from asking what nobody could answer. */
export function keepFromAsking(context: BrowserContext): Promise<unknown> {
	return context.addInitScript(unasked, ORIGIN);
}

// Runs in the page: hears whether any real input arrives, whatever the page does with it.
function listen() {
	const over = new AbortController();
	const heard = { any: false, stop: () => over.abort() };
	const names = ["pointermove", "mousemove", "pointerdown", "mousedown", "pointerup", "mouseup", "click"];
	for (const name of [...names, "keydown", "keyup", "wheel"])
		addEventListener(
			name,
			(event) => {
				heard.any ||= event.isTrusted;
			},
			{ capture: true, passive: true, signal: over.signal },
		);
	setTimeout(heard.stop, 10_000);
	return heard;
}

// A page that takes longer to answer is busy or loading: then nothing is known, and nothing is said.
const askMs = 250;
const restMs = 50;

/**
 * Listens in all frames of `page`. The answer tells whether input arrived in one since; where a frame doesn't answer or
 * went away meanwhile, it counts as arrived.
 */
async function hearing(page: Page): Promise<() => Promise<boolean>> {
	const frames: Promise<JSHandle<ReturnType<typeof listen>>>[] = page
		.frames()
		.map((frame) => frame.evaluateHandle(listen));
	const all = Promise.all(frames);
	all.catch(() => {}); // a page that goes away answers late, when nobody waits any more
	// A slow frame (an advertisement still loading) doesn't hold up a click for long.
	const main = frames[0]!.then(() => within(all, restMs));
	const known = (await within(main, askMs).catch(() => false)) && (await within(all, 0).catch(() => false));
	const listening = known ? await all.catch(() => undefined) : undefined;
	return async () => {
		if (!listening) return true;
		const answers = Promise.all(
			listening.map((frame) =>
				frame.evaluate((heard) => {
					heard.stop();
					return heard.any;
				}),
			),
		).catch(() => [true]);
		void answers.then(() => Promise.all(listening.map((frame) => frame.dispose()))).catch(() => {});
		return !(await within(answers, askMs)) || (await answers).includes(true);
	};
}

/** Where the mouse was last, by page. */
const mouse = new WeakMap<Page, Point>();
export function mouseAt(page: Page, x: number, y: number) {
	mouse.set(page, { x, y });
}

/** Whether Chrome lets no input into `page`: the mouse, moved to where it is, is heard nowhere, twice. */
export async function isBlocked(page: Page): Promise<boolean> {
	const { x, y } = mouse.get(page) ?? { x: 1, y: 1 };
	for (let attempt = 0; attempt < 2; attempt++) {
		const heard = await hearing(page);
		if (!(await within(page.mouse.move(x, y), askMs).catch(() => false))) return false;
		await delay(30);
		if (await heard()) return false;
	}
	return true;
}

export function blocked() {
	return new Error(
		"Chrome lets no input into this tab, so this did nothing: it waits for an answer to a dialog that can't be shown here. Reload the page to close it.",
	);
}

/** Does `act`, real input into `page`, and throws where Chrome let none of it in. */
export async function arriving<T>(page: Page, act: () => Promise<T>): Promise<T> {
	const heard = await hearing(page);
	const done = await act();
	// Something of Chrome's own may take a key (a list of suggestions): only a deaf page is blocked.
	if (!(await heard()) && (await isBlocked(page))) throw blocked();
	return done;
}

/** Leaves `page` for a moment, which closes Chrome's dialogs over it (staying on the site doesn't), and comes back. */
export async function reopen(page: Page, options: { waitUntil: "domcontentloaded"; signal?: AbortSignal }) {
	const url = page.url();
	await page.goto("about:blank", options);
	const back = await page.goBack(options).catch(() => null);
	if (!back && page.url() !== url) await page.goto(url, options);
}
