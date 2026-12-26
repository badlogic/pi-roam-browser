// A session's browser goes with it: on a real server, its profile folder is removed once the session is archived and
// once it is removed (a restore makes none again), and at a start the folders of sessions that went while the plugin was
// off go, while a live session's stays.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import * as roamServer from "@earendil-works/pi-roam/v1/server";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { localServer, pluginRoot } from "./plugin-root.ts";

const BY = { kind: "plugin", plugin: ids.plugin("rolandkakonyi.browser") } as const;

let t: TestServer;
/** A project below Pi, the sessions' parent. */
let home: WorkspaceId;

beforeEach(async (test) => {
	if (!told) return;
	const root = await pluginRoot(test as never);
	t = await testServer({ ...localServer, plugins: [root] }, context);
	home = await asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const input = { folder: ids.folder(t.home) };
		const pi = await things.pi({}, ctx);
		return (await makeWorkspace(things, Project, { workspace: pi, name: "Home", input, by: BY }, ctx)).workspace;
	});
});

afterEach(() => t?.close(context));

function asServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(fn, context);
}

const session = (name: string) =>
	asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(things, SessionWorkspace, { workspace: home, name, input: {}, by: BY }, ctx);
		return sessionOf(made.workspace);
	});

/** Session `of`'s browser profile on This device, as the engine names it, made now. */
async function profile(of: SessionId): Promise<string> {
	const folder = join(t.dataDir, "rolandkakonyi.browser", of);
	await mkdir(join(folder, "Default"), { recursive: true });
	return folder;
}

const change = (of: SessionId, to: "archived" | "restored" | "removed") =>
	asServer(async (ctx) => {
		const parent = withTicks(await ctx.get(Workspace, { workspace: home }), "move")!;
		if (to === "removed") await parent.removeWorkspace({ workspace: of }, ctx);
		else await parent.archiveWorkspace({ workspace: of, archived: to === "archived" }, ctx);
	});

async function goneAt(path: string): Promise<void> {
	while (existsSync(path)) await new Promise((resolve) => setTimeout(resolve, 10));
}

// Pi Roam tells plugins of workspace changes after 1.12.0: against a release without it, there is nothing to test.
const told = "WorkspaceChanges" in roamServer;

describe("a session's browser profile", { skip: !told && "this Pi Roam has no WorkspaceChanges" }, () => {
	it("goes once the session is archived, and once it is removed; a restore makes none again", async () => {
		const errands = await session("Errands");
		const chores = await session("Chores");
		const errandsProfile = await profile(errands);
		const choresProfile = await profile(chores);
		await change(errands, "archived");
		await goneAt(errandsProfile);
		await change(errands, "restored");
		await change(chores, "removed");
		await goneAt(choresProfile);
		assert.equal(existsSync(errandsProfile), false, "a restore makes no profile");
	});

	it("at a start, the profiles of sessions that went while the plugin was off go; a live one's stays", async () => {
		const live = await session("Live");
		const archived = await session("Archived");
		const removed = await session("Removed");
		await change(archived, "archived");
		await change(removed, "removed");
		// Told in commit order: once a later session's profile went, the handler is done with these two.
		const later = await session("Later");
		const laterProfile = await profile(later);
		await change(later, "archived");
		await goneAt(laterProfile);
		// Profiles there anyway, as if the plugin had been off as they went.
		const profiles = {
			live: await profile(live),
			archived: await profile(archived),
			removed: await profile(removed),
		};
		t = await t.restart(context);
		await goneAt(profiles.archived);
		await goneAt(profiles.removed);
		assert.equal(existsSync(profiles.live), true, "a live session's profile stays");
	});
});
