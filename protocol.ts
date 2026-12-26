import {
	bool,
	bytes,
	int,
	lit,
	num,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	type ThingId,
	union,
} from "@earendil-works/pi-roam/v1";

export type Scope = { project: string; conversation: string; folder: string; agent: boolean };
/** A caller's scope, and what it may do beyond using the pages. */
export type Access = Scope & {
	/** Moves files between pages and the folder. */ files: boolean;
	install: boolean;
	/** Admin of the session's place, or the Pi's owner: may copy the machine's own Chrome profile in. */
	admin?: boolean;
	/** The machine Chrome runs on when it isn't This device. */
	machine?: ThingId;
};
export type Point = { x: number; y: number };
export type Viewport = { width: number; height: number };
export type Region = Point & Viewport;

/** A captured selection. Screenshots use JPEG base64 without a data URL prefix. */
export type Annotation = {
	scroll?: Point;
	url: string;
	viewport: Viewport;
	region: Region;
	screenshot: string;
	element?: string;
	styles?: Record<string, string>;
	comment: string;
};

const position = { x: num(), y: num() };
const selector = str({ min: 1, max: 16384 });
const panel = oneOf("console", "errors", "network");
export type Panel = Static<typeof panel>;

const url = str({ min: 1, max: 65536 });
const tab = { tab: str({ min: 1, max: 128 }) };
const file = { selector, path: str({ max: 4096 }) };
const size = int({ min: 100, max: 4096 });
// A page's link to its server carries at most 1 MiB at once and closes above it. A character takes up to 3 bytes.
export const pasteLimit = 300_000;
export const pictureLimit = 1_000_000;
const picture = obj({ type: oneOf("image/png", "image/jpeg"), bytes: bytes({ max: pictureLimit }) });
export type Picture = Static<typeof picture>;

export const parameters = {
	new: { url: opt(url) },
	navigate: { url },
	switch: tab,
	close: tab,
	back: {},
	forward: {},
	reload: {},
	tabs: {},
	screenshot: {},
	read: {},
	resize: { width: size, height: size },
	click: { selector },
	fill: { selector, text: str() },
	type: { text: str() },
	key: { key: str({ max: 128 }) },
	mouse: { event: oneOf("down", "up", "move", "click"), ...position, button: opt(oneOf("left", "middle", "right")) },
	scroll: { dx: num(), dy: num(), x: opt(num()), y: opt(num()) },
	evaluate: { script: str({ max: 1_000_000 }) },
	diagnostics: { panel },
	inspect: position,
	upload: file,
	download: file,
	profile: { use: bool() },
} as const;

/** The tab a person sees, which may no longer be the active one once their command arrives. */
const inTab = { tab: opt(tab.tab) };
/** The picture they see: what they copy or paste is for no page that came after. */
const seen = { ...inTab, revision: opt(int()) };

export const Command = union([
	// With `viewer` (one mounted pane) the answer waits for that pane's next frame, each frame answering one request.
	obj({
		action: lit("state"),
		since: opt(int()),
		pane: opt(obj(parameters.resize)),
		viewer: opt(str({ min: 1, max: 64 })),
		/** The pane's device pixel ratio, for a page as sharp as its screen. */
		dpr: opt(num({ min: 0.5, max: 8 })),
		/** The pane can show the tab's video (WebCodecs VP9). */
		video: opt(bool()),
	}),
	obj({ action: oneOf("install", "pause", "resume", "fit") }),
	obj({ action: lit("annotate"), ...inTab, ...position, width: opt(num()), height: opt(num()) }),
	obj({ action: oneOf("back", "forward", "reload"), ...inTab }),
	obj({ action: oneOf("tabs", "screenshot", "read") }),
	obj({ action: lit("new"), ...parameters.new }),
	obj({ action: lit("navigate"), ...inTab, ...parameters.navigate }),
	obj({ action: lit("switch"), ...parameters.switch }),
	obj({ action: lit("close"), ...parameters.close }),
	obj({ action: lit("resize"), ...parameters.resize }),
	obj({ action: lit("click"), ...parameters.click }),
	obj({ action: lit("fill"), ...parameters.fill }),
	obj({ action: lit("type"), ...inTab, ...parameters.type }),
	obj({ action: lit("paste"), ...seen, text: opt(str({ max: pasteLimit })), picture: opt(picture) }),
	obj({ action: lit("key"), ...seen, ...parameters.key }),
	obj({ action: lit("mouse"), ...inTab, ...parameters.mouse }),
	obj({ action: lit("scroll"), ...inTab, ...parameters.scroll }),
	obj({ action: lit("evaluate"), ...parameters.evaluate }),
	obj({ action: lit("diagnostics"), ...parameters.diagnostics }),
	obj({ action: lit("inspect"), ...inTab, ...parameters.inspect }),
	obj({ action: lit("upload"), ...parameters.upload }),
	obj({ action: lit("download"), ...parameters.download }),
	obj({ action: lit("profile"), ...parameters.profile }),
]);
export type Command = Static<typeof Command>;
export type BrowserState = {
	scroll?: Point;
	tabs: { id: string; title: string; url: string }[];
	active: string;
	fitPane: boolean;
	viewport: Viewport;
	/** Who acts now: `agent` while one of its calls runs, `paused` while a person keeps agents out. */
	control: "agent" | "paused" | "idle";
	revision: number;
	/** The page's video: chunks from a key frame on (`packChunks`). */
	frame?: Uint8Array<ArrayBuffer>;
	/** Why the page can't be shown. */
	error?: string;
};
export type Reply = {
	state?: BrowserState;
	result?: unknown;
	annotation?: Annotation;
	screenshot?: string;
	/** What the page copied or cut at the person's own key press. */
	copied?: string;
	installation?: string;
};
