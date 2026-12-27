import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { BrowserEngine } from "../engine.ts";
import type { Command } from "../protocol.ts";

const passkey = (more = "") =>
	`navigator.credentials.get({ ${more} publicKey: { challenge: new Uint8Array(32), timeout: 600000 } })`;
const said = (promise: string) =>
	`window.said = "waiting"; ${promise}.then(() => said = "ok", (error) => said = error.name);`;
const page = (body = "", script = "") => `<!doctype html><title>Page</title>
	<style>body{margin:0;height:2000px}button,input,iframe{display:block;height:40px;width:200px;margin:0}</style>
	<button id="button">Go</button><input id="field" type="password">${body}
	<script>window.got = []; for (const name of ["pointerdown", "click", "keydown"])
		addEventListener(name, (event) => got.push(name), true); ${script}</script>`;
const pages: Record<string, string> = {
	"/passkey": page("", said(passkey())),
	"/conditional": page("", said(passkey("mediation: 'conditional',"))),
	"/create": page("", said("navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32) } })")),
	"/share": page("", said("navigator.mediaDevices.getDisplayMedia({ video: true })")),
	"/app": page("", `setTimeout(() => { location.href = "msteams:/l/x" }, 50)`),
	"/link": page(
		`<a id="link" href="zoommtg:x">App</a>`,
		`setTimeout(() => document.querySelector("#link").click(), 50)`,
	),
	// Two that still ask: an app in a frame's address, and a site's user name and password.
	"/frame": page(`<iframe src="slack:x"></iframe>`),
	"/deaf": page(
		"",
		`for (const name of ["pointerdown", "mousedown", "mouseup", "click", "keydown", "keyup"])
		addEventListener(name, (event) => event.stopImmediatePropagation(), true)`,
	),
	"/first": page(
		`<form id="form" action="/second" method="post"><input id="mail" name="mail" autocomplete="username webauthn"></form>`,
		`const pending = new AbortController(); ${passkey("mediation: 'conditional', signal: pending.signal,")}.catch(() => {});
		document.querySelector("#form").addEventListener("submit", () => pending.abort("AbortFromContinueButtonClick"));`,
	),
	"/second": page("", said(passkey())),
};

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-"));
	const engine = new BrowserEngine(join(root, "profiles"), chromium);
	let port = 0;
	const server = createServer((request, response) => {
		request.resume();
		response.setHeader("content-type", "text/html");
		if (request.url === "/outer")
			return response.end(page(`<iframe id="inner" src="http://127.0.0.1:${port}/"></iframe>`));
		response.end(pages[request.url ?? ""] ?? page());
	});
	await new Promise<void>((done) => server.listen(0, done));
	port = (server.address() as { port: number }).port;
	t.after(async () => {
		await engine.close();
		server.closeAllConnections();
		server.close();
		await rm(root, { recursive: true, force: true });
	});
	const scope = { folder: root, conversation: "main", project: "project" };
	const run = (command: Command, agent = true) => engine.run({ ...scope, agent }, command);
	const evaluate = async (script: string) => (await run({ action: "evaluate", script })).result;
	const press = async (agent = true) => {
		await evaluate("got.length = 0");
		await run({ action: "mouse", event: "click", x: 50, y: 20 }, agent);
		await run({ action: "key", key: "Shift" }, agent);
		return evaluate("got.join()");
	};
	return { run, evaluate, press, url: `http://localhost:${port}` };
}

test("a page that would ask in a dialog nobody sees is told no, and its tab keeps taking input", async (t) => {
	const { run, evaluate, press, url } = await fixture(t);
	const answers = {
		"/passkey": "NotAllowedError",
		"/create": "NotAllowedError",
		"/share": "NotAllowedError",
		"/conditional": "waiting",
		"/app": undefined,
		"/link": undefined,
	};
	for (const [path, answer] of Object.entries(answers)) {
		await run({ action: "navigate", url: url + path });
		await delay(500);
		assert.equal(await press(), "pointerdown,click,keydown", path);
		if (answer) assert.equal(await evaluate("said"), answer, path);
	}
	assert.equal(await evaluate("[typeof PublicKeyCredential, typeof PaymentRequest].join()"), "undefined,undefined");
});

test("a sign-in in two steps, with a passkey asked for between and after, takes the password and the click", async (t) => {
	const { run, evaluate, url } = await fixture(t);
	const person = (command: Command) => run(command, false);
	for (const enter of [true, false]) {
		await run({ action: "navigate", url: `${url}/first` });
		await person({ action: "mouse", event: "click", x: 50, y: 100 });
		await person({ action: "type", text: "me@example.com" });
		if (enter) await person({ action: "key", key: "Enter" });
		else await evaluate("document.querySelector('#form').requestSubmit()");
		while ((await evaluate("location.pathname").catch(() => "")) !== "/second") await delay(20);
		await delay(500);
		await person({ action: "mouse", event: "click", x: 50, y: 60 });
		await person({ action: "paste", text: 'Dümmy "1"<&>\'\n' });
		// Pasted again over a selection, it replaces what was there.
		await person({ action: "key", key: "Command+a" });
		await person({ action: "paste", text: 'Dümmy "1"<&>\'\n' });
		assert.equal(await evaluate("document.querySelector('#field').value"), 'Dümmy "1"<&>\'');
		await evaluate("got.length = 0");
		await person({ action: "mouse", event: "down", x: 50, y: 20 });
		await person({ action: "mouse", event: "up", x: 50, y: 20 });
		assert.equal(await evaluate("got.join()"), "pointerdown,click");
	}
});

test("where Chrome still lets no input in, every tool says so, a paste adds nothing, and a reload helps", async (t) => {
	const { run, evaluate, press, url } = await fixture(t);
	const refused = /lets no input into this tab/;
	await run({ action: "navigate", url: `${url}/frame` });
	await delay(700);
	await run({ action: "fill", selector: "#field", text: "first" });
	for (const agent of [true, false]) {
		await assert.rejects(run({ action: "mouse", event: "click", x: 50, y: 20 }, agent), refused);
		await assert.rejects(run({ action: "key", key: "Backspace" }, agent), refused);
		await assert.rejects(run({ action: "type", text: "x" }, agent), refused);
		await assert.rejects(run({ action: "paste", text: "second" }, agent), refused);
	}
	await assert.rejects(run({ action: "click", selector: "#button" }), refused);
	assert.equal(await evaluate("document.querySelector('#field').value"), "first");
	// It stays through a page of the same site; the reload closes it.
	await run({ action: "navigate", url: `${url}/` });
	await assert.rejects(press(), refused);
	await run({ action: "reload" }, false);
	assert.equal(await evaluate("location.pathname"), "/");
	assert.equal(await press(), "pointerdown,click,keydown");
});

test("input that arrives is never called lost: in another site's frame, or where the page stops every event", async (t) => {
	const { run, press, url } = await fixture(t);
	await run({ action: "navigate", url: `${url}/outer` });
	await delay(300);
	await run({ action: "mouse", event: "click", x: 50, y: 100 });
	await run({ action: "key", key: "a" });
	await run({ action: "navigate", url: `${url}/deaf` });
	for (const agent of [true, false]) await press(agent);
	await run({ action: "click", selector: "#button" });
	await run({ action: "type", text: "abc" });
});
