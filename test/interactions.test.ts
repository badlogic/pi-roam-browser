import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { chromium } from "playwright";
import { pageInteraction } from "../page-interactions.ts";

async function fixture(t: TestContext, html: string) {
	const browser = await chromium.launch({ channel: "chromium", chromiumSandbox: true });
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.route("**/*", (route) => route.abort());
	await page.setContent(html);
	async function at(action: "context" | "link", selector: string) {
		const box = await page.locator(selector).boundingBox();
		assert(box);
		return pageInteraction(page, { action, x: box.x + 4, y: box.y + 4 });
	}
	const selection = async () => (await pageInteraction(page, { action: "selection" })).text;
	const edit = (operation: "selectAll" | "paste" | "deleteSelection", text?: string) =>
		pageInteraction(page, { action: "edit", operation, text });
	return { page, at, selection, edit };
}

test("link lookup is passive and right-click respects site menus and web-only URLs", async (t) => {
	const { page, at } = await fixture(
		t,
		`
		<base href="https://example.test/">
		<a href="/post"><span><img width="40" height="40" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'/%3E"></span></a>
		<a href="javascript:void(0)"><img id="local" width="40" height="40" src="data:,hello"></a>
		<button oncontextmenu="event.stopPropagation(); event.preventDefault(); this.textContent = event.isTrusted + ':' + event.button">Menu</button>
		<script>for (const name of ['pointermove', 'pointerdown', 'click', 'contextmenu'])
			window.addEventListener(name, () => document.title += name, true)</script>`,
	);
	const link = "https://example.test/post";
	assert.deepEqual(await at("link", "span img"), { link });
	assert.deepEqual(await at("link", "#local"), {});
	assert.equal(await page.title(), "");
	const defaults = { handled: false, editable: false, selected: false };
	assert.deepEqual((await at("context", "span img")).context, {
		...defaults,
		link,
		image: true,
	});
	assert.equal((await at("context", "button")).context?.handled, true);
	assert.equal(await page.locator("button").textContent(), "true:2");
	assert.deepEqual((await at("context", "#local")).context, defaults);
});

test("cut checks the current selection, paste inserts plain text and passwords stay private", async (t) => {
	const { page, at, selection, edit } = await fixture(
		t,
		`
		<input id="text" value="first second"><textarea>one\ntwo</textarea>
		<input type="password" value="sample"><input readonly value="locked">`,
	);
	const input = page.locator("#text");
	await input.focus();
	await edit("selectAll");
	const original = await selection();
	assert.equal(original, "first second");
	assert.deepEqual((await at("context", "#text")).context, { handled: false, editable: true, selected: true });
	await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(6, 12));
	assert.equal(await selection(), "second");
	await edit("deleteSelection", original);
	assert.equal(await input.inputValue(), "first second");
	await edit("deleteSelection", "second");
	assert.equal(await input.inputValue(), "first ");
	await edit("deleteSelection", "");
	await edit("paste", "世界");
	assert.equal(await input.inputValue(), "first 世界");
	await page.focus("textarea");
	await edit("selectAll");
	assert.equal(await selection(), "one\ntwo");
	await edit("paste", "three\nfour");
	assert.equal(await page.inputValue("textarea"), "three\nfour");
	await page.focus("[type=password]");
	await edit("selectAll");
	assert.equal(await selection(), "");
	assert.equal((await at("context", "[type=password]")).context?.selected, false);
	assert.equal((await at("context", "[readonly]")).context?.editable, false);
});

test("document and rich editor selections are plain text; cut only edits editable text", async (t) => {
	const { page, at, selection, edit } = await fixture(
		t,
		`
		<p>Plain <b>text</b></p><div contenteditable>Rich <b>text</b></div>`,
	);
	await page.locator("p").selectText();
	assert.equal(await selection(), "Plain text");
	await edit("deleteSelection", "Plain text");
	assert.equal(await page.textContent("p"), "Plain text");
	assert.equal((await at("context", "div b")).context?.editable, true);
	await page.focus("div");
	await edit("selectAll");
	assert.equal(await selection(), "Rich text");
	await edit("deleteSelection", "Rich text");
	assert.equal(await page.textContent("div"), "");
	await edit("paste", "<b>literal</b>");
	assert.equal(await page.textContent("div"), "<b>literal</b>");
});
