// Chrome on another machine of the Pi: started over the machine's own pi-env connection with plain pipes (as the computer
// use plugin starts its driver), speaking CDP on them (`--remote-debugging-pipe`: fd 3 in, fd 4 out, mapped onto stdin
// and stdout by `sh`; on Windows handles PowerShell passes on), bridged to a WebSocket on the server's loopback for Playwright's `connectOverCDP`.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { posix, win32 } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv, openProcess, RemoteExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import type { BrowserContext, chromium } from "playwright";
import { WebSocketServer } from "ws";
import { cborToJson, envelopeLength, jsonToCbor } from "./cbor.ts";
import { CAPTURE_ARGS } from "./video.ts";

const viewport = { width: 1280, height: 800 };
const LOG_MAX = 4000;

// Finds Chrome or Chromium on a Mac or Linux machine and runs it with CDP on stdin and stdout; its own stdout is dropped.
const FIND_AND_RUN = `
# Headless by default. With --pi-headed (PI_ROAM_BROWSER_HEADED=1) a Mac's Chrome runs with windows, hidden (it shows in
# the Dock while it runs): a headless one gets no display link there and draws fewer frames. Elsewhere it is headless.
if [ "$1" = "--pi-headed" ]; then
  shift
  if [ "$(uname)" = Darwin ]; then
    set -- "$@" --window-position=-32000,-32000
    # macOS keeps the windows on screen and brings Chrome to the front: this one Chrome (by its process id, which exec
    # keeps; not the person's own Chrome) is hidden at once and again whenever a new window showed it.
    ( pid=$$; while kill -0 "$pid" 2>/dev/null; do
        osascript -e "tell application \\"System Events\\" to set visible of (first process whose unix id is $pid) to false" >/dev/null 2>&1
        sleep 1
      done ) </dev/null >/dev/null 2>&1 &
  else set -- --headless=new "$@"; fi
else
  set -- --headless=new "$@"
fi
for c in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \\
  "$(command -v google-chrome-stable 2>/dev/null)" "$(command -v google-chrome 2>/dev/null)" \\
  "$(command -v chromium 2>/dev/null)" "$(command -v chromium-browser 2>/dev/null)"; do
  if [ -n "$c" ] && [ -x "$c" ]; then
    # A Mac keeps a background program awake only while asked to: caffeinate holds that for as long as Chrome runs.
    if command -v caffeinate >/dev/null 2>&1; then exec caffeinate -i "$c" "$@" 3<&0 4>&1 >/dev/null; fi
    exec "$c" "$@" 3<&0 4>&1 >/dev/null
  fi
done
echo "Chrome or Chromium is not installed on this machine." >&2
exit 127
`;

/**
 * The same on Windows, where a program can't be given fd 3 and 4 by a shell: Chrome inherits PowerShell's own stdin and
 * stdout and is told their handles. PowerShell must not read stdin itself (`-InputFormat None`); it ends with Chrome, and
 * ending it ends Chrome (the daemon keeps both in one job).
 */
export function windowsArgv(args: string[]): string[] {
	const line = args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg)).join(" ");
	const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$chrome = @($env:ProgramFiles, \${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) | Where-Object { $_ } |
  ForEach-Object { "$_\\Google\\Chrome\\Application\\chrome.exe"; "$_\\Chromium\\Application\\chrome.exe" } |
  Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $chrome) { [Console]::Error.WriteLine('Chrome or Chromium is not installed on this machine.'); exit 127 }
function Get-Pipe($stream) {
  $field = $stream.GetType().GetField('_handle', [Reflection.BindingFlags]'NonPublic,Instance')
  $field.GetValue($stream).DangerousGetHandle().ToInt64()
}
$pipes = "$(Get-Pipe ([Console]::OpenStandardInput())),$(Get-Pipe ([Console]::OpenStandardOutput()))"
$start = New-Object Diagnostics.ProcessStartInfo $chrome, ("--headless=new --remote-debugging-io-pipes=$pipes " + '${line.replaceAll("'", "''")}')
$start.UseShellExecute = $false
$process = [Diagnostics.Process]::Start($start)
$process.WaitForExit()
exit $process.ExitCode
`;
	const encoded = Buffer.from(script, "utf16le").toString("base64");
	const quiet = ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-OutputFormat", "Text"];
	return ["powershell.exe", ...quiet, "-EncodedCommand", encoded];
}

const profiles = (host: MachineHost) => (host.platform === "posix" ? posix : win32).join(host.home, ".pi-roam-browser");

/** Removes the profile folders `names` on the machine `host` reaches. */
export async function removeProfiles(host: MachineHost, names: string[], ctx: Context): Promise<void> {
	for (const name of names) {
		const folder = (host.platform === "posix" ? posix : win32).join(profiles(host), name);
		for (let attempt = 0; ; attempt++) {
			const result = await host.env.remove(folder, { recursive: true, force: true }, ctx);
			if (result.ok) break;
			// A Chrome that just ended may still hold its files: Windows removes none that is open.
			if (attempt === 5) throw new Error(`The browser's profile could not be removed: ${result.error.message}`);
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
	}
}

/** Launches Chrome on the machine `host` reaches, with the profile `profile` (a name) there. */
export async function launchRemote(
	browser: typeof chromium,
	reach: () => Promise<MachineHost>,
	profile: string,
	scale = 1,
	legacy?: string,
): Promise<BrowserContext> {
	const host = await reach();
	const windows = host.platform !== "posix";
	const dataDir = (windows ? win32 : posix).join(profiles(host), profile);
	// A profile named the earlier way (by a hash) takes the session's name. (Windows never had one.)
	if (legacy && !windows) {
		const old = posix.join(host.home, ".pi-roam-browser", legacy);
		const move = '[ -d "$1" ] && [ ! -e "$2" ] && mv "$1" "$2"; true';
		await host.env.exec(["/bin/sh", "-c", move, "sh", old, dataDir], undefined, BACKGROUND_CONTEXT).catch(() => {});
	}
	const args = [
		// Binary: a frame's bytes cross the machine's connection as they are, not as base64 inside JSON.
		"--remote-debugging-pipe=cbor",
		`--user-data-dir=${dataDir}`,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-session-crashed-bubble",
		"--hide-crash-restore-bubble",
		// Reloading a page that came from a form would ask in a dialog nobody sees.
		"--disable-prompt-on-repost",
		...CAPTURE_ARGS,
		"--disable-features=Translate,MediaRouter,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling",
		"--hide-scrollbars",
		"--mute-audio",
		`--window-size=${viewport.width},${viewport.height}`,
		// As sharp as the pane's screen: a page drawn with more pixels, and captured with them.
		...(scale !== 1 ? [`--force-device-scale-factor=${scale}`] : []),
		"about:blank",
	];

	const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
	await new Promise<void>((resolve, reject) => {
		wss.once("listening", resolve);
		wss.once("error", reject);
	});
	const path = `/devtools/browser/${randomBytes(16).toString("hex")}`;
	let log = "";
	let pending = Buffer.alloc(0);
	let socket: import("ws").WebSocket | undefined;
	const toClient: string[] = [];
	const emit = (message: string) => {
		if (socket?.readyState === 1) socket.send(message);
		else toClient.push(message);
	};
	// The switch: PI_ROAM_BROWSER_HEADED=1 on the server runs a Mac's Chrome with (hidden) windows instead of headless.
	const headed = process.env.PI_ROAM_BROWSER_HEADED === "1";
	const program = await startProgram(
		host,
		windows ? windowsArgv(args) : ["/bin/sh", "-c", FIND_AND_RUN, "sh", ...(headed ? ["--pi-headed"] : []), ...args],
		{
			onStdout: (bytes) => {
				pending = pending.length ? Buffer.concat([pending, bytes]) : Buffer.from(bytes);
				let at = 0;
				for (;;) {
					const size = envelopeLength(pending, at);
					if (size === undefined || pending.length - at < size) break;
					emit(cborToJson(pending.subarray(at, at + size)));
					at += size;
				}
				pending = at === pending.length ? Buffer.alloc(0) : pending.subarray(at);
			},
			onStderr: (bytes) => {
				log = (log + Buffer.from(bytes).toString()).slice(-LOG_MAX);
			},
		},
	);
	let over = false;
	const stop = () => {
		if (over) return;
		over = true;
		program.close();
		for (const client of wss.clients) client.terminate();
		wss.close();
	};
	program.exited.then(stop, stop);
	wss.on("connection", (ws, request) => {
		if (request.url !== path || socket) {
			ws.close(1008);
			return;
		}
		socket = ws;
		for (const message of toClient.splice(0)) ws.send(message);
		ws.on("message", (data) => {
			const text = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
			program.write(jsonToCbor(text.toString("utf8")));
		});
		ws.on("close", stop);
	});

	const { port } = wss.address() as { port: number };
	try {
		const connected = await Promise.race([
			browser.connectOverCDP(`ws://127.0.0.1:${port}${path}`, { timeout: 30_000 }),
			program.exited.then(
				(code) => {
					throw new Error(`Chrome ended (${code}): ${log.trim().slice(-500)}`);
				},
				(error: unknown) => {
					throw new Error(`Chrome could not run: ${String(error)}`);
				},
			),
		]);
		const context = connected.contexts()[0] ?? (await connected.newContext());
		// A Chrome with windows reopens the pages it had when it last ended: the engine opens a conversation's own tabs
		// itself, so all but one blank page go.
		const [first, ...others] = context.pages();
		await Promise.all(others.map((page) => page.close().catch(() => {})));
		if (first && first.url() !== "about:blank") await first.goto("about:blank").catch(() => {});
		// No emulated viewport: a tab's window is its size (`Tab.resize`), so its capture is what the page shows.
		connected.on("disconnected", stop);
		// The engine closes a context to end its browser: here that is Chrome on the machine.
		const close = async () => {
			await connected.close().catch(() => {});
			stop();
			// Done once Chrome ended: its profile folder is free then (to remove).
			await Promise.race([program.exited.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 8000))]);
		};
		context.close = close as BrowserContext["close"];
		return context;
	} catch (error) {
		stop();
		throw error;
	}
}

type Program = { write(bytes: Uint8Array): void; close(): void; readonly exited: Promise<number> };

/** Starts `argv` on the machine behind `host` with plain pipes, as computer use starts its driver. */
async function startProgram(
	host: MachineHost,
	argv: string[],
	output: { onStdout: (bytes: Uint8Array) => void; onStderr: (bytes: Uint8Array) => void },
): Promise<Program> {
	if (host.env instanceof RemoteExecutionEnv)
		return openProcess(host.env.connection, { cwd: host.home, argv, ...output });
	if (!(host.env instanceof NodeExecutionEnv)) throw new Error("This machine can't start Chrome for the browser.");
	const child = spawn(argv[0]!, argv.slice(1), { cwd: host.home, stdio: "pipe" });
	child.stdout.on("data", output.onStdout);
	child.stderr.on("data", output.onStderr);
	child.stdin.on("error", () => {});
	const exited = new Promise<number>((resolve, reject) => {
		child.once("close", (code) => resolve(code ?? -1));
		child.once("error", reject);
	});
	exited.catch(() => {});
	await new Promise((resolve, reject) => {
		child.once("spawn", resolve);
		child.once("error", reject);
	});
	return { write: (bytes) => void child.stdin.write(bytes), close: () => void child.kill("SIGKILL"), exited };
}
