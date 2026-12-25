import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BrowserState, Command, Reply, Viewport } from "./protocol.ts";
import { TabLine } from "./tab-line.ts";

export type Run = (command: Command) => Promise<Reply>;

// Requests for frames under way at once: a round trip then delays each, but doesn't space them out.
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
					const reply = await poll(previous?.frame ? previous.revision : undefined);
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

	const lines = useRef(new Map<string, TabLine>());
	const failed = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason));
	/**
	 * Answers the reply, or nothing where the command failed, which the pane then says, or was not sent. What is done in a
	 * tab waits its turn there, and `ready` gives it what it still needs.
	 */
	function act(command: Command, ready?: Promise<unknown>): Promise<Reply | undefined> {
		if (command.action === "switch" || !("tab" in command) || !command.tab)
			return run(command).catch((reason) => {
				failed(reason);
				return undefined;
			});
		const line = lines.current.get(command.tab) ?? new TabLine(failed);
		lines.current.set(command.tab, line);
		return line.add(command, run, ready);
	}
	/** Takes back what waits in a tab, and tells whether it was not sent yet. */
	const cancel = (command: Command & { tab: string }) => lines.current.get(command.tab)?.cancel(command) ?? false;
	return {
		pane,
		pendingSize,
		state,
		installation,
		installing,
		install,
		act,
		cancel,
		error,
		setError,
		connectionError,
	};
}
