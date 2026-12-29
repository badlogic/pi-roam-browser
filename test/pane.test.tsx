import assert from "node:assert/strict";
import { afterEach, beforeEach, it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { fireEvent, waitFor } from "@testing-library/dom";
import { BrowserPane } from "../pane.tsx";
import type { Annotation, BrowserState, Command, Reply } from "../protocol.ts";

let page: PageStandIns;
beforeEach(async () => {
	page = await pageStandIns({}, context);
});
afterEach(async () => {
	await page.close(context);
	assert.equal(page.errors.length, 0);
});

const viewport = { width: 800, height: 400 };
const url = "http://localhost:3000/";
const initial: BrowserState = {
	tabs: [{ id: "1", title: "Example", url }],
	active: "1",
	fitPane: true,
	viewport,
	control: "agent",
	frame: new Uint8Array([0xff, 0xd8]),
	revision: 7,
};

async function render(part = "first", refuse = false) {
	const commands: Command[] = [];
	const batches: { notes: Annotation[]; message: string }[] = [];
	const state = { ...initial };
	const copied: { text?: string; fails?: boolean; hangs?: boolean } = {};
	/** While set, what is typed in the first tab gets no answer, as from a page that hangs. */
	const hanging: { until?: Promise<void> } = {};
	async function run(command: Command): Promise<Reply> {
		if (command.action === "state")
			return { state: { ...state, frame: command.since === state.revision ? undefined : state.frame } };
		// What is done in a tab names it. Told below only where that is not the first one.
		const { tab = "none", ...rest } = command as { tab?: string };
		const inTab = /^(mouse|scroll|key|type|paste|annotate|inspect|back|forward|reload|navigate)$/.test(
			command.action,
		);
		commands.push((!inTab ? command : tab === "1" ? rest : { ...rest, tab }) as Command);
		switch (command.action) {
			case "pause":
				state.control = "paused";
				break;
			case "resume":
				state.control = "idle";
				break;
			case "resize":
				state.fitPane = false;
				state.viewport = { width: command.width, height: command.height };
				break;
			case "type":
				if (tab === "1") await hanging.until;
				break;
			case "key":
				if (copied.fails) throw new Error("The page isn't answering");
				if (copied.hangs && tab === "1") return { copied: await hanging.until?.then(() => "slow") };
				return { copied: copied.text };
			case "diagnostics":
				return { result: [`entry: ${command.panel}`] };
			case "inspect":
				return { result: "<h1>Title</h1>" };
			case "annotate": {
				const { x, y, width = 10, height = 10 } = command;
				return { annotation: { url, viewport, screenshot: "AAAA", comment: "", region: { x, y, width, height } } };
			}
		}
		return {};
	}
	page.render(
		<BrowserPane
			part={part}
			run={run}
			send={async (notes, message) => {
				if (refuse) throw new Error("Send refused");
				batches.push({ notes, message });
			}}
		/>,
	);
	const surface = await page.screen.findByRole("application");
	surface.getBoundingClientRect = () => new DOMRect(10, 20, 400, 200);
	function select(x: number, y: number, x2 = x, y2 = y) {
		fireEvent.pointerDown(surface, { clientX: x, clientY: y });
		fireEvent.pointerUp(surface, { clientX: x2, clientY: y2 });
	}
	return { commands, batches, surface, select, state, copied, hanging };
}

async function click(name: string) {
	await page.user.click(await page.screen.findByRole("button", { name }));
}

it("leaves Pi's hover alone while it acts; forwards scaled clicks, text, keys and scroll without pausing it", async () => {
	const { commands, surface, select, state } = await render();
	fireEvent.pointerMove(surface, { clientX: 30, clientY: 40 });
	await page.screen.findByText("Pi is using this browser");
	assert.equal(commands.length, 0);
	select(50, 90);
	state.control = "idle";
	await page.screen.findByText("You and Pi share this browser");
	// The page is video, drawn into a canvas.
	assert.equal(page.screen.getByLabelText("Browser page").tagName, "CANVAS");
	fireEvent.pointerMove(surface, { clientX: 75, clientY: 87 });
	fireEvent.pointerMove(surface, { clientX: 78, clientY: 89 });
	fireEvent.keyDown(surface, { key: "x" });
	fireEvent.keyDown(surface, { key: "Enter" });
	fireEvent.wheel(surface, { clientX: 60, clientY: 120, deltaY: 40 });
	await click("Pause Pi");
	await page.screen.findByText("Pi is paused");
	await click("Resume");
	await page.screen.findByText("You and Pi share this browser");
	assert.deepEqual(commands, [
		{ action: "mouse", event: "down", x: 80, y: 140, button: "left" },
		{ action: "mouse", event: "up", x: 80, y: 140, button: "left" },
		{ action: "mouse", event: "move", x: 130, y: 134, button: "left" },
		{ action: "mouse", event: "move", x: 136, y: 138, button: "left" },
		{ action: "type", text: "x" },
		{ action: "key", key: "Enter" },
		{ action: "scroll", x: 100, y: 200, dx: 0, dy: 40 },
		{ action: "pause" },
		{ action: "resume" },
	]);
});

/** The person's own clipboard, which jsdom lacks. */
function ownClipboard(t: TestContext) {
	const own: { clipboard: string; refuses: boolean; asked: number } = { clipboard: "mine", refuses: false, asked: 0 };
	class ClipboardItem {
		readonly data: Record<string, Promise<Blob>>;
		constructor(data: Record<string, Promise<Blob>>) {
			this.data = data;
		}
	}
	const clipboard = {
		write: async ([item]: ClipboardItem[]) => {
			own.asked++;
			if (own.refuses) throw new DOMException("Not allowed", "NotAllowedError");
			own.clipboard = await (await item.data["text/plain"]).text();
		},
	};
	const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
	Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
	Object.assign(globalThis, { ClipboardItem });
	t.after(() => {
		if (before) Object.defineProperty(navigator, "clipboard", before);
		else Reflect.deleteProperty(navigator, "clipboard");
		Reflect.deleteProperty(globalThis, "ClipboardItem");
	});
	return own;
}

it("a copy or cut key writes what the page copied into the person's clipboard, or says that it couldn't", async (t) => {
	const own = ownClipboard(t);
	const { commands, copied } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	const press = (key: string) => fireEvent.keyDown(field, { key, ctrlKey: true });
	copied.text = "first";
	press("c");
	assert.equal(own.asked, 1, "asked in the key press itself, or Safari refuses");
	await waitFor(() => assert.equal(own.clipboard, "first"));
	copied.text = undefined;
	press("c");
	press("a");
	await waitFor(() => assert.equal(commands.length, 3));
	assert.equal(own.asked, 2, "no other key asks");
	assert.equal(page.screen.queryByRole("alert") === null, true);
	assert.equal(own.clipboard, "first", "nothing was copied");
	own.refuses = true;
	press("c");
	press("a");
	await waitFor(() => assert.equal(commands.length, 5));
	assert.equal(page.screen.queryByRole("alert") === null, true, "nothing copied, nothing refused");
	copied.text = "second";
	press("x");
	assert.match((await page.screen.findByRole("alert")).textContent!, /didn't let it into your own clipboard/);
	assert.equal(own.clipboard, "first");
});

it("a paste right after a copy waits for the copied text, and is refused where the copy failed", async () => {
	const { commands, copied } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	const both = (own: string) => {
		fireEvent.keyDown(field, { key: "c", ctrlKey: true });
		fireEvent.paste(field, { clipboardData: { getData: () => own, files: [] } });
		fireEvent.keyDown(field, { key: "x" });
	};
	const copy = { action: "key", key: "Control+c", revision: 7 };
	const typed = { action: "type", text: "x" };
	copied.text = "just copied";
	both("an earlier secret");
	await waitFor(() => assert.equal(commands.length, 3));
	assert.deepEqual(commands.splice(0), [copy, { action: "paste", revision: 7, text: "just copied" }, typed]);
	copied.text = undefined;
	both("my own");
	await waitFor(() => assert.equal(commands.length, 3));
	assert.deepEqual(
		commands.splice(0),
		[copy, { action: "paste", revision: 7, text: "my own" }, typed],
		"nothing was copied",
	);
	copied.fails = true;
	both("an earlier secret");
	await page.screen.findByText(/^Nothing was pasted, because the copy/);
	await waitFor(() => assert.equal(commands.length, 2));
	assert.deepEqual(commands, [copy, typed]);
});

it("a page that hangs doesn't hold up pausing Pi or leaving it, and gets nothing more once left", async () => {
	const { commands, hanging } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	const hang = Promise.withResolvers<void>();
	hanging.until = hang.promise;
	for (const key of ["a", "b"]) fireEvent.keyDown(field, { key });
	await waitFor(() => assert.equal(commands.length, 1));
	await click("Pause Pi");
	await page.screen.findByText("Pi is paused");
	await click("Reload");
	fireEvent.keyDown(field, { key: "Enter" });
	await waitFor(() => assert.equal(commands.length, 4));
	hang.resolve();
	fireEvent.keyDown(field, { key: "Tab" });
	await waitFor(() => assert.equal(commands.length, 5));
	assert.deepEqual(commands, [
		{ action: "type", text: "a" },
		{ action: "pause" },
		{ action: "reload" },
		{ action: "key", key: "Enter" },
		{ action: "key", key: "Tab" },
	]);
});

it("a switch to another tab goes at once, and what was done before still goes to the first", async () => {
	const { commands, hanging, state, select, surface } = await render();
	state.tabs = [...state.tabs, { id: "2", title: "Other", url: "https://example.com" }];
	await page.screen.findByRole("button", { name: "Other" });
	const hang = Promise.withResolvers<void>();
	hanging.until = hang.promise;
	const field = () => page.screen.getByLabelText("Type into the page");
	const first = field();
	for (const key of ["a", "b"]) fireEvent.keyDown(first, { key });
	select(50, 90);
	fireEvent.pointerDown(surface, { clientX: 50, clientY: 90, button: 2 });
	await click("Other");
	await waitFor(() => assert.equal(commands.length, 2));
	Object.assign(state, { active: "2", revision: 8, frame: new Uint8Array([0xff]) });
	await waitFor(() => assert.ok(field() !== first));
	fireEvent.keyDown(field(), { key: "Enter" });
	await waitFor(() => assert.equal(commands.length, 3));
	await click("Example");
	await waitFor(() => assert.equal(commands.length, 4));
	assert.deepEqual(commands.splice(0), [
		{ action: "type", text: "a" },
		{ action: "switch", tab: "2" },
		{ action: "key", key: "Enter", tab: "2" },
		{ action: "switch", tab: "1" },
	]);
	hang.resolve();
	await waitFor(() => assert.equal(commands.length, 5));
	const at = { action: "mouse", x: 80, y: 140 };
	assert.deepEqual(commands, [
		{ action: "type", text: "b" },
		{ ...at, event: "down", button: "left" },
		{ ...at, event: "up", button: "left" },
		{ ...at, event: "down", button: "right" },
		{ ...at, event: "up", button: "right" },
	]);
});

it("a copy that gets no answer is given up, and holds up no other tab", async () => {
	const { commands, hanging, copied, state } = await render();
	state.tabs = [...state.tabs, { id: "2", title: "Other", url: "https://example.com" }];
	const hang = Promise.withResolvers<void>();
	hanging.until = hang.promise;
	copied.hangs = true;
	const field = () => page.screen.getByLabelText("Type into the page");
	const first = field();
	fireEvent.keyDown(first, { key: "c", ctrlKey: true });
	Object.assign(state, { active: "2", revision: 8, frame: new Uint8Array([0xff]) });
	await waitFor(() => assert.ok(field() !== first));
	fireEvent.keyDown(field(), { key: "x" });
	await waitFor(() => assert.equal(commands.length, 2));
	const paste = (text: string) => fireEvent.paste(field(), { clipboardData: { getData: () => text, files: [] } });
	paste("an earlier secret");
	await waitFor(() => page.screen.getByText(/^Nothing was pasted, because the copy/), { timeout: 5000 });
	paste("copied since");
	await waitFor(() => assert.equal(commands.length, 3));
	assert.deepEqual(commands.slice(1), [
		{ action: "type", text: "x", tab: "2" },
		{ action: "paste", revision: 8, text: "copied since", tab: "2" },
	]);
	hang.resolve();
});

it("a cut that waited too long is never made, and one that was made still gives its text", async (t) => {
	const own = ownClipboard(t);
	const { commands, hanging, copied } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	const hang = Promise.withResolvers<void>();
	hanging.until = hang.promise;
	fireEvent.keyDown(field, { key: "a" });
	fireEvent.keyDown(field, { key: "x", ctrlKey: true });
	await page.screen.findByText(/^Nothing was copied/, undefined, { timeout: 5000 });
	hang.resolve();
	fireEvent.keyDown(field, { key: "b" });
	await waitFor(() => assert.equal(commands.length, 2));
	assert.deepEqual(commands.splice(0), [
		{ action: "type", text: "a" },
		{ action: "type", text: "b" },
	]);

	const slow = Promise.withResolvers<void>();
	hanging.until = slow.promise;
	copied.hangs = true;
	fireEvent.keyDown(field, { key: "x", ctrlKey: true });
	await page.screen.findByText(/not in your clipboard yet/, undefined, { timeout: 5000 });
	assert.equal(own.clipboard, "mine");
	slow.resolve();
	await waitFor(() => assert.equal(own.clipboard, "slow"));
	await waitFor(() => assert.ok(page.screen.queryByText(/not in your clipboard yet/) === null));
});

it("an older copy that answers later doesn't replace a newer one, unless that copied nothing", async (t) => {
	const own = ownClipboard(t);
	const { commands, hanging, copied, state } = await render();
	state.tabs = [...state.tabs, { id: "2", title: "Other", url: "https://example.com" }];
	const field = () => page.screen.getByLabelText("Type into the page");
	const show = async (tab: string) => {
		const before = field();
		Object.assign(state, { active: tab, revision: state.revision + 1, frame: new Uint8Array([0xff]) });
		await waitFor(() => assert.ok(field() !== before));
	};
	const copy = () => fireEvent.keyDown(field(), { key: "c", ctrlKey: true });
	copied.hangs = true;
	for (const [newer, expected] of [
		["newer", "newer"],
		[undefined, "slow"],
	]) {
		const hang = Promise.withResolvers<void>();
		hanging.until = hang.promise;
		own.clipboard = "mine";
		commands.length = 0;
		copy();
		await show("2");
		copied.text = newer;
		copy();
		await waitFor(() => assert.equal(own.clipboard, newer ?? "mine"));
		fireEvent.paste(field(), { clipboardData: { getData: () => own.clipboard, files: [] } });
		hang.resolve();
		await waitFor(() => assert.equal(commands.length, 3));
		assert.equal((commands[2] as { text?: string }).text, expected);
		await waitFor(() => assert.equal(own.clipboard, expected));
		await show("1");
	}
});

it("leaving a page waits for what was typed before", async () => {
	const { commands } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	for (const key of ["a", "b"]) fireEvent.keyDown(field, { key });
	fireEvent.click(page.screen.getByRole("button", { name: "Reload" }));
	await waitFor(() => assert.equal(commands.length, 3));
	assert.deepEqual(
		commands.map((command) => command.action),
		["type", "type", "reload"],
	);
});

it("a paste names the picture on screen, not a newer one that has not arrived", async () => {
	const { commands, state } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	state.revision = 9;
	state.frame = undefined;
	state.control = "idle";
	await page.screen.findByText("You and Pi share this browser");
	fireEvent.paste(field, { clipboardData: { getData: () => "text", files: [] } });
	await waitFor(() => assert.equal(commands.length, 1));
	assert.deepEqual(commands, [{ action: "paste", revision: 7, text: "text" }]);
});

it("a paste is one command, in order with the typing after it, and says so where the text is too long", async () => {
	const { commands } = await render();
	const field = page.screen.getByLabelText("Type into the page");
	const paste = (text: string) => fireEvent.paste(field, { clipboardData: { getData: () => text, files: [] } });
	const longest = "é\n".repeat(150_000);
	paste("");
	paste(longest);
	fireEvent.keyDown(field, { key: "x" });
	paste(`${longest}.`);
	const alert = await page.screen.findByRole("alert");
	assert.match(alert.textContent!, /Nothing was pasted: the text has 300,001 characters, and at most 300,000 fit/);
	await waitFor(() => assert.equal(commands.length, 2));
	assert.equal(commands[0].action === "paste" && commands[0].text === longest, true);
	assert.deepEqual(commands[1], { action: "type", text: "x" });
});

it("types what Option, dead keys, an input method and the emoji picker give, once each, on a Mac", async (t) => {
	t.mock.getter(navigator, "platform", () => "MacIntel");
	const { commands, surface, select } = await render();
	const field = page.screen.getByLabelText<HTMLTextAreaElement>("Type into the page");
	select(50, 90);
	assert.ok(document.activeElement === field, "a click on the page readies the field");
	assert.equal(fireEvent.mouseDown(surface), false, "and the browser doesn't take the focus away again");
	const compose = (steps: string[], text: string) => {
		fireEvent.compositionStart(field);
		for (const value of [...steps, text]) {
			fireEvent.keyDown(field, { key: value, isComposing: true });
			fireEvent.input(field, { target: { value }, isComposing: true });
		}
		fireEvent.compositionEnd(field, { data: text });
	};
	fireEvent.keyDown(field, { key: "Alt", altKey: true });
	for (const key of ["@", "€", "{"]) fireEvent.keyDown(field, { key, altKey: true });
	fireEvent.keyDown(field, { key: "Dead" });
	compose(["´"], "é");
	compose(["に", "にほ"], "日本");
	fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
	fireEvent.input(field, { target: { value: "👩‍💻" } });
	fireEvent.keyDown(field, { key: "Backspace", altKey: true });
	fireEvent.keyDown(field, { key: "a", metaKey: true });
	await waitFor(() => assert.equal(commands.length, 10));
	assert.deepEqual(commands.slice(2), [
		...["@", "€", "{", "é", "日本", "👩‍💻"].map((text) => ({ action: "type", text })),
		{ action: "key", key: "Option+Backspace" },
		{ action: "key", key: "Command+a" },
	]);
	assert.equal(field.value, "");
});

/** Touches the page as fingers do. The stage takes them, so its size and the page's are what jsdom lacks. */
async function fingers(surface: HTMLElement) {
	// A finger never lands before the page's effects ran.
	await new Promise((resolve) => setTimeout(resolve, 20));
	const screen = surface.parentElement!;
	const stage = screen.parentElement!;
	const size = (element: HTMLElement, names: string[]) => {
		Object.defineProperty(element, names[0], { value: 400 });
		Object.defineProperty(element, names[1], { value: 200 });
	};
	size(surface, ["offsetWidth", "offsetHeight"]);
	size(stage, ["clientWidth", "clientHeight"]);
	stage.getBoundingClientRect = () => new DOMRect(10, 20, 400, 200);
	const touch = (id: number, x: number, y: number) => ({
		pointerId: id,
		pointerType: "touch",
		clientX: x,
		clientY: y,
	});
	return {
		screen,
		down: (id: number, x: number, y: number) => fireEvent.pointerDown(surface, touch(id, x, y)),
		move: (id: number, x: number, y: number) => fireEvent.pointerMove(surface, touch(id, x, y)),
		up: (id: number, x: number, y: number) => fireEvent.pointerUp(surface, touch(id, x, y)),
	};
}

it("a finger's tap clicks, its drag scrolls the page and never presses the mouse", async () => {
	const { commands, surface } = await render();
	const { down, move, up } = await fingers(surface);
	down(1, 50, 90);
	move(1, 53, 92);
	assert.equal(commands.length, 0);
	up(1, 53, 92);
	await waitFor(() => assert.equal(commands.length, 2));
	down(1, 110, 120);
	move(1, 110, 100);
	move(1, 110, 80);
	await new Promise((resolve) => setTimeout(resolve, 80));
	up(1, 110, 80);
	await click("Pause Pi");
	await page.screen.findByText("Pi is paused");
	await click("Resume");
	await page.screen.findByText("You and Pi share this browser");
	assert.deepEqual(commands, [
		{ action: "mouse", event: "down", x: 80, y: 140, button: "left" },
		{ action: "mouse", event: "up", x: 80, y: 140, button: "left" },
		{ action: "scroll", x: 200, y: 200, dx: -0, dy: 40 },
		{ action: "pause" },
		{ action: "resume" },
	]);
});

it("a flicked page coasts until a touch anywhere", async () => {
	const { commands, surface } = await render();
	const { down, move, up } = await fingers(surface);
	down(1, 110, 200);
	for (let y = 180; y >= 60; y -= 20) {
		move(1, 110, y);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	up(1, 110, 60);
	const lifted = commands.length;
	await waitFor(() => assert.ok(commands.length > lifted + 2));
	await click("Pause Pi");
	await page.screen.findByText("Pi is paused");
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal(commands.at(-1)?.action, "pause");
});

it("a finger held still presses the mouse, so a drag from there selects or moves", async () => {
	const { commands, surface } = await render();
	const { down, move, up } = await fingers(surface);
	down(1, 50, 90);
	await waitFor(() => assert.ok(commands.some((c) => c.action === "mouse" && c.event === "down")));
	move(1, 110, 90);
	up(1, 110, 90);
	await waitFor(() =>
		assert.deepEqual(commands.at(-1), { action: "mouse", event: "up", x: 200, y: 140, button: "left" }),
	);
	assert.equal(
		commands.some((c) => c.action === "scroll"),
		false,
	);
});

it("two fingers zoom the pane alone, also while annotating", async () => {
	const { commands, surface } = await render();
	const { screen, down, move, up } = await fingers(surface);
	down(1, 160, 120);
	down(2, 260, 120);
	move(1, 110, 120);
	move(2, 310, 120);
	up(2, 310, 120);
	up(1, 110, 120);
	await waitFor(() => assert.match(screen.style.transform, /scale\(2\)/));
	assert.equal(commands.length, 0);
	await page.screen.findByText("Pi is using this browser");
	await click("Annotate");
	down(1, 110, 120);
	down(2, 310, 120);
	move(1, 185, 120);
	move(2, 235, 120);
	up(1, 185, 120);
	move(2, 300, 180);
	up(2, 300, 180);
	await waitFor(() => assert.equal(screen.style.transform, ""));
	assert.equal(
		commands.some((c) => c.action === "annotate"),
		false,
	);
});

it("restores a partial edit only in its conversation, and keeps the batch until a successful send", async () => {
	const { select } = await render();
	await click("Annotate");
	select(30, 40);
	await page.user.type(await page.screen.findByLabelText("Comment"), "original");
	await click("Save comment");
	await page.user.type(await page.screen.findByLabelText("Message to Pi"), "optional");
	await click("Edit comment 1");
	await page.user.type(await page.screen.findByLabelText("Comment"), " edited");
	page.render(null);
	await waitFor(() => assert.ok(!page.screen.queryByRole("application")));
	await render("other");
	await click("Annotate");
	assert.ok(!page.screen.queryByLabelText("Comment") && !page.screen.queryByText("1. original"));
	page.render(null);
	await waitFor(() => assert.ok(!page.screen.queryByRole("application")));
	await render("first", true);
	assert.equal(page.screen.getByLabelText<HTMLTextAreaElement>("Comment").value, "original edited");
	await click("Cancel");
	await click("Send to Pi");
	await page.screen.findByText(/Send refused/);
	page.render(null);
	await waitFor(() => assert.ok(!page.screen.queryByRole("application")));
	const { batches } = await render();
	await click("Send to Pi");
	assert.equal(batches.length, 1);
	assert.equal(batches[0].notes[0].comment, "original");
	assert.equal(batches[0].notes[0].screenshot, "AAAA");
	assert.equal(batches[0].message, "optional");
	page.render(null);
	await waitFor(() => assert.ok(!page.screen.queryByRole("application")));
	await render();
	await click("Annotate");
	assert.ok(!page.screen.queryByText("1. original"));
});

it("stages, edits and removes notes, then sends one batch with the selected region and screenshot", async () => {
	const { select, batches, commands } = await render();
	await click("Annotate");
	select(30, 40);
	await page.user.type(await page.screen.findByLabelText("Comment"), "Remove this");
	await click("Save comment");
	select(100, 110, 40, 60);
	await page.user.type(await page.screen.findByLabelText("Comment"), "Update");
	await click("Save comment");
	await click("Delete comment 1");
	await click("Edit comment 1");
	await page.user.type(await page.screen.findByLabelText("Comment"), " colors");
	await click("Save comment");
	await page.user.type(await page.screen.findByLabelText("Message to Pi"), "Please fix");
	assert.equal(batches.length, 0);
	assert.deepEqual(
		commands.filter((c) => c.action === "annotate"),
		[
			{ action: "annotate", x: 40, y: 40 },
			{ action: "annotate", x: 60, y: 80, width: 120, height: 100 },
		],
	);
	await click("Send to Pi");
	assert.deepEqual(batches, [
		{
			notes: [
				{
					url,
					viewport,
					screenshot: "AAAA",
					comment: "Update colors",
					region: { x: 60, y: 80, width: 120, height: 100 },
				},
			],
			message: "Please fix",
		},
	]);
	assert.equal(
		commands.some((c) => c.action === "mouse" || c.action === "resume"),
		false,
	);
});

it("navigates local sites, rotates a mobile viewport and inspects without clicking", async () => {
	const { commands, select } = await render();
	const address = page.screen.getByLabelText("Address");
	await page.user.clear(address);
	await page.user.type(address, "localhost:4000/path{Enter}");
	await waitFor(() =>
		assert.ok(commands.some((c) => c.action === "navigate" && c.url === "http://localhost:4000/path")),
	);
	await click("Responsive mode");
	await click("Mobile");
	await page.screen.findByText("390 × 844");
	await click("Rotate");
	await page.screen.findByText("844 × 390");
	await click("Developer tools");
	await page.screen.findByText("entry: console");
	await click("Network");
	await page.screen.findByText("entry: network");
	await click("Elements");
	select(210, 120);
	await page.screen.findByText("<h1>Title</h1>");
	assert.deepEqual(commands.at(-1), { action: "inspect", x: 422, y: 195 });
});

it("keeps frames and diagnostics tied to their tab when switching", async () => {
	const { state, commands } = await render();
	await click("Developer tools");
	await page.screen.findByText("entry: console");
	state.tabs = [...state.tabs, { id: "2", title: "Other", url: "https://example.com" }];
	await click("Other");
	assert.deepEqual(commands.at(-1), { action: "switch", tab: "2" });
	state.active = "2";
	state.frame = undefined;
	await page.screen.findByText("Waiting for page…");
	assert.ok(page.screen.queryByText("entry: console") === null);
	assert.ok(page.screen.queryByLabelText("Browser page") === null);
});

it("uses the project path and selector for upload and download", async () => {
	const { commands } = await render();
	await click("File transfer");
	await page.user.type(page.screen.getByLabelText("Project path"), "files/a.txt");
	await page.user.type(page.screen.getByLabelText("Selector"), "#file");
	await click("Transfer");
	await page.screen.findByText("Done");
	assert.deepEqual(commands.at(-1), { action: "upload", selector: "#file", path: "files/a.txt" });
	await page.user.selectOptions(page.screen.getByLabelText("Transfer direction"), "download");
	await click("Transfer");
	await page.screen.findByText("Done");
	assert.deepEqual(commands.at(-1), { action: "download", selector: "#file", path: "files/a.txt" });
});

it("offers a one-click install then opens the first tab", async () => {
	let installed = false;
	page.render(
		<BrowserPane
			part="install"
			run={async (command) => {
				if (command.action === "install") installed = true;
				return installed ? { state: initial } : { installation: "Chromium required" };
			}}
			send={async () => {}}
		/>,
	);
	await page.screen.findByText("Chromium required");
	await click("Install Chromium");
	await page.screen.findByLabelText("Browser page");
});
