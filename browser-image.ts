import { writeFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Page } from "playwright";
import { projectFile } from "./project-file.ts";
import type { Command, Point, Region, Reply } from "./protocol.ts";

function readImage({ x, y }: Point): string | Region | undefined {
	let image = document.elementFromPoint(x, y);
	while (image?.shadowRoot) {
		const child = image.shadowRoot.elementFromPoint(x, y);
		if (!child || child === image) break;
		image = child;
	}
	if (!(image instanceof HTMLImageElement) || !image.complete || !image.naturalWidth) return;
	// Bound the canvas allocation to the largest supported browser viewport.
	if (image.naturalWidth * image.naturalHeight <= 4096 * 4096) {
		const canvas = document.createElement("canvas");
		canvas.width = image.naturalWidth;
		canvas.height = image.naturalHeight;
		try {
			canvas.getContext("2d")!.drawImage(image, 0, 0);
			const data = canvas.toDataURL("image/png");
			const prefix = "data:image/png;base64,";
			if (data.startsWith(prefix)) return data.slice(prefix.length);
		} catch {
			// Cross-origin images can be displayed but taint the canvas.
		}
	}
	const bounds = image.getBoundingClientRect();
	return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

async function captureImage(page: Page, { x, y }: Point) {
	// Use Chromium's own canvas methods even if the page replaced them with script.
	const session = await page.context().newCDPSession(page);
	try {
		const { frameTree } = await session.send("Page.getFrameTree");
		const { executionContextId } = await session.send("Page.createIsolatedWorld", {
			frameId: frameTree.frame.id,
			worldName: "browser-image",
		});
		const { result, exceptionDetails } = await session.send("Runtime.callFunctionOn", {
			executionContextId,
			functionDeclaration: readImage.toString(),
			arguments: [{ value: { x, y } }],
			returnByValue: true,
		});
		const image: ReturnType<typeof readImage> = result.value;
		if (exceptionDetails || !image) throw new Error("No loaded image at this point");
		if (typeof image === "string") return image;
		return (await page.screenshot({ type: "png", clip: image, scale: "css" })).toString("base64");
	} finally {
		await session.detach();
	}
}

export async function imageAction(
	page: Page,
	command: Extract<Command, { action: "image" | "saveImage" }>,
	folder: string,
): Promise<Reply> {
	if (command.action === "image") return { png: await captureImage(page, command) };
	if (extname(command.path).toLowerCase() !== ".png") throw new Error("Image filename must end in .png");
	const path = await projectFile(folder, command.path, true);
	await writeFile(path, await captureImage(page, command), { encoding: "base64", flag: "wx" });
	return { result: command.path };
}
