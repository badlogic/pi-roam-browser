import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestServer,
	targetPath,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { chromium, type Page } from "playwright";
import { localServer, pluginRoot } from "./plugin-root.ts";

// Only the model is scripted. Its calls go through code mode, the session worker and the plugin's server facet.
async function session(server: TestServer, url: string) {
	const user = await owner(server, context);
	const by = { kind: "person", person: user.person } as const;
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const evaluate = callAnswer("codemode", {
		code: `return await tools.rolandkakonyi__browser__tools__evaluate({script:"fetch('/probe').then(r => r.ok)"})`,
	});
	const provider = await testModelProvider(
		server,
		{
			workspace: pi,
			by: user,
			script: [
				callAnswer("codemode", {
					code: `return await tools.rolandkakonyi__browser__tools__navigate({url:${JSON.stringify(url)}})`,
				}),
				"Navigation complete",
				evaluate,
				"First attempt complete",
				evaluate,
				"Second attempt complete",
				"Feedback received",
			],
		},
		context,
	);
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { workspace: project } = await makeWorkspace(
			things,
			Project,
			{ workspace: pi, name: "Test project", input: { folder: server.home, private: true }, by },
			ctx,
		);
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: project,
				name: "Test session",
				input: { shared: false, model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by,
			},
			ctx,
		);
		const { token } = await (await ctx.get(SignIns, {})).issue(
			{
				person: user.person,
				name: user.name,
				provider: "test",
				subject: user.person,
				label: "browser test",
				kind: "browser",
			},
			ctx,
		);
		return {
			token,
			path: targetPath([pi, project, workspace], { kind: "workspace", workspace }, { kind: "app", app: CodingApp }),
		};
	}, context);
}

async function ask(page: Page, message: string, reply: string) {
	await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page.getByText(reply, { exact: true }).waitFor();
}

async function waitForFit(page: Page) {
	await page.waitForFunction(() => {
		const image = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Browser page"]');
		const stage = image?.parentElement?.parentElement?.parentElement;
		return (
			stage &&
			image &&
			stage.clientWidth > 0 &&
			Math.abs(image.width - stage.clientWidth) <= 2 &&
			Math.abs(image.height - stage.clientHeight) <= 2
		);
	});
}

it("opens an agent-controlled browser beside chat, shares it, pauses Pi and stages page feedback", async (t) => {
	let probes = 0;
	const site = createServer((request, response) => {
		if (request.url === "/probe") {
			probes++;
			response.end("ok");
			return;
		}
		response.setHeader("Content-Type", "text/html");
		response.end(
			`<!doctype html><title>Fixture</title><a id="hero" style="position:fixed;inset:0;background:#0ae" href="/review">Review this</a>`,
		);
	});
	site.listen(0, "127.0.0.1");
	await once(site, "listening");
	t.after(() => site[Symbol.asyncDispose]());
	const address = site.address();
	assert(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}`;
	const server = await testServer(
		{ ...localServer, plugins: [await pluginRoot(t), TEST_MODEL_PROVIDER], idleMs: 60_000 },
		context,
	);
	try {
		const origin = `http://127.0.0.1:${server.port}`;
		await using browser = await chromium.launch({ channel: "chromium" });
		const { token, path } = await session(server, url);
		const page = await browser.newPage({
			viewport: { width: 1600, height: 1000 },
			storageState: {
				cookies: [],
				origins: [{ origin, localStorage: [{ name: SIGN_IN_STORAGE, value: token }] }],
			},
		});
		page.setDefaultTimeout(15_000);
		await page.goto(origin + path);

		await ask(page, "Open the fixture", "Navigation complete");
		await page.getByRole("tab", { name: "Browser" }).waitFor();
		const screen = page.getByRole("application", { name: "Interactive browser" });
		await waitForFit(page);
		const before = await screen.boundingBox();
		await page.setViewportSize({ width: 1920, height: 1100 });
		await waitForFit(page);
		const after = await screen.boundingBox();
		assert.notEqual(before?.height, after?.height);
		await screen.click();
		await page.locator(`input[aria-label="Address"][value="${url}/review"]`).waitFor();

		// Run the same script before and after Resume; the fixture records the real side effect.
		const resume = page.getByRole("button", { name: "Resume" });
		assert.equal(await resume.count(), 0);
		await page.getByRole("button", { name: "Pause Pi" }).click();
		await resume.waitFor();
		await ask(page, "Evaluate while paused", "First attempt complete");
		assert.equal(probes, 0);
		await resume.click();
		await resume.waitFor({ state: "hidden" });
		await ask(page, "Evaluate after resume", "Second attempt complete");
		assert.equal(probes, 1);

		await page.getByRole("button", { name: "Developer tools" }).click();
		await page.getByRole("button", { name: "Network", exact: true }).click();
		await page
			.locator("pre")
			.filter({ hasText: `${url}/probe` })
			.waitFor();
		await page.getByRole("button", { name: "Developer tools" }).click();
		const responsive = page.getByRole("button", { name: "Responsive mode" });
		await responsive.click();
		await waitForFit(page);
		await page.getByRole("button", { name: "Mobile", exact: true }).click();
		// The requested size is reported first. Wait for Chrome's actual video frame: some builds
		// clamp a narrow window to 392px, and that is the viewport the annotation should describe.
		await page.waitForFunction(() => {
			const frame = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Browser page"]');
			return (
				frame?.height === 844 &&
				(frame.width === 390 || frame.width === 392) &&
				document.querySelector('[aria-label="Responsive mode"]')?.textContent === `${frame.width} × 844`
			);
		});
		const width = Number((await responsive.innerText()).split(" × ")[0]);
		await responsive.click();
		await page.getByRole("button", { name: "Annotate" }).click();
		await screen.click();
		const comment = "Improve the hero contrast";
		const editor = page.getByRole("textbox", { name: "Comment", exact: true });
		await editor.fill(comment);
		await page.reload();
		await page.getByRole("button", { name: "Annotate" }).waitFor();
		assert.equal(await editor.inputValue(), comment);
		await page.getByRole("button", { name: "Save comment" }).click();
		const message = page.getByRole("textbox", { name: "Message to Pi", exact: true });
		await message.fill("Review this change");
		await page.reload();
		assert.equal(await message.inputValue(), "Review this change");
		const transcript = page.getByRole("region", { name: "Conversation" });
		assert.equal(await transcript.getByText(comment).count(), 0);
		await page.getByRole("button", { name: "Send to Pi" }).click();
		await transcript.getByText("Feedback received", { exact: true }).waitFor();
		const sent = transcript.getByRole("article", { name: "You" }).filter({ hasText: comment });
		assert.match(await sent.innerText(), /#hero/);
		assert.ok((await sent.innerText()).includes(`"width":${width},"height":844`));
		await sent.getByRole("button", { name: /browser-1\.jpg/ }).waitFor();
		await responsive.click();
		await page.getByRole("button", { name: "Fit pane" }).click();
		await responsive.click();
		await waitForFit(page);
		await page.goto("about:blank");
		assert.equal(server.errors.length, 0);
		assert.equal(server.pageErrors.length, 0);
	} finally {
		await server.close(context);
	}
});

it("types a German keyboard's characters, copies, cuts, pastes and undoes in the page, on a Mac and with AltGr", async (t) => {
	let value = "";
	const site = createServer(async (request, response) => {
		if (request.url === "/report") {
			value = await text(request);
			response.end();
			return;
		}
		response.setHeader("Content-Type", "text/html");
		response.end(`<!doctype html><meta charset="utf-8"><title>Fixture</title><textarea id="text" style="position:fixed;inset:0"></textarea>
<script>
let last = Promise.resolve();
text.oninput = () => { const { value } = text; last = last.then(() => fetch("/report", { method: "POST", body: value })); };
text.onpaste = async ({ clipboardData: { files: [file] } }) => {
	if (!file) return;
	const { width, height } = await createImageBitmap(file);
	text.value = file.type + " " + width + " × " + height + text.value;
	text.oninput();
};
</script>`);
	});
	site.listen(0, "127.0.0.1");
	await once(site, "listening");
	t.after(() => site[Symbol.asyncDispose]());
	const address = site.address();
	assert(address && typeof address !== "string");
	const server = await testServer(
		{ ...localServer, plugins: [await pluginRoot(t), TEST_MODEL_PROVIDER], idleMs: 60_000 },
		context,
	);
	try {
		const origin = `http://127.0.0.1:${server.port}`;
		await using browser = await chromium.launch({ channel: "chromium" });
		const { token, path } = await session(server, `http://127.0.0.1:${address.port}`);
		const storageState = {
			cookies: [],
			origins: [{ origin, localStorage: [{ name: SIGN_IN_STORAGE, value: token }] }],
		};
		const typed = async (page: Page, expected: string) => {
			for (let tries = 0; value !== expected; tries++) {
				const [is, not] = [value, expected].map((text) => `${text.length}: ${JSON.stringify(text.slice(-60))}`);
				assert.ok(tries < 100, `${is}, not ${not}`);
				await page.waitForTimeout(50);
			}
		};
		const alt = 1;
		const ctrl = 2;
		for (const [platform, held, reply] of [
			["MacIntel", alt, "Navigation complete"],
			["Win32", ctrl | alt, "First attempt complete"],
		] as const) {
			await using page = await browser.newPage({
				viewport: { width: 1600, height: 1000 },
				storageState,
				permissions: ["clipboard-read", "clipboard-write"],
			});
			page.setDefaultTimeout(15_000);
			await page.addInitScript((platform) => {
				Object.defineProperty(navigator, "platform", { get: () => platform });
			}, platform);
			await page.goto(origin + path);
			await ask(page, "Use the browser", reply); // which opens its pane
			let expected = "";
			await waitForFit(page);
			await page.getByRole("application", { name: "Interactive browser" }).click();
			// What the browser reports of a German keyboard: Playwright's own has a US layout.
			const keyboard = await page.context().newCDPSession(page);
			const key = async (key: string, modifiers = 0, text = key) => {
				const press = { key, modifiers, text, unmodifiedText: text };
				await keyboard.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...press });
				await keyboard.send("Input.dispatchKeyEvent", { type: "keyUp", key, modifiers });
			};
			for (const character of ["@", "€", "{", "«"]) await key(character, held);
			await key("Dead", 0, "");
			await keyboard.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
			await keyboard.send("Input.insertText", { text: "é" });
			await key("F13", 0, "");
			await key("ö", ctrl, "");
			await key("a");
			expected += "@€{«éa";
			await typed(page, expected);

			// What is copied or cut in the page is in this browser's clipboard, from where a paste takes it.
			const holds = async (text: string) => {
				for (let tries = 0; ; tries++) {
					const own = await page.evaluate(() => navigator.clipboard.readText());
					if (own === text) return;
					assert.ok(tries < 100, `the clipboard has ${JSON.stringify(own.slice(-60))}`);
					await page.waitForTimeout(20);
				}
			};
			await page.evaluate(() => navigator.clipboard.writeText("mine"));
			const shortcut = platform === "MacIntel" ? "Meta" : "Control";
			await page.keyboard.press(`${shortcut}+a`);
			await page.keyboard.press(`${shortcut}+c`);
			await holds(expected);
			await page.keyboard.press("End");
			await page.keyboard.press("Control+v"); // this Chromium pastes with Ctrl, whatever it says it runs on
			expected += expected;
			await typed(page, expected);
			// A long paste is one step, also for what is typed at once after it and for the undo.
			const long = "Zeile mit Text äöü 😀 und mehr davon.\n".repeat(2600);
			await page.evaluate((text) => navigator.clipboard.writeText(text), long);
			const started = performance.now();
			await page.keyboard.press("Control+v");
			await page.keyboard.press("!");
			await typed(page, `${expected}${long}!`);
			t.diagnostic(`${long.length} characters: ${Math.round(performance.now() - started)} ms`);
			await page.keyboard.press(`${shortcut}+z`);
			await page.keyboard.press(`${shortcut}+z`);
			await typed(page, expected);
			await page.keyboard.press(`${shortcut}+a`);
			await page.keyboard.press(`${shortcut}+x`);
			await typed(page, "");
			await holds(expected);
			// A picture over the limit arrives as a JPEG, before what is typed after it.
			await page.evaluate(async () => {
				const canvas = new OffscreenCanvas(1000, 700);
				const context = canvas.getContext("2d")!;
				const noise = context.createImageData(1000, 700);
				for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
				context.putImageData(noise, 0, 0);
				await navigator.clipboard.write([new ClipboardItem({ "image/png": await canvas.convertToBlob() })]);
			});
			await page.keyboard.press("Control+v");
			await page.keyboard.press("!");
			await typed(page, "image/jpeg 1000 × 700!");
			await page.keyboard.press(`${shortcut}+a`);
			await page.keyboard.press("Backspace");
			await typed(page, "");
			expected = "";
			assert.equal(await page.getByRole("alert").count(), 0);
		}
		assert.equal(server.errors.length, 0);
		assert.equal(server.pageErrors.length, 0);
	} finally {
		await server.close(context);
	}
});

it("on a phone, a swipe scrolls the page, a tap clicks and a pinch zooms, without selecting text", async (t) => {
	const reports: { y: number; selected: string; clicks: number }[] = [];
	const site = createServer((request, response) => {
		const { searchParams, pathname } = new URL(request.url!, "http://site");
		if (pathname === "/report") {
			reports.push(JSON.parse(searchParams.get("state")!));
			response.end();
			return;
		}
		response.setHeader("Content-Type", "text/html");
		response.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Fixture</title>
<body style="margin:0;font:20px sans-serif">${"<p>Some text to read on a long page.</p>".repeat(200)}
<script>
let clicks = 0;
const report = () => fetch("/report?state=" + encodeURIComponent(JSON.stringify({ y: scrollY, selected: String(getSelection()), clicks })));
addEventListener("scroll", report);
addEventListener("click", () => { clicks++; report(); });
document.addEventListener("selectionchange", report);
</script>`);
	});
	site.listen(0, "127.0.0.1");
	await once(site, "listening");
	t.after(() => site[Symbol.asyncDispose]());
	const address = site.address();
	assert(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}`;
	const server = await testServer(
		{ ...localServer, plugins: [await pluginRoot(t), TEST_MODEL_PROVIDER], idleMs: 60_000 },
		context,
	);
	try {
		const origin = `http://127.0.0.1:${server.port}`;
		await using browser = await chromium.launch({ channel: "chromium" });
		const { token, path } = await session(server, url);
		const page = await browser.newPage({
			viewport: { width: 412, height: 915 },
			hasTouch: true,
			isMobile: true,
			deviceScaleFactor: 2,
			storageState: {
				cookies: [],
				origins: [{ origin, localStorage: [{ name: SIGN_IN_STORAGE, value: token }] }],
			},
		});
		page.setDefaultTimeout(15_000);
		await page.goto(origin + path);
		await ask(page, "Open the fixture", "Navigation complete");
		await page.getByRole("tab", { name: "Browser" }).tap();
		const screen = page.getByRole("application", { name: "Interactive browser" });
		await waitForFit(page);
		const box = (await screen.boundingBox())!;
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const touches = await page.context().newCDPSession(page);
		const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...points: [number, number][]) =>
			touches.send("Input.dispatchTouchEvent", {
				type,
				touchPoints: points.map(([x, y], id) => ({ x, y, id })),
			});
		const until = async (what: string, done: () => boolean | Promise<boolean>) => {
			for (let tries = 0; !(await done()); tries++) {
				assert.ok(tries < 100, `${what}: ${JSON.stringify(reports.at(-1))}`);
				await page.waitForTimeout(50);
			}
		};

		await touch("touchStart", [x, y + 150]);
		for (let moved = 15; moved <= 300; moved += 15) {
			await touch("touchMove", [x, y + 150 - moved]);
			await page.waitForTimeout(8);
		}
		await touch("touchEnd");
		await until("scrolled", () => (reports.at(-1)?.y ?? 0) > 250);
		assert.ok(reports.every(({ selected, clicks }) => selected === "" && clicks === 0));

		await page.waitForTimeout(1500);
		await touch("touchStart", [x, y]);
		await touch("touchEnd");
		await until("clicked", () => reports.at(-1)?.clicks === 1);

		const width = async () => (await screen.boundingBox())!.width;
		const scrolled = reports.at(-1)!.y;
		await touch("touchStart", [x - 40, y], [x + 40, y]);
		for (let spread = 50; spread <= 120; spread += 10) await touch("touchMove", [x - spread, y], [x + spread, y]);
		await touch("touchEnd");
		await until("zoomed", async () => (await width()) > box.width * 2.5);
		assert.equal(reports.at(-1)!.y, scrolled);
		// Magnified, a finger looks around this page before it scrolls the remote one.
		await touch("touchStart", [x, y]);
		await touch("touchMove", [x + 30, y]);
		await touch("touchMove", [x + 60, y + 40]);
		await page.waitForTimeout(100);
		await touch("touchEnd");
		await page.waitForTimeout(300);
		assert.equal(reports.at(-1)!.y, scrolled);
		if (process.env.E2E_SCREENSHOT) await page.screenshot({ path: process.env.E2E_SCREENSHOT });
		await page.goto("about:blank");
		assert.equal(server.errors.length, 0);
		assert.equal(server.pageErrors.length, 0);
	} finally {
		await server.close(context);
	}
});
