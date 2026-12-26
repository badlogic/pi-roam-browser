// Manual check (not run by `npm test`): a pane's video through the engine, decoded by the pane's sink in a page.
// LOCAL=1 for This device, else the remote path (needs a `chromium` on PATH); HTTP=1 for a plain-http page; MOBILE=1 to
// decode in a tablet emulation. Run: node --import @earendil-works/pi-roam/v1/testing/register test/manual/video-check.ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { chromium } from "playwright";
import { BrowserEngine } from "../../engine.ts";
import type { Command } from "../../protocol.ts";

const dir = await mkdtemp(join(tmpdir(), "pi-roam-browser-check-"));
const env = new NodeExecutionEnv({ cwd: dir } as never);
const host = { env, home: dir, platform: "posix" } as never;
const engine = new BrowserEngine(join(dir, "profiles"), chromium);
const scope = { project: "p", conversation: "c", folder: dir, agent: false, files: false, install: false };
const remote = { machine: "m", reach: async () => host };
const run = (command: Command) => (process.env.LOCAL ? engine.run(scope, command) : engine.run(scope, command, remote));
if (process.env.HTTP) {
	const http = await import("node:http");
	const os = await import("node:os");
	const server = http.createServer((_q, r) => {
		r.setHeader("content-type", "text/html");
		r.end(`<title>plain</title>${Array.from({ length: 300 }, (_, i) => `<p>line ${i}</p>`).join("")}`);
	});
	await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
	const address = Object.values(os.networkInterfaces())
		.flat()
		.find((a) => a?.family === "IPv4" && !a.internal)!.address;
	process.argv[2] = `http://${address}:${(server.address() as { port: number }).port}/`;
	server.unref();
}
await run({ action: "state", viewer: "v0", video: true, pane: { width: 900, height: 600 }, dpr: 2 });
await run({ action: "navigate", url: process.argv[2] ?? "https://en.wikipedia.org/wiki/Google_Chrome" });
const packets: Uint8Array[] = [];
const sizes = new Set<string>();
let video = 0,
	pictures = 0,
	bytes = 0,
	keys = 0;
const t0 = Date.now();
const lane = async () => {
	let since: number | undefined;
	while (Date.now() - t0 < 6000) {
		const { state } = await run({
			action: "state",
			since,
			viewer: "v1",
			video: true,
			pane: Date.now() - t0 < 3000 ? { width: 900, height: 600 } : { width: 1000, height: 700 },
			dpr: 2,
		});
		since = state?.revision;
		const f = state?.frame;
		if (!f) continue;
		bytes += f.length;
		if (f[0] === 0 && f[1] === 0x50) {
			video++;
			packets.push(f);
			const n = new DataView(f.buffer, f.byteOffset).getUint16(4);
			if (f[6 + 4] === 1) keys++;
			void n;
			const v = new DataView(f.buffer, f.byteOffset);
			sizes.add(`${v.getUint16(11)}x${v.getUint16(13)}`);
		} else pictures++;
	}
};
const scroller = (async () => {
	await new Promise((r) => setTimeout(r, 2500));
	for (let i = 0; i < 30; i++) {
		await run({ action: "scroll", dx: 0, dy: 120, x: 600, y: 400 });
		await new Promise((r) => setTimeout(r, 50));
	}
})();
await Promise.all([lane(), lane(), lane(), scroller]);
console.log({ video, pictures, keysFirst: keys, KBps: Math.round(bytes / 6 / 1024), sizes: [...sizes] });
console.log(
	"error",
	(await run({ action: "tabs" })).result && (await run({ action: "state", viewer: "v9", video: true })).state?.error,
);
console.log(
	"page",
	(await run({ action: "evaluate", script: "[innerWidth, innerHeight, devicePixelRatio]" } as Command)).result,
);
await engine.close();
// Decode them in a page with the pane's sink, two packets swapped now and then as lanes may deliver them.
const { build } = await import("esbuild");
const bundle = await build({
	entryPoints: [new URL("../../video-sink.ts", import.meta.url).pathname],
	bundle: true,
	write: false,
	format: "iife",
	globalName: "Sink",
});
const browser = await chromium.launch({ channel: "chromium" });
const { devices } = await import("playwright");
const page = await (await browser.newContext(process.env.MOBILE ? devices["Galaxy Tab S4"] : {})).newPage();
await page.route("https://sink.test/", (r) => r.fulfill({ contentType: "text/html", body: "<canvas id=c></canvas>" }));
await page.goto("https://sink.test/");
await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
for (let i = 0; i + 1 < packets.length; i += 7) [packets[i], packets[i + 1]] = [packets[i + 1]!, packets[i]!];
const shown = await page.evaluate(
	async (list) => {
		let drawn = 0,
			restarts = 0;
		const sink = new (
			window as unknown as {
				Sink: {
					VideoSink: new (
						restart: () => void,
					) => { attach(c: unknown): void; shown?: () => void; push(b: Uint8Array): void };
				};
			}
		).Sink.VideoSink(() => restarts++);
		sink.attach(document.getElementById("c"));
		sink.shown = () => drawn++;
		for (const p of list) {
			sink.push(Uint8Array.from(atob(p), (c) => c.charCodeAt(0)));
			await new Promise((r) => setTimeout(r, 30));
		}
		await new Promise((r) => setTimeout(r, 1000));
		const c = document.getElementById("c") as HTMLCanvasElement;
		return { drawn, restarts, size: `${c.width}x${c.height}` };
	},
	packets.map((p) => Buffer.from(p).toString("base64")),
);
console.log("sink", shown);
await browser.close();
process.exit(0);
