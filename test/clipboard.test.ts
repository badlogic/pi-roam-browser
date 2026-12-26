import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type JSHandle } from "playwright";
import { copiedBy } from "../copied.ts";
import { pasteInto } from "../pasted.ts";

test("copying and pasting keep no browser object, also where they fail", async () => {
	await using browser = await chromium.launch({ channel: "chromium" });
	const page = await browser.newPage();
	await page.setContent("<iframe srcdoc='<textarea autofocus>text</textarea>'></iframe>");
	const field = page.frameLocator("iframe").locator("textarea");
	await field.selectText();
	const handles: JSHandle[] = [];
	const watch = (source: Pick<JSHandle, "evaluateHandle">) => {
		const make = source.evaluateHandle.bind(source) as (...args: unknown[]) => Promise<JSHandle>;
		source.evaluateHandle = (async (...args: unknown[]) => {
			const handle = await make(...args);
			handles.push(handle);
			watch(handle);
			return handle;
		}) as typeof source.evaluateHandle;
	};
	for (const frame of page.frames()) watch(frame);
	const refuse = () => {
		throw new Error("refused");
	};
	assert.equal(
		await copiedBy(
			page,
			() => {},
			() => page.keyboard.press("ControlOrMeta+c"),
		),
		"text",
	);
	await pasteInto(page, () => {}, "pasted");
	await assert.rejects(
		copiedBy(page, refuse, async () => {}),
		/refused/,
	);
	await assert.rejects(
		copiedBy(
			page,
			() => {},
			async () => refuse(),
		),
		/refused/,
	);
	await assert.rejects(pasteInto(page, refuse, "refused"), /refused/);
	assert.equal(await field.inputValue(), "pasted");
	assert.equal(handles.length, 13, "two for the focus each time, and one that listens to a copy");
	for (const handle of handles) await assert.rejects(handle.evaluate(() => 1));
});
