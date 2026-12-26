import { type Picture, pictureLimit } from "./protocol.ts";

/** A pasted picture as the page gets it: as it is, or as a JPEG where it is too large. */
export async function readPicture(file: File): Promise<Picture> {
	if (file.size <= pictureLimit)
		return { type: file.type as Picture["type"], bytes: new Uint8Array(await file.arrayBuffer()) };
	const bitmap = await createImageBitmap(file);
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
	const context = canvas.getContext("2d")!;
	context.fillStyle = "white"; // a JPEG has no transparency
	context.fillRect(0, 0, bitmap.width, bitmap.height);
	context.drawImage(bitmap, 0, 0);
	for (const quality of [0.9, 0.75, 0.5]) {
		const type = "image/jpeg";
		const jpeg = await canvas.convertToBlob({ type, quality });
		if (jpeg.size <= pictureLimit) return { type, bytes: new Uint8Array(await jpeg.arrayBuffer()) };
	}
	throw new Error("Nothing was pasted: the picture is over 1 MB, also as a JPEG.");
}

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
