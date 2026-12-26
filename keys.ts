import type { Command } from "./protocol.ts";

/** A key press as the pane's browser reports it. */
export type KeyPress = Pick<
	KeyboardEvent,
	"key" | "keyCode" | "isComposing" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "getModifierState"
>;

const modifiers = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta"]);
// Keys whose text, if any, only the browser's input events tell.
const unnamed = new Set(["Dead", "Compose", "Process", "Unidentified"]);
// `KeyboardEvent.key` is a key's name ("Enter", "F1") or the text it gives ("a", "@", "´x").
const named = /^[A-Z][A-Za-z0-9]+$/;

/** Whether the text a press gives is typed. Else its modifiers make it a shortcut. */
function types(press: KeyPress, apple: boolean) {
	const { key, metaKey, ctrlKey, altKey } = press;
	if (metaKey) return false;
	if (apple) return !ctrlKey; // Option gives characters
	const altGraph = press.getModifierState("AltGraph");
	// AltGr may be reported as Ctrl+Alt, and on Windows both together are AltGr: another character than the key's own.
	if (ctrlKey && altKey) return altGraph || !/^[a-z\d ]$/i.test(key);
	return !ctrlKey && (!altKey || altGraph);
}

/**
 * Reads one field's key presses, in order, on an Apple device or another: the command each is for the remote page, or
 * nothing where the browser has to handle it. Its text then comes as the field's input: a dead key and what follows it,
 * an input method, a paste, the emoji picker.
 */
export function keyReader(apple: boolean) {
	let dead = false;
	return (press: KeyPress): Extract<Command, { action: "type" | "key" }> | undefined => {
		const { key, metaKey, ctrlKey, altKey, shiftKey } = press;
		// 229: an input method took the key. Safari says so of the Enter that ends a composition, after its end.
		if (press.isComposing || press.keyCode === 229 || modifiers.has(key)) return;
		const afterDead = dead;
		dead = key === "Dead";
		if (unnamed.has(key)) return;
		// A paste delivers the text of this person's clipboard. The remote browser's own is everyone's in the project.
		if (((metaKey || ctrlKey) && key.toLowerCase() === "v") || (shiftKey && key === "Insert")) return;
		if (apple && metaKey && ctrlKey && key === " ") return; // the emoji picker
		if (!named.test(key) && types(press, apple)) return afterDead ? undefined : { action: "type", text: key };
		// A Mac's own names: what they do depends on the system the remote browser runs on (`systemKey`).
		const [meta, alt] = apple ? ["Command", "Option"] : ["Meta", "Alt"];
		const chord = [ctrlKey && "Control", metaKey && meta, altKey && alt, shiftKey && "Shift", key];
		return { action: "key", key: chord.filter(Boolean).join("+") };
	};
}

/** Whether a person who presses `chord` copies or cuts, and means their own clipboard. */
export function copies(chord: string): boolean {
	return /^((Command|Control|Meta)\+([cx]|Insert)|Shift\+Delete)$/i.test(chord);
}

// What a Mac's editing keys are on Linux and Windows.
const elsewhere: Record<string, string> = {
	"Command+ArrowLeft": "Home",
	"Command+ArrowRight": "End",
	"Command+ArrowUp": "Control+Home",
	"Command+ArrowDown": "Control+End",
	"Command+Backspace": "Meta+Backspace", // has no key there: `pressKey` runs Chromium's own command
	"Option+ArrowLeft": "Control+ArrowLeft",
	"Option+ArrowRight": "Control+ArrowRight",
	"Option+Backspace": "Control+Backspace",
	"Option+Delete": "Control+Delete",
};

/** `chord` in the keys of the system the remote browser runs on (`platform`), where it says Command or Option. */
export function systemKey(chord: string, platform: NodeJS.Platform): string {
	if (platform === "darwin") return chord.replace("Command+", "Meta+").replace("Option+", "Alt+");
	const key = elsewhere[chord.replace("Shift+", "")];
	// Shift selects with an arrow. With a deleting key it means nothing on a Mac, but deletes more elsewhere.
	if (key) return chord.includes("Shift+Arrow") ? `Shift+${key}` : key;
	return chord.replace("Command+", "Control+").replace("Option+", "Alt+");
}
