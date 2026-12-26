import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	type Ctx,
	contribute,
	defineFacet,
	deny,
	invalid,
	isChordError,
	type PiRoamPrincipal,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import * as roamServer from "@earendil-works/pi-roam/v1/server";
import { callerOfPrincipal, givesTo, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { chromium } from "playwright";
import { browserScope } from "./access.ts";
import { BROWSER_SWITCHES, Browser, BrowserToolsKind } from "./contract.ts";
import { BrowserEngine } from "./engine.ts";
import { Installer } from "./installer.ts";
import { messages } from "./messages.ts";
import { browserPlugin } from "./plugin.ts";
import type { Reply } from "./protocol.ts";

/** A workspace change as Pi Roam's `WorkspaceChanges` tells it. */
type WorkspaceChange = {
	readonly change: "archived" | "restored" | "removed";
	readonly top: WorkspaceId;
	readonly workspaces: readonly { readonly workspace: WorkspaceId; readonly kind: string }[];
};
/**
 * Pi Roam's registry of workspace change handlers (Pi Roam after 1.12.0), where the running Pi has it: under a release
 * without it, profiles stay until removed by hand. Read by name, so that the plugin builds against that release too.
 */
const WorkspaceChanges = (roamServer as unknown as Record<string, unknown>).WorkspaceChanges;

// Version 2 added the `profile` switch: a value of version 1 (switches off then) stays as it was.
const switches = browserPlugin.thingValue(BrowserToolsKind, "switches", {
	...switchesValue(BROWSER_SWITCHES),
	version: 2,
	migrate: (old) => (Array.isArray(old) ? (old as string[]) : []),
});
const present = allow({});
const absent = deny("Browser: access denied", messages.message("denied"));

/** `reply` as the contract carries it: the frame's bytes beside the JSON. */
function answer(reply: Reply) {
	const frame = reply.state?.frame;
	if (!frame) return { reply: JSON.stringify(reply) };
	return { reply: JSON.stringify({ ...reply, state: { ...reply.state, frame: undefined } }), frame };
}

export default defineFacet((host) => {
	serveToolSwitches(host, BrowserToolsKind, BROWSER_SWITCHES, switches);
	// The engine belongs to this facet, not the page's transient remote hold.
	const installer = new Installer();
	let engine: BrowserEngine | undefined;
	contribute(host, browserPlugin.id("runtime"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.open(
			async () => {
				engine = new BrowserEngine(join(runtime.value.dataDir, browserPlugin.name), chromium);
				return engine;
			},
			async (opened) => {
				installer.stop();
				await opened.close();
			},
		);
		// A session archived or removed: its browsers stop and its profiles go, here and on the machines that held one.
		// Contributed before the catch-up reads, so a session going meanwhile is the handler's.
		const keep = self.registry(MachineConnections);
		const forget = async (sessions: readonly WorkspaceId[], ctx: Ctx<PiRoamPrincipal>) => {
			// Not open yet (the plugin is starting): the change comes again after a moment.
			if (!engine) throw new Error("Browser is not ready");
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const removeRemote = async (machine: string, names: string[]) => {
				const host = await reachMachine(things, keep.value, pi, machine as ThingId, ctx);
				if (!host) throw new Error(`machine ${machine} can't be reached`);
				const folders = names.map((name) => `${host.home}/.pi-roam-browser/${name}`);
				const result = await host.env.exec(["rm", "-rf", ...folders], undefined, ctx);
				if (!result.ok || result.value.exitCode !== 0) throw new Error(`the profile on ${machine} stays`);
			};
			for (const session of sessions) await engine.forget(session, removeRemote);
		};
		if (!WorkspaceChanges) return;
		(self.contribute as (registry: unknown, value: unknown) => void)(WorkspaceChanges, {
			owner: browserPlugin.name,
			changed: async ({ change, workspaces }: WorkspaceChange, ctx: Ctx<PiRoamPrincipal>) => {
				// Each session's own browser: archived (Mario: a profile goes with its session) or removed, never restored.
				if (change === "restored") return;
				const sessions = workspaces
					.filter(({ kind }) => kind === SessionWorkspace.name)
					.map(({ workspace }) => workspace);
				if (sessions.length) await forget(sessions, ctx);
			},
		});
		// What went while the plugin was off: once at each start, after the handler is in.
		self.onLive(async (ctx) => {
			if (!engine) throw new Error("Browser is not ready");
			const held = (await engine.sessions()) as WorkspaceId[];
			if (!held.length) return;
			const standing = await (await ctx.get(Things, {})).archivedOf({ workspaces: held }, ctx);
			const live = new Set(standing.filter(({ archived }) => !archived).map(({ workspace }) => workspace));
			await forget(
				held.filter((session) => !live.has(session)),
				ctx,
			);
		});
	});
	host.serve(
		Browser,
		({ session }, _principal, _admitted, self) => {
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);
			return {
				run: async ({ conversation, command }, ctx) => {
					const scope = await browserScope(things, session, conversation, ctx);
					if (!engine) throw invalid("args", "Browser is not ready");
					try {
						if (command.action === "install") {
							if (!scope.install) throw new Error("Only the owner can install Chromium.");
							installer.start();
							return answer({ installation: installer.required });
						}
						if ((command.action === "upload" || command.action === "download") && !scope.files)
							throw new Error(
								scope.machine
									? "File transfer works only on This device for now."
									: "File transfer needs hands-on access to This device.",
							);
						const machine = scope.machine;
						const reach = machine
							? async () => {
									const host = await reachMachine(things, keep.value, session, machine, BACKGROUND_CONTEXT);
									if (!host) throw new Error("The session's machine can't be reached.");
									return host;
								}
							: undefined;
						if (command.action === "profile") {
							if (!scope.admin)
								throw new Error("Only an Admin of the session's place or the Pi's owner may do this.");
							const done = await engine.profile(
								scope,
								command.use,
								machine && reach ? { machine, reach } : undefined,
							);
							return answer({ result: done });
						}
						if (machine && reach) {
							return answer(await engine.run(scope, command, { machine, reach }));
						}
						const installation = installer.required;
						if (installation) return answer({ installation });
						return answer(await engine.run(scope, command));
					} catch (error) {
						if (isChordError(error)) throw error;
						const reason = error instanceof Error ? error.message : "Browser action failed";
						throw invalid("args", reason, { message: messages.message("error", reason) });
					}
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				const answers = givesTo(self, session, callerOfPrincipal(principal));
				return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? present : absent));
			},
		},
	);
});
