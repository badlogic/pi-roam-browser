// Unsent browser feedback belongs to the person and conversation, not a mount of the pane.
import { arr, bool, map, nullable, num, obj, opt, type Static, str, uuidv7 } from "@earendil-works/pi-roam/v1";
import { plugin, slotOf, useHost, useMe, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useSyncExternalStore } from "react";
import { browserPlugin } from "./plugin.ts";
import type { Annotation } from "./protocol.ts";

const web = plugin(browserPlugin.name);
const point = { x: num(), y: num() };
const size = { width: num(), height: num() };
const note = obj({
	id: str(),
	tab: str(),
	annotation: obj({
		scroll: opt(obj(point)),
		url: str(),
		viewport: obj(size),
		region: obj({ ...point, ...size }),
		element: opt(str()),
		styles: opt(map(str())),
		comment: str(),
	}),
});
export type Note = Static<typeof note>;
const feedback = obj({ open: bool(), notes: arr(note), draft: nullable(note), message: str() });
type Feedback = Static<typeof feedback>;
const drafts = web.pageSlot<Feedback>("feedback", {
	initial: { open: false, notes: [], draft: null, message: "" },
	stored: { version: 1, schema: feedback, evict: "last" },
});
// Don't rewrite JPEGs on every keystroke. Under storage pressure keep words ahead of pictures.
const pictures = web.pageSlot<string | null>("feedback-image", {
	initial: null,
	stored: { version: 1, schema: nullable(str()) },
});
// A pending send survives a remount but must not lock out a fresh page after a reload.
const sending = web.pageSlot<boolean>("feedback-sending", { initial: false });
const unsaved = web.pageSlot<boolean>("feedback-unsaved", { initial: false });

export function useAnnotations(part: string) {
	const host = useHost();
	const store = slotOf(host, drafts, part);
	// Roam 1.10/1.11 expose Me but not the slot's own readiness signal.
	const me = useMe();
	const { ready: loaded } = store as typeof store & { ready?: () => boolean };
	const ready = useSyncExternalStore(store.subscribe, loaded ?? (() => me !== undefined));
	const value = useSyncExternalStore(store.subscribe, store.read);
	const pending = slotOf(host, sending, part);
	const busy = useSyncExternalStore(pending.subscribe, pending.read);
	const [warning, warn] = usePageSlot(unsaved, part);
	const { notes, draft } = value;
	const adding = draft && !notes.some((n) => n.id === draft.id);
	const pins = adding ? [...notes, draft] : notes;
	function image(n: Note) {
		return slotOf(host, pictures, `${part}:${n.id}`);
	}
	// Read restored images into page memory before another capture could evict them from disk.
	const missing = ready ? pins.findIndex((n) => !image(n).read()) : -1;
	function change(patch: Partial<Feedback>) {
		const next = { ...store.read(), ...patch };
		if (!next.notes.length && !next.draft && !next.message) {
			warn(false);
			if (!next.open) return store.remove();
		}
		if (!store.set(next)) warn(true);
	}
	function capture(tab: string, { screenshot, ...annotation }: Annotation) {
		// A second click's reply can arrive after the first editor has opened.
		if (store.read().draft || pending.read()) return;
		const next = { id: uuidv7(), tab, annotation };
		if (!image(next).set(screenshot)) warn(true);
		change({ draft: next });
	}
	function cancel() {
		if (adding) image(draft).remove();
		change({ draft: null });
	}
	function remove(n: Note) {
		image(n).remove();
		change({ notes: notes.filter((item) => item.id !== n.id) });
	}
	async function submit(send: (annotations: Annotation[], message: string) => Promise<void>) {
		if (pending.read() || draft || !notes.length) return;
		pending.set(true);
		try {
			const annotations = notes.map((n, index) => {
				const screenshot = image(n).read();
				if (!screenshot)
					throw new Error(`Screenshot ${index + 1} is no longer available. Recreate that comment before sending.`);
				return { ...n.annotation, screenshot };
			});
			await send(annotations, value.message.trim());
			for (const n of notes) image(n).remove();
			store.remove();
			warn(false);
		} finally {
			pending.set(false);
		}
	}
	return { ...value, ready, pins, busy, warning, missing, change, capture, cancel, remove, submit };
}
