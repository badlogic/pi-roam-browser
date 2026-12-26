import type { Command, Reply } from "./protocol.ts";

// Scrolls under way at once: a round trip then delays each, but doesn't space them out. They add up in any order.
const lanes = 3;
const stallMs = 1000;
/** What ends the page in a tab, and so is the way out of one that hangs. */
const leaving: ReadonlySet<Command["action"]> = new Set(["navigate", "back", "forward", "reload", "close"]);

type Send = (command: Command) => Promise<Reply>;
type Entry = {
	command: Command;
	send: Send;
	ready?: Promise<unknown>;
	answer: (reply?: Reply) => void;
};

/**
 * What a person does in one tab, sent in order, each after the answer to the one before. Each tab has its own: a switch
 * leaves nothing behind, and a page that hangs holds up only itself.
 */
export class TabLine {
	private waiting: Entry[] = [];
	private sent = new Set<Entry>();
	private stall?: ReturnType<typeof setTimeout>;
	private failed: (reason: unknown) => void;
	private stallMs: number;

	constructor(failed: (reason: unknown) => void, stall = stallMs) {
		this.failed = failed;
		this.stallMs = stall;
	}

	/**
	 * Answers the reply, or nothing where the command failed or was not sent. `ready` gives the command what it still needs.
	 */
	add(command: Command, send: Send, ready?: Promise<unknown>): Promise<Reply | undefined> {
		ready?.catch(() => {}); // told at its turn
		const last = this.waiting.at(-1);
		const merged = last && merge(last.command, command);
		if (merged) {
			last.command = merged;
			return Promise.resolve(undefined);
		}
		const { promise, resolve: answer } = Promise.withResolvers<Reply | undefined>();
		this.waiting.push({ command, send, ready, answer });
		this.next();
		return promise;
	}

	/** Takes back a command that was not sent yet, and tells whether it could. */
	cancel(command: Command): boolean {
		const at = this.waiting.findIndex((entry) => entry.command === command);
		if (at < 0) return false;
		const [entry] = this.waiting.splice(at, 1);
		entry.answer();
		return true;
	}

	private next() {
		for (let entry = this.waiting[0]; entry; entry = this.waiting[0]) {
			const scrolls = [entry, ...this.sent].every(({ command }) => command.action === "scroll");
			if (this.sent.size >= (scrolls ? lanes : 1)) break;
			this.waiting.shift();
			this.sent.add(entry);
			void this.deliver(entry);
		}
		if (this.waiting.some(({ command }) => leaving.has(command.action)))
			this.stall ??= setTimeout(() => this.leave(), this.stallMs);
	}

	private async deliver(entry: Entry) {
		let reply: Reply | undefined;
		try {
			await entry.ready;
			if (this.sent.has(entry)) reply = await entry.send(entry.command);
		} catch (reason) {
			if (this.sent.has(entry)) this.failed(reason);
		}
		if (!this.sent.delete(entry)) return; // given up
		clearTimeout(this.stall);
		this.stall = undefined;
		entry.answer(reply);
		this.next();
	}

	/** Gives up what a page that no longer answers has not done, and leaves it. */
	private leave() {
		this.stall = undefined;
		const at = this.waiting.findIndex(({ command }) => leaving.has(command.action));
		const given = this.waiting.splice(0, at);
		// A mouse button pressed there is still down for the tab.
		const button = given.find(({ command }) => command.action === "mouse" && command.event !== "move");
		if (button?.command.action === "mouse" && button.command.event === "up") this.waiting.splice(1, 0, button);
		for (const entry of [...this.sent, ...given]) if (!this.waiting.includes(entry)) entry.answer();
		this.sent.clear();
		this.next();
	}
}

/** Two moves in a row, or two scrolls at one place, as one. */
function merge(last: Command, next: Command): Command | undefined {
	if (last.action === "mouse" && next.action === "mouse" && last.event === "move" && next.event === "move")
		return next;
	if (last.action === "scroll" && next.action === "scroll" && last.x === next.x && last.y === next.y)
		return { ...next, dx: last.dx + next.dx, dy: last.dy + next.dy };
}
