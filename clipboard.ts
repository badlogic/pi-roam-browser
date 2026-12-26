/**
 * Puts the text `copied` answers into the person's clipboard, and leaves that alone where it answers none. To be called
 * in their key press itself: only then does a browser let a page write, and it waits for the text.
 */
export async function writeCopied(copied: Promise<string | undefined>): Promise<void> {
	const blob = copied.then((text) => {
		if (!text) throw new Error("Nothing was copied");
		return new Blob([text], { type: "text/plain" });
	});
	blob.catch(() => {}); // also where the browser refuses before it looks at the text
	try {
		await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
	} catch {
		if (await copied)
			throw new Error("The page copied the text, but your browser didn't let it into your own clipboard.");
	}
}
