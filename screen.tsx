import { type PointerEvent, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { keyReader } from "./keys.ts";
import styles from "./pane.module.css";
import type { Command, Point, Region, Viewport } from "./protocol.ts";
import { pagePoint, useTouch } from "./touch.ts";
import type { VideoSink } from "./video-sink.ts";

/** What a person does in the tab they see. */
export type InTab = Extract<Command, { action: "mouse" | "scroll" | "key" | "type" | "annotate" | "inspect" }>;

type ScreenProps = {
	/** Where the tab's video is decoded. */
	video: VideoSink;
	viewport: Viewport;
	pendingSize?: React.RefObject<Viewport | undefined>;
	mode: "annotate" | "inspect" | undefined;
	/** Whether the mouse hovers on the page: not while Pi acts there, whose own hovering it would undo. */
	hover: boolean;
	action: (command: InTab) => void;
	paste: (text: string, picture?: File) => void;
	children: ReactNode;
};

function rectangle(a: Point, b: Point): Region {
	return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function bounds(region: Region, viewport: Viewport) {
	return {
		left: `${(100 * region.x) / viewport.width}%`,
		top: `${(100 * region.y) / viewport.height}%`,
		width: `${(100 * region.width) / viewport.width}%`,
		height: `${(100 * region.height) / viewport.height}%`,
	};
}

export function Screen({ video, viewport, pendingSize, mode, hover, action, paste, children }: ScreenProps) {
	const stage = useRef<HTMLDivElement>(null);
	const surface = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	const [readKey] = useState(() => keyReader(/^(Mac|iPhone|iPad|iPod)/.test(navigator.platform)));
	const canvas = useRef<HTMLCanvasElement>(null);
	useLayoutEffect(() => {
		video.attach(canvas.current ?? undefined);
		return () => video.attach(undefined);
	}, [video]);
	const [height, setHeight] = useState<number>();
	// Container query lengths can resolve to zero while Pi creates the split.
	useLayoutEffect(() => {
		const observer = new ResizeObserver(([{ contentRect }]) => {
			const { width, height } = contentRect;
			setHeight(height);
			if (!pendingSize || !width || !height) return;
			const clamp = (n: number) => Math.min(4096, Math.max(100, Math.round(n)));
			pendingSize.current = { width: clamp(width), height: clamp(height) };
		});
		observer.observe(stage.current!);
		return () => {
			observer.disconnect();
			if (pendingSize) pendingSize.current = undefined;
		};
	}, [pendingSize]);
	const start = useRef<Point | null>(null);
	const held = useRef<"left" | "middle" | "right">("left");
	const [selection, setSelection] = useState<Region>();
	function press(
		phase: "down" | "move" | "up" | "cancel",
		client: Point,
		button: "left" | "middle" | "right" = "left",
	) {
		if (phase !== "down" && !start.current && !(hover && !mode && phase === "move")) return;
		const at = pagePoint(client, surface.current!, viewport);
		if (phase === "down") {
			start.current = at;
			held.current = button;
			// Input methods open their window at the field: about where the text goes.
			const { left, top } = bounds({ ...at, width: 0, height: 0 }, viewport);
			Object.assign(field.current!.style, { left, top });
			field.current!.focus({ preventScroll: true });
		}
		if (!mode) {
			action({ action: "mouse", event: phase === "cancel" ? "up" : phase, ...at, button });
		} else if (phase === "cancel") {
			setSelection(undefined);
		} else if (mode === "inspect") {
			if (phase === "up") action({ action: "inspect", ...at });
		} else {
			const region = rectangle(start.current!, at);
			if (phase === "up") {
				action({ action: "annotate", ...(region.width > 3 && region.height > 3 ? region : at) });
				setSelection(undefined);
			} else setSelection(region);
		}
		if (phase === "up" || phase === "cancel") start.current = null;
	}
	/** Types what the browser put into the field. */
	function takeText() {
		const text = field.current!.value;
		field.current!.value = "";
		if (text) action({ action: "type", text });
	}
	// Another tab may come up while a button is held: the one it was pressed in still gets its release.
	const release = useEffectEvent(() => {
		if (start.current && !mode) action({ action: "mouse", event: "up", ...start.current, button: held.current });
	});
	useEffect(() => () => release(), []);
	const { view, handlers } = useTouch({ stage, surface, viewport, picking: mode !== undefined, press, action });
	function pointer(event: PointerEvent<HTMLDivElement>, phase: "down" | "move" | "up" | "cancel") {
		if (event.pointerType === "touch") return; // the stage's handlers take fingers
		if (phase === "down") event.currentTarget.setPointerCapture?.(event.pointerId);
		const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
		press(phase, { x: event.clientX, y: event.clientY }, button);
	}
	return (
		<div ref={stage} className={styles.stage} {...handlers}>
			<div
				className={styles.screen}
				style={{
					width: viewport.width * Math.min(1, (height || viewport.height) / viewport.height),
					maxWidth: "100%",
					aspectRatio: `${viewport.width}/${viewport.height}`,
					transform: view.zoom > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` : undefined,
				}}
			>
				<div
					ref={surface}
					role="application"
					aria-label="Interactive browser"
					className={styles.input}
					data-mode={mode}
					onPointerDown={(e) => pointer(e, "down")}
					onPointerMove={(e) => pointer(e, "move")}
					onPointerUp={(e) => pointer(e, "up")}
					onPointerCancel={(e) => pointer(e, "cancel")}
					onMouseDown={(e) => e.preventDefault()} // the field keeps the focus
					onContextMenu={(e) => e.preventDefault()}
					onWheel={(e) => {
						const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.height : 1;
						const at = pagePoint({ x: e.clientX, y: e.clientY }, e.currentTarget, viewport);
						action({ action: "scroll", ...at, dx: e.deltaX * scale, dy: e.deltaY * scale });
					}}
					onKeyDown={(e) => {
						if (mode) return;
						const command = readKey(e.nativeEvent);
						if (command) {
							if (e.key === "Escape") field.current!.blur();
							e.preventDefault();
							e.stopPropagation();
							action(command);
						}
					}}
					onPaste={(e) => {
						if (mode) return;
						e.preventDefault();
						const text = e.clipboardData.getData("text/plain");
						const picture = [...e.clipboardData.files].find(({ type }) => /^image\/(png|jpeg)$/.test(type));
						paste(text, picture);
					}}
				>
					<textarea
						ref={field}
						className={styles.keys}
						aria-label="Type into the page"
						// Tapping the page must not open a phone's keyboard: nothing here knows whether a text field was tapped.
						inputMode="none"
						autoCapitalize="off"
						autoComplete="off"
						autoCorrect="off"
						spellCheck={false}
						readOnly={mode !== undefined}
						onFocus={(e) => {
							// A text field with the focus always matches :focus-visible, also after a click. So this marks it
							// itself where Tab came here from another element. Without either, the window got its focus back.
							if (start.current || e.relatedTarget)
								e.currentTarget.toggleAttribute("data-tabbed", !start.current);
						}}
						onInput={(e) => {
							if (!(e.nativeEvent as InputEvent).isComposing) takeText();
						}}
						onCompositionEnd={takeText}
					/>
					<canvas
						ref={canvas}
						role="img"
						aria-label="Browser page"
						// A frame of another shape (a page not yet at this pane's size) is scaled evenly, never squashed.
						style={{
							display: "block",
							width: "100%",
							height: "100%",
							objectFit: "contain",
							pointerEvents: "none",
						}}
					/>
				</div>
				{selection && <div className={styles.region} style={bounds(selection, viewport)} />}
				{children}
			</div>
		</div>
	);
}
