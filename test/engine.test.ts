import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { BrowserEngine } from "../engine.ts";
import type { BrowserState, Command, Reply, Scope } from "../protocol.ts";

async function fixture(t: TestContext, idle?: number) {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-"));
	const folder = join(root, "project");
	await mkdir(folder);
	const engine = new BrowserEngine(join(root, "profiles"), chromium, idle);
	const slow = Promise.withResolvers<void>();
	const server = createServer((req, res) => {
		if (req.url === "/file") {
			res.writeHead(200, { "content-disposition": "attachment; filename=demo.txt" });
			res.end("from Chromium");
			return;
		}
		const policies: Record<string, string> = {
			"/trusted": "require-trusted-types-for 'script'",
			"/strict": "require-trusted-types-for 'script'; trusted-types 'none'",
		};
		const policy = policies[req.url ?? ""];
		res.writeHead(200, { "content-type": "text/html", ...(policy && { "content-security-policy": policy }) });
		if (req.url === "/slow") {
			slow.resolve();
			setTimeout(() => res.end("<title>Slow</title>"), 4000);
			return;
		}
		res.end(`<!doctype html><title>Browser test</title>
			<style>body{height:2500px}#button{display:block;color:rgb(10,20,30);width:100px;height:40px}</style>
			<button id="button" onclick="this.textContent='Done'">Start</button>
			<input id="text"><textarea id="lines" rows="4" cols="40"></textarea><input type="file" id="file"><a href="/file" download>Download</a>
			<script>console.log('loaded')</script>`);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	t.after(async () => {
		await engine.close();
		server.close();
		await rm(root, { recursive: true, force: true });
	});
	const address = server.address();
	assert(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}/`;
	const scope = { folder, conversation: "main", project: "project", agent: true };
	const run = (command: Command, override?: Partial<Scope>) => engine.run({ ...scope, ...override }, command);
	const human = (command: Command) => run(command, { agent: false });
	// As a mounted pane asks: by its own name, so it gets the tab's video.
	const state = async (since?: number) => (await human({ action: "state", since, viewer: "pane" })).state!;
	const evaluate = async (script: string) => (await run({ action: "evaluate", script })).result;
	return { url, run, human, evaluate, state, engine, folder, root, slow: slow.promise };
}

/** A frame's video chunks: their sizes and whether each is a key frame (`packChunks`). */
function chunks(frame: Uint8Array) {
	assert.deepEqual([...frame.subarray(0, 3)], [0, 0x50, 0x56], "a packet of video chunks");
	const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
	const list: { seq: number; key: boolean; width: number; height: number }[] = [];
	let at = 6;
	for (let i = 0; i < view.getUint16(4); i++) {
		list.push({
			seq: view.getUint32(at),
			key: frame[at + 4] === 1,
			width: view.getUint16(at + 5),
			height: view.getUint16(at + 7),
		});
		at += 13 + view.getUint32(at + 9);
	}
	return list;
}

async function until(state: () => Promise<BrowserState>, matches: (snapshot: BrowserState) => boolean) {
	const deadline = Date.now() + 5000;
	do {
		const snapshot = await state();
		if (matches(snapshot)) return snapshot;
		await delay(30);
	} while (Date.now() < deadline);
	assert.fail("Timed out waiting for browser state");
}

test("pane measurements resize automatic tabs without pausing or replacing an agent's viewport", async (t) => {
	const { human, run, evaluate } = await fixture(t);
	const pane = { width: 509, height: 714 };
	const measure = () => human({ action: "state", pane, viewer: "pane" });
	const first = (await measure()).state!;
	assert.equal(first.control, "idle");
	assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), [509, 714]);
	await run({ action: "resize", width: 375, height: 720 });
	const fixed = (await measure()).state!;
	assert.equal(fixed.fitPane, false);
	assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), [375, 720]);
	await run({ action: "new" });
	assert.deepEqual((await measure()).state!.viewport, pane);
	await run({ action: "switch", tab: first.active });
	assert.equal((await measure()).state!.fitPane, false);
	// A request without a pane's name (an agent's, a check) never sizes the page.
	await run({ action: "new" });
	await human({ action: "state", pane: { width: 300, height: 300 } });
	assert.deepEqual(await evaluate("[innerWidth, innerHeight]"), [1280, 800]);
});

test("Chromium renders revisioned frames, accepts input and captures matching DOM, style and region data", async (t) => {
	const { url, run, human, state, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const initial = await until(state, (s) => !!s.frame);
	assert.ok(chunks(initial.frame!)[0]!.key, "a pane's video starts with a key frame");
	assert.equal(initial.tabs[0].title, "Browser test");
	const after = await state(initial.revision);
	assert.equal(Boolean(after.frame), after.revision !== initial.revision);
	assert.match(String((await run({ action: "read" })).result), /Start/);
	await run({ action: "mouse", event: "click", x: 20, y: 20 });
	assert.equal(await evaluate("document.querySelector('#button').textContent"), "Done");
	await run({ action: "fill", selector: "#text", text: "abc" });
	await run({ action: "key", key: "ArrowLeft" });
	await run({ action: "type", text: "!" });
	assert.equal(await evaluate("document.querySelector('#text').value"), "ab!c");
	await run({ action: "resize", width: 375, height: 720 });
	assert.deepEqual(await evaluate("Promise.resolve([innerWidth,innerHeight])"), [375, 720]);
	await run({ action: "scroll", dx: 0, dy: 200 });
	await until(state, (s) => s.revision > initial.revision && s.scroll?.y === 200);
	await evaluate("scrollTo(0,0)");
	await until(state, (s) => s.scroll?.y === 0);
	assert.match((await run({ action: "screenshot" })).screenshot!, /^\/9j\//);
	const { annotation } = await human({ action: "annotate", x: 20, y: 20 });
	assert.match(annotation!.element!, /#button/);
	assert.equal(annotation!.styles!.color, "rgb(10, 20, 30)");
	assert.equal(annotation!.region.width, 100);
	assert.deepEqual(annotation!.viewport, { width: 375, height: 720 });
	assert.match(annotation!.screenshot, /^\/9j\//);
	const region = { x: 11, y: 15, width: 104, height: 67 };
	assert.deepEqual((await human({ action: "annotate", ...region })).annotation!.region, region);
});

test("a key Chromium doesn't know types its character or does nothing, tells only Pi, and holds no modifier down", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await run({ action: "fill", selector: "#text", text: "" });
	await human({ action: "key", key: "«" });
	for (const key of ["Alt+«", "Control+Shift+ö", "F13"]) {
		await human({ action: "key", key });
		await human({ action: "type", text: "a" });
	}
	await assert.rejects(run({ action: "key", key: "Alt+Entr" }), /Unknown key: "Entr"/);
	await human({ action: "type", text: "b@€{é" });
	assert.equal(await evaluate("document.querySelector('#text').value"), "«aaab@€{é");
});

test("a Mac's shortcuts edit as on a Mac, whatever Chromium runs on, and hold no modifier down", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const lines = "document.querySelector('#lines')";
	// The text before and after `keys`, with `|` for the caret, or at both ends of the selection.
	const edit = async (text: string, ...keys: string[]) => {
		const start = text.indexOf("|");
		const end = Math.max(start, text.lastIndexOf("|") - 1);
		const value = JSON.stringify(text.replaceAll("|", ""));
		await evaluate(`${lines}.focus(); ${lines}.value = ${value}; ${lines}.setSelectionRange(${start}, ${end})`);
		for (const key of keys) await human({ action: "key", key });
		const marked = "start === end ? [0, start] : [0, start, end]";
		return evaluate(
			`(({ value, selectionStart: start, selectionEnd: end }) => (${marked}).map((at, i, all) => value.slice(at, all[i + 1])).join("|"))(${lines})`,
		);
	};
	const text = "one\ntwo th|ree four\nfive";
	for (const [key, expected] of Object.entries({
		"Command+a": "|one\ntwo three four\nfive|",
		"Command+ArrowLeft": "one\n|two three four\nfive",
		"Command+Shift+ArrowLeft": "one\n|two th|ree four\nfive",
		"Command+ArrowRight": "one\ntwo three four|\nfive",
		"Command+Shift+ArrowRight": "one\ntwo th|ree four|\nfive",
		"Command+ArrowUp": "|one\ntwo three four\nfive",
		"Command+Shift+ArrowUp": "|one\ntwo th|ree four\nfive",
		"Command+ArrowDown": "one\ntwo three four\nfive|",
		"Command+Shift+ArrowDown": "one\ntwo th|ree four\nfive|",
		"Option+ArrowLeft": "one\ntwo |three four\nfive",
		"Option+Shift+ArrowLeft": "one\ntwo |th|ree four\nfive",
		"Option+Backspace": "one\ntwo |ree four\nfive",
		"Option+Shift+Backspace": "one\ntwo |ree four\nfive",
		"Command+Backspace": "one\n|ree four\nfive",
		"Command+Shift+Backspace": "one\n|ree four\nfive",
	}))
		assert.equal(await edit(text, key), expected, key);
	// Unlike Shift+Home and Backspace, which would move the selection's end first.
	assert.equal(await edit("one\ntwo |three| four", "Command+Backspace"), "one\ntwo | four");
	assert.equal(await edit(text, "Command+a", "Command+Backspace"), "|");
	assert.equal(await edit("one |two|", "Command+x"), "one |");
	assert.equal(await edit("one |two|", "Command+x", "Command+z"), "one |two|");
	assert.equal(await edit("one |two|", "Command+x", "Command+z", "Command+Shift+z"), "one |");
	await human({ action: "type", text: "a" });
	assert.equal(await evaluate(`${lines}.value`), "one a");
});

test("a person's copy and cut answer what the page copied, and only that", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const press = async (key: string) => (await human({ action: "key", key })).copied;
	const show = (html: string, script: string) =>
		evaluate(`document.body.innerHTML = ${JSON.stringify(html)}; ${script}; undefined`);
	const field = "document.querySelector('textarea')";

	await show("<textarea>one two</textarea>", `${field}.focus(); ${field}.setSelectionRange(0, 0)`);
	assert.equal(await press("Command+c"), undefined, "nothing selected");
	await human({ action: "key", key: "Command+Shift+ArrowRight" });
	assert.equal(await press("Command+c"), "one two");
	assert.equal(await press("Control+c"), "one two");
	assert.equal((await run({ action: "key", key: "Control+c" })).copied, undefined, "Pi's copy is nobody's");
	assert.equal(await press("Command+x"), "one two");
	assert.equal(await evaluate(`${field}.value`), "");
	assert.equal(await press("Command+x"), undefined, "what was copied before");
	await evaluate("navigator.clipboard.writeText('the page wrote this').catch(() => {})");
	assert.equal(await press("Command+c"), undefined, "what the page writes by itself");

	const select = "getSelection().selectAllChildren(document.querySelector('p'))";
	await show("<p>some <b>text</b></p>", select);
	assert.equal(await press("Command+x"), undefined, "nothing to cut");
	assert.equal(await press("Command+c"), "some text");
	await show("<p contenteditable>some <b>text</b></p>", `document.querySelector('p').focus(); ${select}`);
	assert.equal(await press("Command+x"), "some text");
	const own = "e.preventDefault(); e.stopPropagation(); e.clipboardData.setData('text/plain', 'made by the page')";
	await show("<p>some text</p>", `document.querySelector('p').addEventListener('copy', (e) => { ${own} }); ${select}`);
	assert.equal(await press("Command+c"), "made by the page");

	const shadow = "document.querySelector('div').attachShadow({ mode: 'open' })";
	await show("<div></div>", `${shadow}.innerHTML = '<iframe srcdoc="<textarea>framed</textarea>">'`);
	await evaluate(`new Promise((done) => {
		const frame = document.querySelector('div').shadowRoot.querySelector('iframe');
		frame.onload = () => { frame.contentDocument.querySelector('textarea').select(); done(); };
	})`);
	assert.equal(await press("Command+c"), "framed");
});

test("a paste is one step for the page and its undo, and the page may take it itself", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const show = (html: string, script = "") =>
		evaluate(`document.body.innerHTML = ${JSON.stringify(html)}; heard = [];
			target = document.querySelector("#here"); target.focus(); ${script}; undefined`);
	const paste = (text: string) => human({ action: "paste", text });
	const undo = () => human({ action: "key", key: "Command+z" });
	const value = () => evaluate("target.value ?? target.innerHTML");
	await evaluate(`for (const type of ["paste", "beforeinput", "input"])
		addEventListener(type, (e) => heard.push(e.inputType ?? e.clipboardData.getData("text/plain")))`);
	const text = "é 👩‍💻 <b>&amp;\r\n  two  \n\nend";
	const kept = text.replace("\r", "");

	await show("<textarea id=here>old</textarea>", "target.select()");
	await paste(text);
	await human({ action: "type", text: "!" });
	assert.equal(await value(), `${kept}!`);
	assert.deepEqual(await evaluate("heard.slice(0, 3)"), [text, "insertFromPaste", "insertFromPaste"]);
	await undo();
	await undo();
	assert.equal(await value(), "old");

	await show('<form onsubmit="heard.push(0); return false"><input id=here></form>');
	await paste("one\ntwo\n");
	assert.equal(await value(), "one two");
	assert.equal(await evaluate("heard.length"), 3, "nothing submitted");
	await show("<textarea id=here>|</textarea>", "target.setSelectionRange(0, 0)");
	await paste("a line\n");
	await human({ action: "type", text: "next" });
	assert.equal(await value(), "a line\nnext|");
	await show("<textarea id=here maxlength=5>ab</textarea>", "target.setSelectionRange(2, 2)");
	await paste("cdefgh");
	assert.equal(await value(), "abcde");
	await show("<textarea id=here readonly>ab</textarea>");
	await paste("c");
	assert.equal(await value(), "ab");

	await show("<div id=here contenteditable><p>old</p></div>", "getSelection().selectAllChildren(target)");
	await paste("a <b>\n  c\n\nd");
	assert.equal(await evaluate("target.innerText.replaceAll('\\u00a0', ' ').replace(/\\n+/g, '\\n')"), "a <b>\n  c\nd");
	assert.equal(await evaluate("heard.length"), 3);
	await undo();
	assert.equal(await value(), "<p>old</p>");

	await show("<ul><li><div id=here contenteditable></div></li></ul>");
	await paste("a\nb");
	assert.equal(await value(), "<div>a</div><div>b</div>", "no block from outside the field");

	for (const type of ["paste", "beforeinput"]) {
		await show("<textarea id=here></textarea>", `target.addEventListener("${type}", (e) => e.preventDefault())`);
		await paste("cancelled");
		assert.equal(await value(), "", type);
	}
	// A code spread over boxes: the page moves the focus and the text itself.
	await show(
		"<input id=here maxlength=1><input maxlength=1>",
		`target.addEventListener("paste", (e) => {
		e.preventDefault();
		[...e.clipboardData.getData("text")].forEach((c, i) => { document.querySelectorAll("input")[i].value = c; });
	})`,
	);
	await paste("42");
	assert.equal(await evaluate("[...document.querySelectorAll('input')].map((i) => i.value).join()"), "4,2");

	await show('<iframe id=here srcdoc="<textarea></textarea>"></iframe>');
	await evaluate("new Promise((done) => { target.onload = done; })");
	await evaluate("target.contentDocument.querySelector('textarea').focus()");
	await paste(text);
	assert.equal(await evaluate("target.contentDocument.querySelector('textarea').value"), kept);

	await show("<textarea id=here></textarea>");
	const long = "Zeile mit Text äöü 😀 und mehr davon.\n".repeat(2600);
	const started = performance.now();
	await paste(long);
	t.diagnostic(`${long.length} characters: ${Math.round(performance.now() - started)} ms`);
	assert.equal(await evaluate("target.value.length"), long.length);
	assert.equal(await evaluate("heard.length"), 3, "one insertion");
	await undo();
	assert.equal(await value(), "");
});

test("two people's keys take turns: each gets their own copy, and no shortcut swallows another's letter", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await evaluate(`target = document.querySelector("#lines"); target.focus();
		for (const type of ["copy", "cut"]) target.addEventListener(type, (e) => {
			e.preventDefault();
			e.clipboardData.setData("text/plain", type);
		}); undefined`);
	for (let round = 0; round < 10; round++) {
		const press = async (key: string) => (await human({ action: "key", key })).copied;
		const both = await Promise.all([press("Control+c"), press("Control+x"), run({ action: "type", text: "w" })]);
		assert.deepEqual(both.slice(0, 2), ["copy", "cut"]);
		await Promise.all([press("Control+ArrowLeft"), human({ action: "type", text: "w" })]);
	}
	assert.equal(await evaluate("target.value"), "w".repeat(20));
});

test("Pi's long typing and its wait for an element let a person's keys in between", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const missing = assert.rejects(run({ action: "click", selector: "#missing" }), /paused/);
	await evaluate("document.querySelector('#lines').focus()");
	const typing = run({ action: "type", text: "a".repeat(2000) });
	await human({ action: "type", text: "B" });
	assert.ok(Number(await evaluate("document.querySelector('#lines').value.length")) < 1000);
	await typing;
	assert.match(String(await evaluate("document.querySelector('#lines').value")), /^a+Ba+$/);
	await human({ action: "pause" });
	await missing;
});

test("while a page is being left, others' keys go on, and a copy that can't be read is refused", async (t) => {
	const { url, run, human, evaluate, slow } = await fixture(t);
	await run({ action: "navigate", url });
	await evaluate("document.body.innerHTML = '<a href=/slow>Slow</a>'; undefined");
	const settled: string[] = [];
	const note = (name: string, command: Promise<unknown>) => command.finally(() => settled.push(name));
	const click = note("click", run({ action: "click", selector: "a" }));
	await slow;
	const copy = assert.rejects(note("copy", human({ action: "key", key: "Control+c" })), /isn't answering/);
	await note("key", human({ action: "key", key: "ArrowDown" }));
	await copy;
	assert.deepEqual(settled, ["copy", "key"]);
	assert.equal(new URL(String(((await click) as Reply).result)).pathname, "/slow", "the click answers from there");
});

test("a copy or paste is only for the page in the picture the person saw", async (t) => {
	const { url, run, human, state, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	let newest = 0;
	const seen = async () => {
		// The newest picture there will be, as nothing moves.
		for (let still = 0; still < 10; still++) {
			const { frame, revision } = await state();
			if (!frame || revision > newest) still = 0;
			newest = Math.max(newest, revision);
			await delay(50);
		}
		return { tab: (await state()).active, revision: newest };
	};
	type Seen = Awaited<ReturnType<typeof seen>>;
	let field = "document.querySelector('#text')";
	const both = async (at: Seen) => {
		await evaluate(`${field}.value = "mine"; ${field}.focus(); ${field}.select()`);
		const { copied } = await human({ action: "key", key: "Control+c", ...at });
		await human({ action: "paste", text: "pasted", ...at });
		return [copied, await evaluate(`${field}.value`)];
	};
	const refused = async (at: Seen) => {
		await evaluate(`${field}.value = "kept"; ${field}.focus(); ${field}.select()`);
		const changed = /page changed just before/;
		await assert.rejects(human({ action: "paste", text: "pasted", ...at }), changed);
		await assert.rejects(human({ action: "key", key: "Control+x", ...at }), changed);
		assert.equal(await evaluate(`${field}.value`), "kept");
	};
	let at = await seen();
	await evaluate("history.pushState(null, '', '/moved')");
	assert.deepEqual(await both(at), ["mine", "pasted"], "still the same page");
	await human({ action: "reload" });
	await refused(at);
	at = await seen();
	assert.deepEqual(await both(at), ["mine", "pasted"]);

	// Nobody watches while the page changes.
	await human({ action: "pause" });
	await human({ action: "resume" });
	await human({ action: "reload" });
	await refused(at);

	at = await seen();
	const inside = "document.querySelector('iframe').contentDocument";
	await evaluate(`new Promise((done) => {
		const frame = document.createElement("iframe");
		frame.src = "/?inside";
		frame.onload = done;
		document.body.prepend(frame);
	}).then(() => {})`);
	assert.deepEqual(await both(at), ["mine", "pasted"], "a frame beside the field");
	field = `${inside}.querySelector("#text")`;
	await refused(at);
	at = await seen();
	assert.deepEqual(await both(at), ["mine", "pasted"], "in the frame");
	await evaluate(`new Promise((done) => {
		const frame = document.querySelector("iframe");
		frame.onload = done;
		frame.contentWindow.location.reload();
	}).then(() => {})`);
	await refused(at);

	field = "document.querySelector('#text')";
});

test("what a person does goes to the tab they saw, also once another is active", async (t) => {
	const { url, run, human, state, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const { active: tab, revision } = await until(state, (s) => !!s.frame);
	const field = "document.querySelector('#text')";
	await evaluate(`buttons = []; addEventListener("mouseup", (e) => buttons.push(e.buttons)); ${field}.focus()`);
	await human({ action: "mouse", event: "down", x: 300, y: 300, tab });
	await evaluate(`${field}.focus()`);
	await run({ action: "new", url });
	await evaluate(`${field}.focus()`);
	await human({ action: "type", text: "typed ", tab });
	await human({ action: "paste", text: "pasted", tab, revision });
	await human({ action: "mouse", event: "up", x: 300, y: 300, tab });
	assert.equal(await evaluate(`${field}.value`), "");
	await human({ action: "switch", tab });
	assert.deepEqual(await evaluate(`[${field}.value, buttons]`), ["typed pasted", [0]]);
	await human({ action: "close", tab });
	await assert.rejects(human({ action: "type", text: "lost", tab }), /This tab is closed/);
	assert.deepEqual(await human({ action: "mouse", event: "up", x: 300, y: 300, tab }), {});
});

test("Pi's click that can't act in its turn does nothing later, when a person has typed", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await evaluate(`document.body.innerHTML = '<form><input id=draft><button>Send</button></form>' +
			'<div id=cover style="position:fixed;inset:0"></div>';
		sent = []; draft.focus();
		document.forms[0].onsubmit = (e) => { e.preventDefault(); sent.push(draft.value); }; undefined`);
	const click = assert.rejects(run({ action: "click", selector: "button" }), /Timeout/);
	await delay(300);
	await human({ action: "type", text: "draft" });
	await evaluate("cover.remove()");
	await click;
	await delay(1000);
	assert.deepEqual(await evaluate("[draft.value, sent]"), ["draft", []]);
});

test("Pi waits for an element without touching the page, and takes the one that is there in the end", async (t) => {
	const { url, run, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await evaluate(`document.body.innerHTML = '<button disabled>Go</button><input readonly>';
		heard = [];
		for (const type of ["pointermove", "mouseover", "mouseenter", "focusin", "click"])
			addEventListener(type, (e) => heard.push(type), true);
		undefined`);
	const click = run({ action: "click", selector: "button" });
	const fill = run({ action: "fill", selector: "input", text: "filled" });
	await delay(500);
	assert.deepEqual(await evaluate("heard"), []);
	await evaluate("document.body.innerHTML = '<button>Go</button><input>'; undefined");
	await Promise.all([click, fill]);
	assert.equal(await evaluate("heard.includes('click') && document.querySelector('input').value"), "filled");
});

test("a person's copy and cut stay out of the clipboard Pi and other conversations share", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const pasted = async () => {
		await evaluate("document.body.innerHTML = '<textarea></textarea>'; document.querySelector('textarea').focus()");
		await run({ action: "key", key: "ControlOrMeta+v" });
		return evaluate("document.querySelector('textarea').value");
	};
	await evaluate("document.body.innerHTML = '<input value=shared>'; document.querySelector('input').select()");
	await run({ action: "key", key: "ControlOrMeta+c" });
	assert.equal(await pasted(), "shared", "Pi's own copy");

	const set = "e.preventDefault(); e.clipboardData.setData('text/plain', 'private')";
	const file = 'e.clipboardData.items.add(new File(["private"], "a.txt", { type: "text/plain" }))';
	const down = true;
	// Who listens, whether on the way down to the field, and what it does.
	const pages: [string, string, boolean, string][] = [
		["the page leaves it to Chromium", "field", !down, ""],
		["the page sets it", "field", !down, set],
		["the page adds a file", "field", !down, `${set}; ${file}`],
		["the field stops it", "field", !down, `e.stopPropagation(); ${set}`],
		["the field stops it at once", "field", !down, `e.stopImmediatePropagation(); ${set}`],
		["an editor around it stops it first", "document.body", down, `e.stopPropagation(); ${set}`],
		["an editor around it stops it at once", "document.body", down, `e.stopImmediatePropagation(); ${set}`],
		["an editor around it stops it, and no more", "document.body", down, "e.stopPropagation()"],
		["the window stops it first", "window", down, `e.stopPropagation(); ${set}`],
		["the window stops it the old way", "window", down, `e.cancelBubble = true; ${set}`],
		["the window stops it at once", "window", down, `e.stopImmediatePropagation(); ${set}`],
		["a closed shadow root stops it", "root", !down, `e.stopPropagation(); ${set}`],
	];
	for (const [name, listener, capture, script] of pages) {
		for (const key of ["Command+c", "Command+x"]) {
			await evaluate(`document.body.innerHTML = "<div></div>"; heard = [];
				root = document.querySelector("div");
				if (${listener === "root"}) root = root.attachShadow({ mode: "closed" });
				root.innerHTML = "<input value=private>";
				field = root.querySelector("input"); field.select();
				field.oninput = (e) => heard.push(e.inputType);
				window.listening?.abort(); listening = new AbortController();
				for (const type of ["copy", "cut"]) ${listener}.addEventListener(type, (e) => {
					heard.push(type);
					${script};
				}, { capture: ${capture}, signal: listening.signal });
				undefined`);
			const type = key === "Command+c" ? "copy" : "cut";
			assert.equal((await human({ action: "key", key })).copied, "private", name);
			const cut = type === "cut" && !script.includes(set);
			assert.equal(await evaluate("field.value"), cut ? "" : "private", name);
			assert.deepEqual(await evaluate("heard"), cut ? [type, "deleteByCut"] : [type], name);
			if (cut) {
				await human({ action: "key", key: "Command+z" });
				assert.equal(await evaluate("field.value"), "private", "undone in one step");
			}
			await evaluate("listening.abort()");
			assert.equal(await pasted(), "shared", `${name}, ${key}`);
		}
	}
	const own = "/native code/.test(Event.prototype.stopPropagation + Event.prototype.stopImmediatePropagation)";
	assert.equal(await evaluate(own), true, "the page has its own events back");
});

test("the other keys that copy and cut answer their text too", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await run({ action: "fill", selector: "#text", text: "text" });
	await evaluate("document.querySelector('#text').select()");
	assert.equal((await human({ action: "key", key: "Control+Insert" })).copied, "text");
	assert.equal((await human({ action: "key", key: "Shift+Delete" })).copied, "text");
	assert.equal(await evaluate("document.querySelector('#text').value"), "");
});

test("a paste keeps its spaces and ends on a new line where line breaks are text", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const hosts = {
		"plain text only": "contenteditable=plaintext-only",
		"pre-wrap": 'contenteditable style="white-space: pre-wrap"',
		pre: 'contenteditable style="white-space: pre"',
	};
	for (const [name, attributes] of Object.entries(hosts)) {
		await evaluate(`document.body.innerHTML = '<div id=here ${attributes}></div>'; here.focus()`);
		await human({ action: "paste", text: "a\n  b  c\n" });
		await human({ action: "type", text: "!" });
		assert.equal(await evaluate("here.textContent"), "a\n  b  c\n!", name);
		await human({ action: "key", key: "Control+a" });
		await human({ action: "type", text: "XY" });
		await human({ action: "key", key: "ArrowLeft" });
		await human({ action: "paste", text: "a\n" });
		await human({ action: "type", text: "!" });
		assert.equal(await evaluate("here.textContent"), "Xa\n!Y", `${name}, in the middle`);
	}
});

test("a page that wants trusted HTML gets a paste in one step, line by line only where it lets nobody make any", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	const text = "one\ntwo\nthree";
	for (const [path, events] of [
		["trusted", [text]],
		["strict", ["one", null, "two", null, "three"]],
	] as const) {
		await run({ action: "navigate", url: `${url}${path}` });
		await evaluate(`heard = []; addEventListener("input", (e) => heard.push([e.inputType, e.data]));
			target = document.querySelector("#lines"); target.focus()`);
		await human({ action: "paste", text });
		assert.equal(await evaluate("target.value"), text, path);
		assert.deepEqual(
			await evaluate("heard"),
			events.map((data) => ["insertFromPaste", data]),
			path,
		);
		await human({ action: "key", key: "Command+z" });
		assert.equal(await evaluate("target.value"), "", path);
	}
});

test("a pasted picture is a file in the page's paste event", async (t) => {
	const { url, run, human, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await evaluate(`addEventListener("paste", (e) => { pasted = e.clipboardData.files; }); undefined`);
	const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255]);
	await human({ action: "paste", picture: { type: "image/png", bytes } });
	assert.deepEqual(
		await evaluate("pasted[0].bytes().then((bytes) => [pasted.length, pasted[0].name, pasted[0].type, ...bytes])"),
		[1, "image.png", "image/png", ...bytes],
	);
});

test("project authentication persists, tabs are conversation-scoped and other profiles stay isolated", async (t) => {
	const { url, engine, state, run, evaluate } = await fixture(t);
	await run({ action: "new", url });
	const first = await state();
	assert.equal(first.tabs.length, 1);
	await evaluate('document.cookie="test=one; max-age=600"');
	await run({ action: "new", url: `${url}two` });
	assert.equal((await state()).tabs.length, 2);
	await run({ action: "switch", tab: first.active });
	assert.equal(await evaluate("location.href"), url);
	const other = { conversation: "other" };
	await run({ action: "navigate", url }, other);
	await assert.rejects(run({ action: "switch", tab: first.active }, other), /not found/);
	assert.equal((await run({ action: "evaluate", script: "document.cookie" }, other)).result, "test=one");
	await run({ action: "close", tab: first.active });
	assert.equal(await evaluate("location.pathname"), "/two");
	await engine.close();
	await run({ action: "navigate", url });
	assert.equal(await evaluate("document.cookie"), "test=one");
	const different = { project: "other" };
	await run({ action: "navigate", url }, different);
	assert.equal((await run({ action: "evaluate", script: "document.cookie" }, different)).result, "");
	await assert.rejects(run({ action: "navigate", url: "file:///etc/hosts" }), /HTTP/);
});

test("the owner and an agent use one page at the same time", async (t) => {
	const { url, run, human, state, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const pending = run({ action: "evaluate", script: "new Promise(done => setTimeout(() => done('kept'), 400))" });
	await until(state, (s) => s.control === "agent");
	await human({ action: "mouse", event: "click", x: 20, y: 20 });
	assert.equal((await pending).result, "kept");
	assert.equal((await state()).control, "idle");
	assert.equal(await evaluate("document.querySelector('#button').textContent"), "Done");
});

test("a pane gets every chunk once, in order from a key frame, even while the page is busy", async (t) => {
	const { url, run, human } = await fixture(t);
	await run({ action: "navigate", url });
	const watch = async (viewer: string, since?: number) => (await human({ action: "state", viewer, since })).state!;
	let shown = await watch("a");
	while (!shown.frame) shown = await watch("a");
	const first = chunks(shown.frame!);
	assert.ok(first[0]!.key);
	const sent = first.map((chunk) => chunk.seq);
	const joined = await (async () => {
		for (;;) {
			const { frame } = await watch("b");
			if (frame) return chunks(frame);
		}
	})();
	assert.ok(joined[0]!.key, "another pane starts at a key frame of its own");
	const moving = human({
		action: "evaluate",
		script:
			"for (let i = 1; i < 8; i++) setTimeout(() => (document.body.style.background = 'hsl(' + i * 40 + ' 80% 50%)'), i * 45)",
	});
	// Three requests at once, as a pane's lanes ask: what each gets, none gets again.
	for (let round = 0; round < 6; round++) {
		const answers = await Promise.all([1, 2, 3].map(() => watch("a", shown.revision)));
		for (const answer of answers) if (answer.frame) sent.push(...chunks(answer.frame).map((chunk) => chunk.seq));
	}
	await moving;
	assert.equal(new Set(sent).size, sent.length, "no chunk twice");
	assert.ok(sent.length > first.length, "the moving page sent more");
	const busy = human({
		action: "evaluate",
		script: "(() => { const end = Date.now() + 1500; while (Date.now() < end); })()",
	});
	const asked = performance.now();
	await watch("a", shown.revision);
	assert.ok(performance.now() - asked < 1000, "the page's own work holds no answer up");
	await busy;
});

test("a moving page streams as video, and once it is still a sharp key frame follows, then nothing more", async (t) => {
	const { url, run, human } = await fixture(t);
	await run({ action: "navigate", url });
	const watch = async () => (await human({ action: "state", viewer: "a", since: 1 })).state!;
	const settled = async () => {
		const seen: ReturnType<typeof chunks> = [];
		for (let quiet = 0; quiet < 6; ) {
			const { frame } = await watch();
			if (frame) seen.push(...chunks(frame));
			quiet = frame ? 0 : quiet + 1;
		}
		return seen;
	};
	await settled();
	await human({
		action: "evaluate",
		script:
			"for (let i = 1; i < 12; i++) setTimeout(() => (document.body.style.background = 'hsl(' + i * 30 + ' 80% 50%)'), i * 40)",
	});
	const moved = await settled();
	assert.ok(moved.filter((chunk) => !chunk.key).length > 3, JSON.stringify(moved));
	assert.ok(moved.at(-1)!.key, "the still picture comes as a key frame");
	assert.deepEqual(await settled(), []);
	// One change alone comes sharp too.
	await human({ action: "evaluate", script: "document.querySelector('#button').textContent = 'Changed'" });
	assert.ok((await settled()).at(-1)!.key);
});

test("a pause blocks all project agents, interrupts pending actions and discards private diagnostics on resume", async (t) => {
	const { url, run, human, state, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	const pending = assert.rejects(run({ action: "click", selector: "#missing" }), /paused/);
	await until(state, (s) => s.control === "agent");
	await human({ action: "pause" });
	await pending;
	assert.equal((await state()).control, "paused");
	await assert.rejects(run({ action: "resume" }), /people/);
	await assert.rejects(run({ action: "screenshot" }), /paused/);
	await assert.rejects(run({ action: "read" }, { conversation: "other" }), /paused/);
	await human({ action: "evaluate", script: `console.error('private'); fetch('/private').then(r=>r.text())` });
	for (const panel of ["console", "errors", "network"] as const) {
		assert.match(String((await human({ action: "diagnostics", panel })).result), /private/);
	}
	await human({ action: "resume" });
	assert.equal((await state()).control, "idle");
	for (const panel of ["console", "errors", "network"] as const) {
		assert.doesNotMatch(String((await run({ action: "diagnostics", panel })).result), /private/);
	}
	assert.match(String((await run({ action: "diagnostics", panel: "network" })).result), /GET 200 document/);
	assert.match(String((await run({ action: "diagnostics", panel: "console" })).result), /loaded/);
	assert.equal(await evaluate("performance.getEntriesByType('resource').some(r=>r.name.endsWith('private'))"), false);
});

test("uploads and downloads are regular project files only, with no overwrite or symlink escape", async (t) => {
	const { url, root, folder, run, evaluate } = await fixture(t);
	await run({ action: "navigate", url });
	await writeFile(join(folder, "in.txt"), "from project");
	await writeFile(join(root, "out.txt"), "outside");
	await symlink(root, join(folder, "link"), "junction");
	const upload = (path: string) => run({ action: "upload", selector: "#file", path });
	const download = (path: string) => run({ action: "download", selector: "a", path });
	await assert.rejects(upload("link/out.txt"), /inside the project/);
	await assert.rejects(download("../bad.txt"), /inside the project/);
	await assert.rejects(download("link/bad.txt"), /inside the project/);
	await upload("in.txt");
	assert.equal(await evaluate("document.querySelector('#file').files[0].text()"), "from project");
	await download("out.txt");
	assert.equal(await readFile(join(folder, "out.txt"), "utf8"), "from Chromium");
	await assert.rejects(download("in.txt"), /EEXIST/);
	assert.equal(await readFile(join(folder, "in.txt"), "utf8"), "from project");
});

test("pane polling does not keep an idle profile alive or end a pause", async (t) => {
	const { url, state, human, run } = await fixture(t, 2000);
	await human({ action: "navigate", url });
	await human({ action: "pause" });
	assert.equal((await state()).tabs.length, 1);
	const closed = await until(state, (s) => s.tabs.length === 0);
	assert.equal(closed.control, "paused");
	await assert.rejects(run({ action: "new" }), /paused/);
	await human({ action: "resume" });
	await run({ action: "new" });
	// The tab that was open comes back beside the new one.
	assert.deepEqual(
		(await state()).tabs.map((tab) => tab.url),
		[url, "about:blank"],
	);
});
