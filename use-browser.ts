import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BrowserState, Command, Reply, Viewport } from "./protocol.ts";

export type Run = (command: Command) => Promise<Reply>;

export function useBrowser(run: Run) {
	const pane = useRef<HTMLDivElement>(null);
	const [state, setState] = useState<BrowserState>();
	const human = useRef(false);
	const [installation, setInstallation] = useState<string>();
	const [installing, setInstalling] = useState(false);
	const [error, setError] = useState("");
	const [connectionError, setConnectionError] = useState("");
	// Piggyback the latest measurement on the next poll. Layout isn't a user action:
	// it must neither take over from the agent nor extend the idle timeout.
	const pendingSize = useRef<Viewport | undefined>(undefined);
	const poll = useEffectEvent((since?: number) => {
		const size = pendingSize.current;
		pendingSize.current = undefined;
		return run({ action: "state", since, pane: size });
	});
	useEffect(() => {
		let closed = false;
		let timer: ReturnType<typeof setTimeout>;
		let previous: BrowserState | undefined;
		// Only one frame in flight. A hidden tab should neither stream nor keep the browser alive.
		async function tick() {
			const start = performance.now();
			let interval = 250;
			if (!document.hidden && pane.current?.checkVisibility?.() !== false) {
				try {
					const reply = await poll(previous?.revision);
					if (closed) return;
					setConnectionError("");
					setInstallation(reply.installation);
					let next = reply.state;
					human.current = next?.control === "human";
					if (next?.active) {
						interval = 1000 / 15;
						if (
							next.frame === undefined &&
							next.active === previous?.active &&
							next.revision === previous.revision
						)
							next = { ...next, frame: previous.frame };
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
			timer = setTimeout(tick, Math.max(0, interval - (performance.now() - start)));
		}
		void tick();
		return () => {
			closed = true;
			clearTimeout(timer);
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

	// Keep the initial down/up and subsequent typing in order across the takeover round trip.
	const queue = useRef(Promise.resolve());
	const waiting = useRef<{ command: Command }>(undefined);
	function act(command: Command, done?: (reply: Reply) => void) {
		// Coalesce consecutive moves, and consecutive scrolls at one place, behind a slow round trip, never across a
		// click or key.
		const moving = command.action === "mouse" && command.event === "move";
		const last = waiting.current?.command;
		if (moving && last?.action === "mouse") {
			waiting.current!.command = command;
			return;
		}
		if (command.action === "scroll" && last?.action === "scroll" && last.x === command.x && last.y === command.y) {
			waiting.current!.command = { ...command, dx: last.dx + command.dx, dy: last.dy + command.dy };
			return;
		}
		const entry = { command };
		waiting.current = moving || command.action === "scroll" ? entry : undefined;
		queue.current = queue.current
			.then(async () => {
				if (waiting.current === entry) waiting.current = undefined;
				const command = entry.command;
				if (moving && !human.current) return;
				if (command.action !== "resume" && !human.current) {
					await run({ action: "takeover" });
					human.current = true;
				}
				if (command.action === "takeover") return;
				const reply = await run(command);
				if (command.action === "resume") human.current = false;
				done?.(reply);
			})
			.catch((reason) => setError(String(reason)));
	}
	return { pane, pendingSize, state, installation, installing, install, act, error, setError, connectionError };
}
