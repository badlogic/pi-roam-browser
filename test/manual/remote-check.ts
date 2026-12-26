// Manual check (not run by `npm test`): Chrome started as on another machine, through the remote path (pipe, CBOR
// bridge, connectOverCDP), with a local machine standing in. Needs a `chromium` on PATH, e.g. a link to Playwright's.
// Run: node --import @earendil-works/pi-roam/v1/testing/register test/manual/remote-check.ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { chromium } from "playwright";
import { launchRemote } from "../../remote.ts";

const dir = await mkdtemp(join(tmpdir(), "pi-roam-browser-check-"));
const env = new NodeExecutionEnv({ cwd: dir } as never);
const host = { env, home: dir, platform: "posix" } as never;
const context = await launchRemote(chromium, async () => host, "check");
const page = context.pages()[0] ?? (await context.newPage());
await page.goto("data:text/html;charset=utf-8,<h1>hi ünïcødé 😀</h1><input id=i>");
console.log("text", await page.locator("h1").textContent(), page.viewportSize());
console.log("eval", await page.evaluate(() => ({ a: 1.5, b: -3, c: [1, "x", null, true], d: "ä😀", big: 2 ** 40 })));
await page.fill("#i", "grüße 😀");
console.log("fill", await page.inputValue("#i"));
console.log("aria", (await page.ariaSnapshot()).slice(0, 80));
const shot = await page.screenshot({ type: "jpeg" });
console.log("shot", shot.length, shot[0].toString(16));
const s = await context.newCDPSession(page);
let frames = 0,
	bytes = 0;
s.on("Page.screencastFrame", ({ data, sessionId }) => {
	frames++;
	bytes += data.length;
	void s.send("Page.screencastFrameAck", { sessionId });
});
await s.send("Page.startScreencast", { format: "jpeg", quality: 60 });
await page.evaluate(() => {
	document.body.style.background = "red";
});
await new Promise((r) => setTimeout(r, 1000));
console.log("frames", frames, bytes);
await context.close();
console.log("closed");
process.exit(0);
