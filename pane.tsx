import {
	AddIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CloseIcon,
	CodeIcon,
	ComputerIcon,
	DrawIcon,
	RefreshIcon,
	UploadFileIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { type Note, useAnnotations } from "./annotations.ts";
import { readPicture, writeCopied } from "./clipboard.ts";
import { copies } from "./keys.ts";
import styles from "./pane.module.css";
import { type Annotation, type BrowserState, type Command, type Panel, pasteLimit, type Reply } from "./protocol.ts";
import { bounds, type InTab, Screen } from "./screen.tsx";
import { type Run, useBrowser } from "./use-browser.ts";

type BrowserProps = { part: string; run: Run; send: (annotations: Annotation[], message: string) => Promise<void> };
type Tool = "annotate" | "files" | "elements" | Panel;
type Action = (command: Command) => Promise<Reply | undefined>;
const copyMs = 2000;

function target(value: string) {
	if (/^(https?:\/\/|about:blank$)/i.test(value)) return value;
	return /^(localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|$)/i.test(value) ? `http://${value}` : `https://${value}`;
}

function Navigation({ state, act }: { state: BrowserState; act: Action }) {
	const tab = state.tabs.find((t) => t.id === state.active);
	const [draft, setDraft] = useState<string>();
	return (
		<>
			<div className={styles.tabs}>
				{state.tabs.map((t) => (
					<div key={t.id} data-active={t.id === state.active}>
						<button
							type="button"
							title={t.url}
							aria-current={t.id === state.active}
							onClick={() => act({ action: "switch", tab: t.id })}
						>
							{t.title || (t.url === "about:blank" ? "New tab" : t.url)}
						</button>
						<button
							type="button"
							aria-label={`Close ${t.title || "tab"}`}
							onClick={() => act({ action: "close", tab: t.id })}
						>
							<CloseIcon size={14} />
						</button>
					</div>
				))}
				<button type="button" title="New tab" aria-label="New tab" onClick={() => act({ action: "new" })}>
					<AddIcon />
				</button>
			</div>
			<form
				className={styles.bar}
				onSubmit={async (e) => {
					e.preventDefault();
					if (!draft?.trim()) return;
					const url = target(draft.trim());
					if (await act(tab ? { action: "navigate", tab: tab.id, url } : { action: "new", url }))
						setDraft(undefined);
				}}
			>
				<button
					type="button"
					disabled={!tab}
					title="Back"
					aria-label="Back"
					onClick={() => act({ action: "back", tab: state.active })}
				>
					<ChevronLeftIcon />
				</button>
				<button
					type="button"
					disabled={!tab}
					title="Forward"
					aria-label="Forward"
					onClick={() => act({ action: "forward", tab: state.active })}
				>
					<ChevronRightIcon />
				</button>
				<button
					type="button"
					disabled={!tab}
					title="Reload"
					aria-label="Reload"
					onClick={() => act({ action: "reload", tab: state.active })}
				>
					<RefreshIcon size={17} />
				</button>
				<input
					aria-label="Address"
					placeholder="Enter a URL"
					autoComplete="off"
					spellCheck={false}
					inputMode="url"
					value={draft ?? (tab?.url === "about:blank" ? "" : (tab?.url ?? ""))}
					onChange={(e) => setDraft(e.target.value)}
					onFocus={(e) => e.target.select()}
					onKeyDown={(e) => {
						if (e.key === "Escape") {
							setDraft(undefined);
							e.currentTarget.blur();
						}
					}}
				/>
				<button type="submit" disabled={!draft?.trim()}>
					Go
				</button>
			</form>
		</>
	);
}

const presets = { Desktop: [1280, 800], Tablet: [768, 1024], Mobile: [390, 844] };
function Responsive({ state, act }: { state: BrowserState; act: Action }) {
	const { width, height } = state.viewport;
	return (
		<form
			className={styles.row}
			onSubmit={(event) => {
				event.preventDefault();
				const data = new window.FormData(event.currentTarget);
				act({ action: "resize", width: Number(data.get("width")), height: Number(data.get("height")) });
			}}
		>
			<button type="button" aria-pressed={state.fitPane} onClick={() => act({ action: "fit" })}>
				Fit pane
			</button>
			{Object.entries(presets).map(([name, [w, h]]) => (
				<button
					type="button"
					key={name}
					aria-pressed={!state.fitPane && width === w && height === h}
					onClick={() => act({ action: "resize", width: w, height: h })}
				>
					{name}
				</button>
			))}
			<input type="number" min="100" max="4096" required aria-label="Width" name="width" defaultValue={width} />×
			<input type="number" min="100" max="4096" required aria-label="Height" name="height" defaultValue={height} />
			<button type="submit">Apply</button>
			<button type="button" onClick={() => act({ action: "resize", width: height, height: width })}>
				Rotate
			</button>
		</form>
	);
}

function Files({ act }: { act: Action }) {
	const [direction, setDirection] = useState<"upload" | "download">("upload");
	const [success, setSuccess] = useState(false);
	return (
		<form
			className={styles.row}
			onChange={() => setSuccess(false)}
			onSubmit={async (e) => {
				e.preventDefault();
				const data = new window.FormData(e.currentTarget);
				const [selector, path] = [String(data.get("selector")), String(data.get("path"))];
				if (await act({ action: direction, selector, path })) setSuccess(true);
			}}
		>
			<select
				aria-label="Transfer direction"
				value={direction}
				onChange={(e) => setDirection(e.target.value === "download" ? "download" : "upload")}
			>
				<option value="upload">Upload</option>
				<option value="download">Download</option>
			</select>
			<input
				required
				aria-label="Selector"
				name="selector"
				placeholder={direction === "upload" ? "File input selector" : "Download link selector"}
			/>
			<input required aria-label="Project path" name="path" placeholder="Project-relative path" />
			<button type="submit">Transfer</button>
			{success && <span>Done</span>}
		</form>
	);
}

function Pin({
	note,
	index,
	state,
	edit,
	selected,
}: {
	note: Note;
	index: number;
	state: BrowserState;
	edit: () => void;
	selected: boolean;
}) {
	const { region, scroll, url, viewport, comment } = note.annotation;
	if (
		note.tab !== state.active ||
		state.tabs.find((t) => t.id === state.active)?.url !== url ||
		viewport.width !== state.viewport.width ||
		viewport.height !== state.viewport.height
	)
		return null;
	const x = region.x + (scroll?.x ?? 0) - (state.scroll?.x ?? 0);
	const y = region.y + (scroll?.y ?? 0) - (state.scroll?.y ?? 0);
	return (
		<div className={styles.anchor} data-selected={selected} style={bounds({ ...region, x, y }, viewport)}>
			<button type="button" title={comment} aria-label={`Edit comment ${index}`} onClick={edit}>
				{index}
			</button>
		</div>
	);
}

export function BrowserPane({ part, run, send }: BrowserProps) {
	const {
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
		video,
		videoProblem,
	} = useBrowser(run);
	const feedback = useAnnotations(part);
	const { notes, draft, message, pins, busy: sending, change } = feedback;
	const [otherTool, setTool] = useState<Tool>();
	const tool = feedback.open ? "annotate" : otherTool;
	const [output, setOutput] = useState<{ tab: string; tool: Tool; text: string }>();
	const active = state?.active ?? "";
	const display = output && output.tab === active && output.tool === tool ? output.text : "";
	const [responsive, setResponsive] = useState(false);
	const dev = tool === "console" || tool === "errors" || tool === "network" || tool === "elements";
	const showNotes = tool === "annotate";
	const paused = state?.control === "paused";
	const size = state && `${state.viewport.width} × ${state.viewport.height}`;
	async function open(next?: Tool) {
		if (feedback.open !== (next === "annotate")) change({ open: next === "annotate" });
		setTool(next === "annotate" ? undefined : next);
		setOutput(undefined);
		if (next === "console" || next === "errors" || next === "network") {
			const reply = await act({ action: "diagnostics", panel: next });
			if (reply)
				setOutput({ tab: active, tool: next, text: Array.isArray(reply.result) ? reply.result.join("\n") : "" });
		}
	}
	async function interact(command: InTab) {
		if (command.action === "annotate" && (draft || sending)) return;
		if (command.action === "key" && copies(command.key)) return copy(command);
		const reply = await act({ ...command, tab: active });
		if (reply && command.action === "inspect")
			setOutput({ tab: active, tool: "elements", text: String(reply.result) });
		if (reply?.annotation) feedback.capture(active, reply.annotation);
	}
	/** The copy whose text is not in the person's clipboard yet. */
	const copying = useRef<Promise<Reply | undefined>>(undefined);
	/** How many copies there were, and which of them the person's clipboard has. */
	const copied = useRef({ count: 0, written: 0 });
	async function copy(command: Extract<Command, { action: "key" }>) {
		const mine = { ...command, tab: active, revision: state?.revision };
		const number = ++copied.current.count;
		const before = copying.current;
		const reply = act(mine);
		// A paste waits for it only so long, and gets nothing then. A cut may already have been made, so its text still counts.
		const { promise: soon, resolve } = Promise.withResolvers<Reply | undefined>();
		const done = () => {
			if (copying.current === soon) copying.current = undefined;
		};
		const slow = "The page is slow to answer. What you copied is not in your clipboard yet.";
		const late = setTimeout(() => {
			setError(cancel(mine) ? "Nothing was copied, because the page isn't answering." : slow);
			resolve(undefined);
			done();
		}, copyMs);
		copying.current = soon;
		const text = reply.then((reply) => {
			clearTimeout(late);
			setError((error) => (error === slow ? "" : error));
			// Where nothing was selected, the copy before it stands.
			resolve(reply && !reply.copied ? (before ?? reply) : reply);
			if (!reply?.copied || number < copied.current.written) return undefined;
			copied.current.written = number;
			return reply.copied;
		});
		try {
			await writeCopied(text);
		} catch (reason) {
			setError((reason as Error).message);
		}
		done();
	}
	function paste(text: string, file?: File) {
		const pending = copying.current;
		if (!text && !file && !pending) return;
		const command: Extract<Command, { action: "paste" }> = {
			action: "paste",
			tab: active,
			revision: state?.revision,
		};
		async function load() {
			const reply = await pending;
			if (pending && !reply) throw new Error("Nothing was pasted, because the copy just before it isn't done.");
			command.text = reply?.copied ?? text;
			const [length, limit] = [command.text.length, pasteLimit].map((n) => n.toLocaleString("en"));
			if (command.text.length > pasteLimit)
				throw new Error(
					`Nothing was pasted: the text has ${length} characters, and at most ${limit} fit in one paste.`,
				);
			if (!command.text && file) command.picture = await readPicture(file);
		}
		void act(command, load()); // queued now, so that what is typed next comes after it
	}
	async function submit() {
		try {
			await feedback.submit(send);
		} catch (reason) {
			setError(String(reason));
		}
	}
	return (
		<div className={styles.pane} ref={pane}>
			{(state?.error || videoProblem) && (
				<div className={styles.error} role="alert">
					{state?.error ?? videoProblem}
				</div>
			)}
			{error && (
				<div className={styles.error} role="alert">
					{error}
					<button type="button" aria-label="Dismiss" onClick={() => setError("")}>
						<CloseIcon />
					</button>
				</div>
			)}
			{!state || !feedback.ready ? (
				<div className={styles.empty}>
					<ComputerIcon size={28} />
					<span>{connectionError || installation || "Starting browser…"}</span>
					{installation !== undefined && (
						<button className={styles.primary} type="button" disabled={installing} onClick={install}>
							{installing ? "Installing…" : "Install Chromium"}
						</button>
					)}
				</div>
			) : (
				<>
					<Navigation key={`nav-${state.active}`} state={state} act={act} />
					<div className={styles.row}>
						<button
							type="button"
							title="Responsive mode"
							aria-label="Responsive mode"
							aria-pressed={responsive}
							onClick={() => setResponsive(!responsive)}
						>
							<ComputerIcon size={16} />
							{size}
						</button>
						<button
							type="button"
							aria-label="Annotate"
							aria-pressed={showNotes}
							onClick={() => open(showNotes ? undefined : "annotate")}
						>
							<DrawIcon size={16} />
							Annotate{pins.length > 0 && ` (${pins.length})`}
						</button>
						<button
							type="button"
							title="Developer tools"
							aria-label="Developer tools"
							aria-pressed={dev}
							onClick={() => open(dev ? undefined : "console")}
						>
							<CodeIcon />
						</button>
						<button
							type="button"
							title="File transfer"
							aria-label="File transfer"
							aria-pressed={tool === "files"}
							onClick={() => open(tool === "files" ? undefined : "files")}
						>
							<UploadFileIcon size={17} />
						</button>
					</div>
					{responsive && <Responsive key={size} state={state} act={act} />}
					{tool === "files" && <Files act={act} />}
					{state.frame && state.active ? (
						<Screen
							key={state.active}
							hover={state.control !== "agent"}
							video={video}
							viewport={state.viewport}
							pendingSize={state.fitPane && !showNotes ? pendingSize : undefined}
							mode={showNotes ? "annotate" : tool === "elements" ? "inspect" : undefined}
							action={interact}
							paste={paste}
						>
							{showNotes &&
								pins.map((note, i) => (
									<Pin
										key={note.id}
										note={note}
										state={state}
										selected={note.id === draft?.id}
										index={i + 1}
										edit={() => {
											if (!sending && !draft) change({ draft: note });
										}}
									/>
								))}
						</Screen>
					) : (
						<div className={styles.empty}>
							{state.active ? "Waiting for page…" : "No open tabs. Enter a URL or open a new tab."}
						</div>
					)}
					{dev && (
						<div className={styles.panel}>
							<div className={styles.row}>
								{(["console", "network", "errors", "elements"] as const).map((name) => (
									<button type="button" key={name} aria-pressed={tool === name} onClick={() => open(name)}>
										{name[0].toUpperCase() + name.slice(1)}
									</button>
								))}
								{tool !== "elements" && (
									<button type="button" aria-label="Refresh diagnostics" onClick={() => open(tool)}>
										<RefreshIcon size={16} />
									</button>
								)}
							</div>
							<pre>
								{display ||
									(tool === "elements"
										? "Click an element to inspect it."
										: "Refresh to check for new entries.")}
							</pre>
						</div>
					)}
					{showNotes && (
						<div className={styles.panel}>
							{feedback.warning && (
								<p role="alert">
									Browser storage unavailable or full. Keep this page open until you send your comments.
								</p>
							)}
							{feedback.missing >= 0 && (
								<p role="alert">
									Screenshot {feedback.missing + 1} is missing. Copy the comment and recreate it before
									sending.
								</p>
							)}
							{draft ? (
								<form
									key={draft.id}
									className={styles.row}
									onSubmit={(event) => {
										event.preventDefault();
										const comment = draft.annotation.comment.trim();
										if (!comment) return;
										const saved = { ...draft, annotation: { ...draft.annotation, comment } };
										change({ notes: pins.map((n) => (n.id === draft.id ? saved : n)), draft: null });
									}}
								>
									<textarea
										name="comment"
										required
										aria-label="Comment"
										placeholder="Describe the change…"
										value={draft.annotation.comment}
										onChange={(event) =>
											change({
												draft: {
													...draft,
													annotation: { ...draft.annotation, comment: event.target.value },
												},
											})
										}
									/>
									<button type="button" onClick={feedback.cancel}>
										Cancel
									</button>
									<button className={styles.primary} type="submit">
										Save comment
									</button>
								</form>
							) : (
								<>
									<p>Click an element or drag a region. Each comment includes a screenshot.</p>
									{notes.map((n, i) => (
										<div key={n.id} className={styles.note}>
											<button
												type="button"
												title={n.annotation.url}
												disabled={sending}
												onClick={() => change({ draft: n })}
											>
												{i + 1}. {n.annotation.comment}
											</button>
											<button
												type="button"
												disabled={sending}
												aria-label={`Delete comment ${i + 1}`}
												onClick={() => feedback.remove(n)}
											>
												<CloseIcon size={16} />
											</button>
										</div>
									))}
									{(notes.length > 0 || message) && (
										<div className={styles.row}>
											<textarea
												aria-label="Message to Pi"
												placeholder="Optional message…"
												value={message}
												disabled={sending}
												onChange={(e) => change({ message: e.target.value })}
											/>
											<button
												type="button"
												className={styles.primary}
												disabled={sending || !notes.length || feedback.missing >= 0}
												onClick={submit}
											>
												Send to Pi
											</button>
										</div>
									)}
								</>
							)}
						</div>
					)}
					<div className={styles.status} data-control={state.control}>
						<span>
							{paused
								? "Pi is paused"
								: state.control === "agent"
									? "Pi is using this browser"
									: "You and Pi share this browser"}
						</span>
						{paused ? (
							<button type="button" className={styles.primary} onClick={() => act({ action: "resume" })}>
								Resume
							</button>
						) : (
							<button type="button" onClick={() => act({ action: "pause" })}>
								Pause Pi
							</button>
						)}
					</div>
				</>
			)}
		</div>
	);
}
