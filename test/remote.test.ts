import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { removeProfiles, windowsArgv } from "../remote.ts";

test("Windows' Chrome gets its arguments whole, and PowerShell leaves its stdin alone", () => {
	const argv = windowsArgv([
		"--user-data-dir=C:\\Users\\Pat O'Neil\\.pi-roam-browser\\x",
		"--mute-audio",
		"about:blank",
	]);
	assert.equal(argv[0], "powershell.exe");
	assert.equal(argv[argv.indexOf("-InputFormat") + 1], "None");
	const script = Buffer.from(argv.at(-1)!, "base64").toString("utf16le");
	assert.ok(
		script.includes(`'"--user-data-dir=C:\\Users\\Pat O''Neil\\.pi-roam-browser\\x" --mute-audio about:blank'`),
		script,
	);
	assert.ok(script.includes('"$_\\Google\\Chrome\\Application\\chrome.exe"'));
});

test("on Windows a profile folder is removed, also one still held for a moment", async () => {
	const asked: string[] = [];
	const env = {
		remove: async (path: string) => {
			asked.push(path);
			return asked.length === 1 ? { ok: false, error: new Error("in use") } : { ok: true };
		},
	};
	const host = { env, home: "C:\\Users\\pat", platform: "windows" } as unknown as MachineHost;
	await removeProfiles(host, ["one"], BACKGROUND_CONTEXT);
	const folder = "C:\\Users\\pat\\.pi-roam-browser\\one";
	assert.deepEqual(asked, [folder, folder]);
});
