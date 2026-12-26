// Each conversation's tabs (address, order, the active one, where it was scrolled), kept in a file so that a plugin
// reload or a Chrome that ended opens them again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Point } from "./protocol.ts";

export type SavedTabs = { tabs: { url: string; scroll?: Point }[]; active: number };
type Saved = Record<string, Record<string, SavedTabs>>;

export class TabStore {
	private data: Saved = {};
	private text = "{}";
	private timer?: NodeJS.Timeout;
	private file: string;

	constructor(file: string) {
		this.file = file;
		try {
			this.data = JSON.parse(readFileSync(file, "utf8")) as Saved;
			this.text = JSON.stringify(this.data);
		} catch {}
	}

	get(project: string, conversation: string): SavedTabs | undefined {
		// Kept under another browser before (one per project, earlier): a conversation's tabs are its own anywhere.
		return (
			this.data[project]?.[conversation] ??
			Object.values(this.data).find((conversations) => conversations[conversation])?.[conversation]
		);
	}

	set(project: string, conversation: string, tabs: SavedTabs) {
		this.data[project] ??= {};
		const conversations = this.data[project];
		if (tabs.tabs.length) conversations[conversation] = tabs;
		else delete conversations[conversation];
		const text = JSON.stringify(this.data);
		if (text === this.text) return;
		this.text = text;
		this.timer ??= setTimeout(() => {
			this.timer = undefined;
			mkdirSync(dirname(this.file), { recursive: true });
			void writeFile(this.file, this.text).catch(() => {});
		}, 400);
		this.timer.unref?.();
	}

	/** Forgets every tab of session `session`'s conversations, and its browsers. */
	dropSession(session: string) {
		for (const key of Object.keys(this.data)) {
			if (key === session || key.startsWith(`${session}@`)) {
				delete this.data[key];
				continue;
			}
			const conversations = this.data[key]!;
			for (const conversation of Object.keys(conversations))
				if (conversation.startsWith(`${session}:`)) delete conversations[conversation];
		}
		const text = JSON.stringify(this.data);
		if (text === this.text) return;
		this.text = text;
		// Written at once: the session is gone, nothing may bring its tabs back.
		clearTimeout(this.timer);
		this.timer = undefined;
		try {
			mkdirSync(dirname(this.file), { recursive: true });
			writeFileSync(this.file, this.text);
		} catch {}
	}

	/** The browsers (`project` keys: a session, or `session@machine`) that kept tabs. */
	keys(): string[] {
		return Object.keys(this.data);
	}

	flush() {
		if (!this.timer) return;
		clearTimeout(this.timer);
		this.timer = undefined;
		try {
			mkdirSync(dirname(this.file), { recursive: true });
			writeFileSync(this.file, this.text);
		} catch {}
	}
}
