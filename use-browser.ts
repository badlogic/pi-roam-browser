import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BrowserState, Command, Reply, Viewport } from "./protocol.ts";

export type Run = (command: Command) => Promise<Reply>;

// Requests for frames, and scrolls, under way at once: a round trip then delays each, but doesn't space them out.
const lanes = 3;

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

	// Keep down, up and the typing after them in order. A command may still need something, which `ready` gives it.
	const queue = useRef(Promise.resolve());
	const waiting = useRef<{ command: Command }>(undefined);
	const scrolls = useRef(new Set<Promise<void>>());
	/** Answers the reply, or nothing where the command failed, which the pane then says, or was merged into another. */
	function act(command: Command, ready?: Promise<unknown>): Promise<Reply | undefined> {
		// Coalesce consecutive moves, and consecutive scrolls at one place, behind a slow round trip, never across a
		// click or key.
		const moving = command.action === "mouse" && command.event === "move";
		const last = waiting.current?.command;
		if (moving && last?.action === "mouse") {
			waiting.current!.command = command;
			return Promise.resolve(undefined);
		}
		if (command.action === "scroll" && last?.action === "scroll" && last.x === command.x && last.y === command.y) {
			waiting.current!.command = { ...command, dx: last.dx + command.dx, dy: last.dy + command.dy };
			return Promise.resolve(undefined);
		}
		ready?.catch(() => {}); // reported at its turn, below
		const { promise, resolve } = Promise.withResolvers<Reply | undefined>();
		const entry = { command };
		waiting.current = moving || command.action === "scroll" ? entry : undefined;
		async function send() {
			if (waiting.current === entry) waiting.current = undefined;
			try {
				await ready;
				resolve(await run(entry.command));
			} catch (reason) {
				setError(reason instanceof Error ? reason.message : String(reason));
				resolve(undefined);
			}
		}
		queue.current = queue.current.then(async () => {
			if (command.action !== "scroll") {
				await Promise.all(scrolls.current);
				return send();
			}
			// Scrolls add up in any order, so a few may be under way at once; whatever follows waits for them all.
			while (scrolls.current.size >= lanes) await Promise.race(scrolls.current);
			const sent = send().finally(() => scrolls.current.delete(sent));
			scrolls.current.add(sent);
		});
		return promise;
	}
	return { pane, pendingSize, state, installation, installing, install, act, error, setError, connectionError };
}
