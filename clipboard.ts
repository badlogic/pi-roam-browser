import type { Command, Point, Reply } from "./protocol.ts";
import type { Action } from "./use-browser.ts";

export function clipboard(act: Action, fail: (message: string) => void, interaction: () => number) {
	function request(command: Command) {
		return new Promise<Reply>((resolve, reject) => act(command, resolve, reject));
	}

	function report(error: unknown) {
		fail(`Clipboard: ${error instanceof Error ? error.message : String(error)}`);
	}

	async function copy(command: Command, cut = false) {
		try {
			// WebKit needs the write to start in the user's gesture. Resolve the
			// clipboard item's bytes when Chromium replies, not before calling write.
			const target = navigator.clipboard;
			if (!target?.write || typeof ClipboardItem === "undefined")
				throw new Error("Copy requires clipboard access in a secure window.");
			const reply = request(command);
			const origin = interaction();
			const type = command.action === "image" ? "image/png" : "text/plain";
			const data = reply.then(({ png, text }) => {
				if (png) return new Blob([Uint8Array.from(atob(png), (b) => b.charCodeAt(0))], { type });
				if (!text) throw new Error("No text selected.");
				return new Blob([text], { type });
			});
			await target.write([new ClipboardItem({ [type]: data })]);
			// Never remove the selection if permission was denied.
			if (cut) {
				const { text } = await reply;
				if (origin === interaction()) act({ action: "edit", operation: "deleteSelection", text });
			}
		} catch (error) {
			report(error);
		}
	}

	return {
		copy: () => copy({ action: "selection" }),
		cut: () => copy({ action: "selection" }, true),
		image: (point: Point) => copy({ action: "image", ...point }),
		address: async (url: string) => {
			try {
				await navigator.clipboard.writeText(url);
			} catch (error) {
				report(error);
			}
		},
		paste: async () => {
			try {
				const origin = interaction();
				const text = await navigator.clipboard.readText();
				if (text && origin === interaction()) act({ action: "edit", operation: "paste", text });
			} catch {
				fail("Clipboard access denied. Use the paste keyboard shortcut instead.");
			}
		},
		selectAll: () => act({ action: "edit", operation: "selectAll" }),
	};
}
