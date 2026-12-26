import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BrowserState, Command, Reply, Viewport } from "./protocol.ts";

export type Run = (command: Command) => Promise<Reply>;

// Requests for frames, and scrolls, under way at once: a round trip then delays each, but doesn't space them out.
const lanes = 3;

const input: ReadonlySet<Command["action"]> = new Set([
	"mouse",
	"scroll",
	"key",
	"type",
	"paste",
	"annotate",
	"inspect",
]);
/** What leaves the page as it is, and so is the way out of one that hangs. */
const leaving: ReadonlySet<Command["action"]> = new Set([
	"new",
	"navigate",
	"switch",
	"close",
	"back",
	"forward",
	"reload",
]);
const leaveMs = 300;

/** Input for one page, sent in order. `waiting` is a move or scroll not sent yet, which may still change. */
type Line = {
	last: Promise<unknown>;
	waiting?: { command: Command };
	scrolls: Set<Promise<void>>;
	/** Whether the person left the page: nothing more goes to it. */
	left: boolean;
};
const newLine = (): Line => ({ last: Promise.resolve(), scrolls: new Set(), left: false });

export function useBrowser(run: Run) {
	const pane = useRef<HTMLDivElement>(null);
	const [viewer] = useState(() => uuidv7());
	const [state, setState] = useState<BrowserState>();
	const [installation, setInstallation] = useState<string>();
	const [installing, setInstalling] = useState(false);
	const [error, setError] = useState("");
	const [connectionError, setConnectionError] = useState("");
	// Piggyback the latest measurement on the next poll. Layout isn't a user action:
	// it must not extend the idle timeout.
	const pendingSize = useRef<Viewport | undefined>(undefined);
	const poll = useEffectEvent((since?: number) => {
		const size = pendingSize.current;
		pendingSize.current = undefined;
		return run({ action: "state", since, pane: size, viewer });
	});
	useEffect(() => {
		let closed = false;
		const timers: ReturnType<typeof setTimeout>[] = [];
		let previous: BrowserState | undefined;
		// The server answers each request with the next frame. A hidden tab should neither stream nor keep the browser alive.
		async function tick(lane: number) {
			const start = performance.now();
			let interval = 250;
			if (!document.hidden && pane.current?.checkVisibility?.() !== false) {
				try {
					const reply = await poll(previous?.revision);
					if (closed) return;
					setConnectionError("");
					setInstallation(reply.installation);
					let next = reply.state;
					if (next?.active) {
						interval = 1000 / 60;
						if (next.active === previous?.active) {
							// Answers may overtake each other: an older one says nothing new (0: the stream just restarted).
							if (next.revision && next.revision < previous.revision) next = previous;
							else if (next.frame === undefined)
								next = { ...next, frame: previous.frame, revision: previous.revision };
						}
					}
					setState(next);
					previous = next;
				} catch (reason) {
					if (closed) return;
					interval = 1500;
					previous = undefined;
					setState(undefined);
					setConnectionError(String(reason));
				}
			}
			timers[lane] = setTimeout(tick, Math.max(0, interval - (performance.now() - start)), lane);
		}
		for (let lane = 0; lane < lanes; lane++) void tick(lane);
		return () => {
			closed = true;
			for (const timer of timers) clearTimeout(timer);
		};
	}, []);

	async function install() {
		setInstalling(true);
		setError("");
		try {
			await run({ action: "install" });
		} catch (reason) {
			setError(String(reason));
		} finally {
			setInstalling(false);
		}
	}

	const line = useRef(newLine());
	async function send(command: Command): Promise<Reply | undefined> {
		try {
			return await run(command);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : String(reason));
		}
	}
	/**
	 * Answers the reply, or nothing where the command failed, which the pane then says, or was not sent. `ready` gives the
	 * command what it still needs.
	 */
	function act(command: Command, ready?: Promise<unknown>): Promise<Reply | undefined> {
		if (leaving.has(command.action)) return leave(command);
		// The others are no input, and work where the page hangs.
		return input.has(command.action) ? enqueue(command, ready) : send(command);
	}
	/** Sends `command` after the input before it, but soon: what is still waiting then was meant for the page it leaves. */
	function leave(command: Command) {
		const before = line.current;
		line.current = newLine();
		const soon = new Promise((resolve) => setTimeout(resolve, leaveMs));
		const answer = Promise.race([before.last, soon]).then(() => {
			before.left = true;
			return send(command);
		});
		line.current.last = answer;
		return answer;
	}
	/** Keeps down, up and the typing after them in order. */
	function enqueue(command: Command, ready?: Promise<unknown>) {
		const mine = line.current;
		// Coalesce consecutive moves, and consecutive scrolls at one place, behind a slow round trip, never across a
		// click or key.
		const moving = command.action === "mouse" && command.event === "move";
		const last = mine.waiting?.command;
		if (moving && last?.action === "mouse") {
			mine.waiting!.command = command;
			return Promise.resolve(undefined);
		}
		if (command.action === "scroll" && last?.action === "scroll" && last.x === command.x && last.y === command.y) {
			mine.waiting!.command = { ...command, dx: last.dx + command.dx, dy: last.dy + command.dy };
			return Promise.resolve(undefined);
		}
		const { promise, resolve } = Promise.withResolvers<Reply | undefined>();
		const entry = { command };
		mine.waiting = moving || command.action === "scroll" ? entry : undefined;
		const failed = ready?.then(
			() => undefined,
			(reason: Error) => reason,
		);
		async function next() {
			if (mine.waiting === entry) mine.waiting = undefined;
			const reason = await failed;
			if (reason && !mine.left) setError(reason.message);
			resolve(reason || mine.left ? undefined : await send(entry.command));
		}
		mine.last = mine.last.then(async () => {
			if (command.action !== "scroll") {
				await Promise.all(mine.scrolls);
				return next();
			}
			// Scrolls add up in any order, so a few may be under way at once; whatever follows waits for them all.
			while (mine.scrolls.size >= lanes) await Promise.race(mine.scrolls);
			const sent = next().finally(() => mine.scrolls.delete(sent));
			mine.scrolls.add(sent);
		});
		return promise;
	}
	return { pane, pendingSize, state, installation, installing, install, act, error, setError, connectionError };
}
