import type { Page } from "playwright";
import { focusedFrame } from "./copied.ts";
import type { Picture } from "./protocol.ts";

type Pasted = { text?: string; picture?: { type: string; base64: string } };

// Runs in the page, and does what Chromium does with its clipboard: the page's own handler first, then one insertion.
function paste({ text, picture }: Pasted) {
	function place() {
		let focused = document.activeElement ?? document.body;
		while (focused.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
		const field = focused.matches("input, textarea");
		const anchor = getSelection()?.anchorNode;
		const at = anchor instanceof Element ? anchor : anchor?.parentElement;
		// Editors listen where the caret is, inside the element that has the focus.
		return { field, target: (!field && at && focused.contains(at) ? at : focused) as HTMLElement };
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
	const literal =
		field ||
		target.closest("[contenteditable=plaintext-only]") ||
		// As blocks, a line break at the end has a line for the caret.
		(getComputedStyle(target).whiteSpace.startsWith("pre") && !kept.endsWith("\n"));
	const spaced = (line: string) =>
		line
			.replace(/ {2}/g, "&nbsp; ")
			.replace(/^ | $/g, "&nbsp;")
			.replace(/\t/g, '<span style="white-space: pre">\t</span>');
	const lines = escaped.split("\n");
	const around = target.closest("p, li");
	const block = around?.parentElement?.isContentEditable ? around.localName : "div";
	const html = literal
		? escaped
		: lines.length === 1
			? spaced(escaped)
			: lines.map((line) => `<${block}>${spaced(line) || "<br>"}</${block}>`).join("");
	// The command says it inserted HTML or typed text. A terminal, for one, would take the latter for more input.
	const describe = (event: Event) => {
		for (const [name, value] of Object.entries(input)) Object.defineProperty(event, name, { value });
	};
	const area = target.matches("textarea") ? (target as HTMLTextAreaElement) : undefined;
	const { value, selectionStart, selectionEnd } = area ?? { value: "", selectionStart: 0, selectionEnd: 0 };
	addEventListener("input", describe, true);
	try {
		// As fast as Chromium's own paste. Inserting it as text takes seconds for long ones: line by line.
		document.execCommand("insertHTML", false, html);
	} catch {
		document.execCommand("insertText", false, text); // the page allows no HTML from scripts (Trusted Types)
	} finally {
		removeEventListener("input", describe, true);
	}
	// Inserted HTML leaves the caret before a line break at its end. (Less went in where the page limits the length.)
	const caret = selectionStart + kept.length;
	if (area?.value.length === value.length + kept.length - (selectionEnd - selectionStart))
		area.setSelectionRange(caret, caret);
}

/** Pastes into the page what a person's own clipboard has. The remote browser's clipboard stays as it is. */
export async function pasteInto(page: Page, text?: string, picture?: Picture): Promise<void> {
	const frame = await focusedFrame(page);
	await frame.evaluate(paste, {
		text,
		picture: picture && { type: picture.type, base64: Buffer.from(picture.bytes).toString("base64") },
	});
}
