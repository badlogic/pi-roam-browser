import assert from "node:assert/strict";
import { test } from "node:test";
import { TabVideo } from "../video.ts";

test("a capture that a page load got in the way of starts again at the next poll; another failure waits", async () => {
	let error = "page.evaluate: Execution context was destroyed, most likely because of a navigation";
	let starts = 0;
	const capturer = {
		start: async () => {
			starts++;
			throw new Error(error);
		},
	};
	const video = new TabVideo(
		"tab",
		{} as never,
		capturer as never,
		() => {},
		() => 1,
	);
	await video.start();
	assert.equal(video.failed, undefined);
	await video.start();
	assert.equal(starts, 2);
	error = "the capture did not start";
	await video.start();
	assert.match(video.failed!, /did not start/);
	await video.start();
	assert.equal(starts, 3);
});
