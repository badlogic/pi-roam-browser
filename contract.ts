import { bytes, method, obj, opt, Server, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { browserPlugin } from "./plugin.ts";
import { Command } from "./protocol.ts";

export const BROWSER_SWITCHES = [
	"new",
	"navigate",
	"select",
	"close",
	"back",
	"forward",
	"reload",
	"tabs",
	"read",
	"screenshot",
	"resize",
	"click",
	"fill",
	"type",
	"key",
	"mouse",
	"scroll",
	"evaluate",
	"diagnostics",
	"inspect",
	"upload",
	"download",
] as const;
export const BrowserToolsKind = browserPlugin.thing("tools", toolSwitches(BROWSER_SWITCHES, "Browser tools"));

/** The switches off as an earlier version kept them (version 2 had a `profile` tool, which is gone). */
export const keptSwitches = (old: unknown): string[] =>
	Array.isArray(old) ? old.filter((name) => name !== "profile") : [];

export const Browser = browserPlugin.remote("browser", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		/** Answers the `Reply` as JSON, and its state's frame beside it: bytes cross a link as they are, never as base64. */
		run: method(obj({ conversation: ConversationKey, command: Command }), obj({ reply: str(), frame: opt(bytes()) })),
	},
});
