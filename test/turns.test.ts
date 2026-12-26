import assert from "node:assert/strict";
import { test } from "node:test";
import { Turns } from "../turns.ts";

test("one input runs at a time, in order, and a failed one holds nobody up", async () => {
	const turns = new Turns();
	const steps: string[] = [];
	const input = (name: string) => async () => {
		steps.push(`${name} begins`);
		await new Promise((resolve) => setImmediate(resolve));
		steps.push(`${name} ends`);
		if (name === "b") throw new Error("b failed");
		return name;
	};
	const results = await Promise.allSettled(["a", "b", "c"].map((name) => turns.take(input(name))));
	assert.deepEqual(steps, ["a begins", "a ends", "b begins", "b ends", "c begins", "c ends"]);
	assert.deepEqual(
		results.map((result) => (result.status === "fulfilled" ? result.value : result.reason.message)),
		["a", "b failed", "c"],
	);
});

test("a hanging input refuses those behind it, the later ones at once, until it ends", async () => {
	const turns = new Turns(50);
	const hanging = Promise.withResolvers<void>();
	const first = turns.take(() => hanging.promise);
	let ran = 0;
	const next = () => turns.take(async () => ++ran);
	await assert.rejects(next(), /isn't answering/);
	const asked = performance.now();
	await assert.rejects(next(), /isn't answering/);
	assert.ok(performance.now() - asked < 40);
	assert.equal(ran, 0, "nothing gets in between its events");
	hanging.resolve();
	await first;
	assert.equal(await next(), 1);
});

test("a wait that is part of an input lets the others go on after its limit", async () => {
	const turns = new Turns();
	const waiting = Promise.withResolvers<string>();
	const click = turns.take(() => waiting.promise, 1);
	assert.equal(await turns.take(async () => "typed"), "typed");
	waiting.resolve("clicked");
	assert.equal(await click, "clicked");
});

test("an input that keeps its turn in time has it to the end, and one that is late can't act", async () => {
	const turns = new Turns();
	const asked = Promise.withResolvers<void>();
	const steps: string[] = [];
	const kept = turns.take(async (keep) => {
		keep();
		await new Promise((resolve) => setTimeout(resolve, 20));
		steps.push("kept");
	}, 1);
	const late = turns.take(async (keep) => {
		await asked.promise;
		keep();
		steps.push("late");
	}, 1);
	await turns.take(async () => steps.push("next"));
	asked.resolve();
	await assert.rejects(late, /isn't answering/);
	await kept;
	assert.deepEqual(steps, ["kept", "next"]);
});
