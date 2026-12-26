// Manual check (not run by `npm test`): the capture starts again after it stopped for lack of viewers.
// Run: node --import @earendil-works/pi-roam/v1/testing/register test/manual/restart-check.ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { BrowserEngine } from "../../engine.ts";
import type { Command } from "../../protocol.ts";

const dir = await mkdtemp(join(tmpdir(), "pi-roam-browser-check-"));
const engine = new BrowserEngine(join(dir, "profiles"), chromium);
const scope = { project: "p", conversation: "c", folder: dir, agent: false, files: false, install: false };
const run = (command: Command) => engine.run(scope, command);
await run({ action: "navigate", url: "https://example.com/" });
const watch = async (ms: number) => {
	let packets = 0,
		error: string | undefined;
	const t0 = Date.now();
	let since: number | undefined;
	while (Date.now() - t0 < ms) {
		const { state } = await run({
			action: "state",
			since,
			viewer: "v",
			video: true,
			pane: { width: 900, height: 600 },
		});
		since = state?.revision;
		if (state?.frame) packets++;
		error = state?.error ?? error;
	}
	return { packets, error };
};
console.log("first", await watch(2500));
await new Promise((r) => setTimeout(r, 4000));
console.log("again", await watch(2500));
await engine.close();
process.exit(0);
