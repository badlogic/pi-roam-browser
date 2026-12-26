import type { Frame, Page } from "playwright";
import { atFocus } from "./copied.ts";
import type { Picture } from "./protocol.ts";

type Pasted = { text?: string; picture?: { type: string; base64: string } };

// Runs in the page, and does what Chromium does with its clipboard: the page's own handler first, then one insertion.
function paste(_focused: Node, { text, picture }: Pasted) {
	function place() {
		let focused = document.activeElement ?? document.body;
		while (focused.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
		const field = focused.matches("input, textarea");
		const anchor = getSelection()?.anchorNode;
		const at = anchor instanceof Element ? anchor : anchor?.parentElement;
		// Editors listen where the caret is, inside the element that has the focus.
		return { field, target: (!field && at && focused.contains(at) ? at : focused) as HTMLElement };
	}
	/** Whether nothing follows the selection in its block. */
	function atEnd(block: Element) {
		while (getComputedStyle(block).display.startsWith("inline") && block.parentElement) block = block.parentElement;
		const rest = getSelection()!.getRangeAt(0).cloneRange();
		rest.collapse(false);
		rest.setEnd(block, block.childNodes.length);
		return String(rest) === "";
	}
	/** `html` as a page takes it that wants only trusted HTML from scripts, where it lets anyone say so. */
	function trusted(html: string) {
		type Policy = { createHTML: (html: string) => string };
		const { trustedTypes } = window as { trustedTypes?: { createPolicy: (name: string, policy: Policy) => Policy } };
		try {
			const policy = trustedTypes?.createPolicy(`paste-${Math.random()}`, { createHTML: (html) => html });
			return policy?.createHTML(html) ?? html;
		} catch {
			return html;
		}
	}
	const data = new DataTransfer();
	if (text) data.setData("text/plain", text);
	if (picture) {
		const bytes = Uint8Array.from(atob(picture.base64), (char) => char.charCodeAt(0));
		data.items.add(new File([bytes], `image.${picture.type.slice(6)}`, { type: picture.type }));
	}
	const bubbles = { bubbles: true, cancelable: true, composed: true };
	const taken = !place().target.dispatchEvent(new ClipboardEvent("paste", { ...bubbles, clipboardData: data }));
	const { field, target } = place();
	if (taken || !text || (field ? (target as HTMLInputElement).readOnly : !target.isContentEditable)) return;
	const input = { inputType: "insertFromPaste", data: field ? text : null, dataTransfer: field ? null : data };
	if (!target.dispatchEvent(new InputEvent("beforeinput", { ...bubbles, ...input }))) return;

	const kept = text.replace(/\r\n?/g, "\n");
	const oneLine = target.matches("input") ? kept.replace(/\n+$/, "").replace(/\n/g, " ") : kept;
	const escaped = oneLine.replace(/&/g, "&amp;").replace(/</g, "&lt;");
	const literal = field || getComputedStyle(target).whiteSpace.startsWith("pre"); // as with plaintext-only, by default
	// A line break at the end of a block shows no line for the caret, unless another one follows.
	const open = literal && !field && kept.endsWith("\n") && atEnd(target) ? "\n" : "";
	const spaced = (line: string) =>
		line
			.replace(/ {2}/g, "&nbsp; ")
			.replace(/^ | $/g, "&nbsp;")
			.replace(/\t/g, '<span style="white-space: pre">\t</span>');
	const lines = escaped.split("\n");
	const around = target.closest("p, li");
	const block = around?.parentElement?.isContentEditable ? around.localName : "div";
	const html = literal
		? escaped + open
		: lines.length === 1
			? spaced(escaped)
			: lines.map((line) => `<${block}>${spaced(line) || "<br>"}</${block}>`).join("");
	// The command says it inserted HTML or typed text. A terminal, for one, would take the latter for more input.
	let described: object = input;
	const describe = (event: Event) => {
		for (const [name, value] of Object.entries(described)) Object.defineProperty(event, name, { value });
	};
	const area = target.matches("textarea") ? (target as HTMLTextAreaElement) : undefined;
	const { value, selectionStart, selectionEnd } = area ?? { value: "", selectionStart: 0, selectionEnd: 0 };
	addEventListener("input", describe, true);
	try {
		// As fast as Chromium's own paste. Inserting it as text takes seconds for long ones: line by line.
		document.execCommand("insertHTML", false, trusted(html));
	} catch {
		// The page allows no HTML from scripts at all. Each line then has its own event, with its own text.
		described = { inputType: input.inputType };
		document.execCommand("insertText", false, text);
	} finally {
		removeEventListener("input", describe, true);
	}
	// Inserted HTML leaves the caret before a line break at its end. (Less went in where the page limits the length.)
	const caret = selectionStart + kept.length;
	if (area?.value.length === value.length + kept.length - (selectionEnd - selectionStart))
		area.setSelectionRange(caret, caret);
}

/**
 * Pastes into the page what a person's own clipboard has, once `ready` found nothing against it. The remote browser's
 * clipboard stays as it is.
 */
export async function pasteInto(
	page: Page,
	ready: (frames: Frame[]) => void,
	text?: string,
	picture?: Picture,
): Promise<void> {
	const pasted: Pasted = {
		text,
		picture: picture && { type: picture.type, base64: Buffer.from(picture.bytes).toString("base64") },
	};
	await atFocus(page, (focused, frames) => {
		ready(frames);
		return focused.evaluate(paste, pasted);
	});
}
