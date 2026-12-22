import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, type Page } from "playwright";
import { imageAction } from "../browser-image.ts";

const svg =
	'<svg xmlns="http://www.w3.org/2000/svg" width="9" height="7"><rect width="9" height="7" fill="red"/></svg>';
const point = { x: 20, y: 20 };

async function checkPng(page: Page, png: string, width: number, height: number) {
	assert.match(png, /^iVBORw0KGgo/);
	const decoded = await page.evaluate(async (data) => {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		const bitmap = await createImageBitmap(new Blob([bytes]));
		const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
		ctx.drawImage(bitmap, 0, 0, 1, 1);
		return { width: bitmap.width, height: bitmap.height, pixel: [...ctx.getImageData(0, 0, 1, 1).data] };
	}, png);
	assert.deepEqual(decoded, { width, height, pixel: [255, 0, 0, 255] });
}

test("copy and save encode the loaded image at natural size without trusting page scripts or filenames", async (t) => {
	const browser = await chromium.launch({ channel: "chromium", chromiumSandbox: true });
	t.after(() => browser.close());
	const root = await mkdtemp(join(tmpdir(), "pi-roam-image-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const folder = join(root, "project");
	await mkdir(folder);
	const page = await browser.newPage();
	await page.setContent(`<div><template shadowrootmode="open">
		<img width="60" height="40" src="data:image/svg+xml,${encodeURIComponent(svg)}">
		</template></div><script>HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,ZmFrZQ=='</script>`);
	const { png } = await imageAction(page, { action: "image", ...point }, folder);
	await checkPng(page, png!, 9, 7);
	await assert.rejects(imageAction(page, { action: "image", x: 100, y: 100 }, folder), /No loaded image/);

	const save = (path: string) => imageAction(page, { action: "saveImage", path, ...point }, folder);
	assert.deepEqual(await save("picture.png"), { result: "picture.png" });
	await assert.rejects(save("picture.png"), /EEXIST/);
	assert.equal(await readFile(join(folder, "picture.png"), "base64"), png);
	await assert.rejects(save("picture.png.html"), /\.png/);
	await assert.rejects(save("missing/picture.png"), /ENOENT/);
	await symlink(root, join(folder, "link"), "junction");
	await assert.rejects(save("link/picture.png"), /inside the project/);
});

test("a tainted image falls back to its rendered bounds without a second request", async (t) => {
	const browser = await chromium.launch({ channel: "chromium", chromiumSandbox: true });
	t.after(() => browser.close());
	const page = await browser.newPage({ deviceScaleFactor: 2 });
	const requests: string[] = [];
	await page.route("**/*", (route) => {
		requests.push(route.request().url());
		return route.fulfill({ contentType: "image/svg+xml", body: svg });
	});
	const url = "http://127.0.0.1/image.svg";
	await page.setContent(`<img style="position:absolute;left:-10px" width="70" height="40" src="${url}">`);
	const { png } = await imageAction(page, { action: "image", ...point }, "");
	await checkPng(page, png!, 60, 40);
	assert.deepEqual(requests, [url]);
});
