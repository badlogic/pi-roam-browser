import assert from "node:assert/strict";
import { test } from "node:test";
import { type KeyPress, keyReader, systemKey } from "../keys.ts";

type Held = "ctrl" | "alt" | "meta" | "shift" | "altGraph";

function press(key: string, ...held: Held[]): KeyPress {
	return {
		key,
		keyCode: 0,
		isComposing: false,
		ctrlKey: held.includes("ctrl"),
		altKey: held.includes("alt"),
		metaKey: held.includes("meta"),
		shiftKey: held.includes("shift"),
		getModifierState: (name) => name === "AltGraph" && held.includes("altGraph"),
	};
}

/** What one press alone is on a Mac or another device: its text, its shortcut in brackets, or the browser's to handle. */
function read(device: "mac" | "other", key: string, ...held: Held[]) {
	const command = keyReader(device === "mac")(press(key, ...held));
	if (command?.action === "type") return command.text;
	return command?.action === "key" ? `[${command.key}]` : "browser";
}

test("Option on a Mac types its characters, on German, Austrian and US layouts", () => {
	for (const key of [..."@€[]{}|~«å∂\u00a0"]) assert.equal(read("mac", key, "alt"), key);
	for (const key of [..."\\»Å"]) assert.equal(read("mac", key, "alt", "shift"), key);
});

test("AltGr types its characters, whether it is reported as itself, as Ctrl+Alt or as both", () => {
	for (const key of [..."@€[]{}|~\\µął"]) {
		assert.equal(read("other", key, "altGraph"), key);
		assert.equal(read("other", key, "ctrl", "alt", "altGraph"), key);
		assert.equal(read("other", key, "ctrl", "alt"), key);
	}
});

test("letters, umlauts, capitals and emoji are typed", () => {
	for (const device of ["mac", "other"] as const) {
		for (const key of ["a", "ö", "ß", "é", " ", "+", "😀", "´x"]) assert.equal(read(device, key), key);
		assert.equal(read(device, "Ö", "shift"), "Ö");
	}
});

test("shortcuts and named keys stay keys", () => {
	for (const key of ["a", "c", "x", "z"]) {
		assert.equal(read("mac", key, "meta"), `[Command+${key}]`);
		assert.equal(read("mac", key, "ctrl"), `[Control+${key}]`);
		assert.equal(read("other", key, "ctrl"), `[Control+${key}]`);
		assert.equal(read("other", key, "alt"), `[Alt+${key}]`);
		assert.equal(read("other", key, "ctrl", "alt"), `[Control+Alt+${key}]`);
	}
	assert.equal(read("mac", "Z", "meta", "shift"), "[Command+Shift+Z]");
	assert.equal(read("other", "a", "meta"), "[Meta+a]");
	for (const device of ["mac", "other"] as const) {
		for (const key of ["ArrowLeft", "ArrowRight", "Backspace"])
			assert.equal(read(device, key, "alt"), `[${device === "mac" ? "Option" : "Alt"}+${key}]`);
		assert.equal(read(device, "Tab", "shift"), "[Shift+Tab]");
		assert.equal(read(device, "Enter"), "[Enter]");
		assert.equal(read(device, "F5"), "[F5]");
	}
});

test("modifiers, dead keys, input methods, paste and the emoji picker are left to the browser", () => {
	for (const key of ["Shift", "Control", "Alt", "AltGraph", "Meta", "Dead", "Process", "Unidentified"])
		assert.equal(read("mac", key), "browser");
	assert.equal(read("mac", "v", "meta"), "browser");
	assert.equal(read("other", "v", "ctrl"), "browser");
	assert.equal(read("mac", " ", "ctrl", "meta"), "browser");
	assert.equal(keyReader(true)({ ...press("e"), isComposing: true }), undefined);
	assert.equal(keyReader(true)({ ...press("Enter"), keyCode: 229 }), undefined);
});

test("the character after a dead key is the browser's too, the next one is not", () => {
	const reads = keyReader(false);
	const keys = [press("Dead"), press("Shift", "shift"), press("E", "shift"), press("e")];
	assert.deepEqual(keys.map(reads), [undefined, undefined, undefined, { action: "type", text: "e" }]);
	reads(press("Dead"));
	assert.deepEqual(reads(press("Backspace")), { action: "key", key: "Backspace" });
	assert.deepEqual(reads(press("e")), { action: "type", text: "e" });
});

test("a Mac's shortcuts do the same in a browser on Linux, and stay as they are on a Mac", () => {
	const linux = (chord: string) => systemKey(chord, "linux");
	assert.equal(linux("Command+a"), "Control+a");
	assert.equal(linux("Command+Shift+Z"), "Control+Shift+Z");
	assert.equal(linux("Command+ArrowLeft"), "Home");
	assert.equal(linux("Command+Shift+ArrowRight"), "Shift+End");
	assert.equal(linux("Command+Shift+ArrowUp"), "Shift+Control+Home");
	assert.equal(linux("Command+Backspace"), "Meta+Backspace");
	assert.equal(linux("Option+ArrowLeft"), "Control+ArrowLeft");
	assert.equal(linux("Option+Shift+ArrowRight"), "Shift+Control+ArrowRight");
	assert.equal(linux("Option+Backspace"), "Control+Backspace");
	assert.equal(linux("Option+Shift+Delete"), "Control+Delete");
	for (const chord of ["Enter", "Meta+a", "Alt+ArrowLeft", "Control+a"]) assert.equal(linux(chord), chord);
	assert.equal(systemKey("Command+Shift+z", "darwin"), "Meta+Shift+z");
	assert.equal(systemKey("Option+ArrowLeft", "darwin"), "Alt+ArrowLeft");
});
