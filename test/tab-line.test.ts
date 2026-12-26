import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command, Reply } from "../protocol.ts";
import { TabLine } from "../tab-line.ts";

const type = (text: string): Command => ({ action: "type", text });
const mouse = (event: "down" | "up" | "move", x = 0): Command => ({ action: "mouse", event, x, y: 0 });
const scroll = (dy: number, x = 0): Command => ({ action: "scroll", x, y: 0, dx: 0, dy });

/** A tab whose page answers each command when the test says so. */
function tab(stallMs?: number) {
	const sent: { command: Command; answer: (reply: Reply) => void; fail: (reason: Error) => void }[] = [];
	const failures: unknown[] = [];
	const line = new TabLine((reason) => failures.push(reason), stallMs);
	const add = (command: Command, ready?: Promise<unknown>) =>
		line.add(
			command,
			(command) => {
				const { promise, resolve: answer, reject: fail } = Promise.withResolvers<Reply>();
				sent.push({ command, answer, fail });
				return promise;
			},
			ready,
		);
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	return { sent, failures, add, settle, commands: () => sent.map(({ command }) => command) };
}

test("each command waits for the one before, and a failed one holds nothing up", async () => {
	const { sent, failures, add, settle, commands } = tab();
	const ready = Promise.withResolvers<void>();
	const answers = [add(type("a")), add(type("b"), ready.promise), add(type("c"), Promise.reject(new Error("no")))];
	const last = add(type("d"));
	await settle();
	assert.deepEqual(commands(), [type("a")]);
	sent[0].fail(new Error("a failed"));
	await settle();
	assert.equal(sent.length, 1);
	ready.resolve();
	await settle();
	sent[1].answer({ result: "b" });
	await settle();
	sent[2].answer({ result: "d" });
	assert.deepEqual(await Promise.all([...answers, last]), [undefined, { result: "b" }, undefined, { result: "d" }]);
	assert.deepEqual(commands(), [type("a"), type("b"), type("d")]);
	assert.deepEqual(failures.map(String), ["Error: a failed", "Error: no"]);
});

test("moves and scrolls that wait become one, and three scrolls may be under way", async () => {
	const { sent, add, settle, commands } = tab();
	for (const x of [1, 2, 3]) void add(mouse("move", x));
	for (const [dy, x] of [
		[1, 1],
		[1, 2],
		[1, 3],
		[1, 4],
		[2, 4],
	])
		void add(scroll(dy, x));
	void add(type("a"));
	await settle();
	assert.deepEqual(commands(), [mouse("move", 1)]);
	sent[0].answer({});
	await settle();
	sent[1].answer({});
	await settle();
	assert.deepEqual(commands().slice(1), [mouse("move", 3), scroll(1, 1), scroll(1, 2), scroll(1, 3)]);
	sent[3].answer({});
	await settle();
	assert.deepEqual(commands().at(-1), scroll(3, 4));
	for (const { answer } of sent) answer({});
	await settle();
	assert.deepEqual(commands().at(-1), type("a"));
});

test("a page that is slow but answers gets all that was typed before it is left", async () => {
	const { sent, add, settle, commands } = tab(100);
	for (const letter of "hello world") void add(type(letter));
	void add({ action: "reload" });
	for (let at = 0; at < 11; at++) {
		await settle();
		await new Promise((resolve) => setTimeout(resolve, 40));
		sent[at].answer({});
	}
	await settle();
	assert.deepEqual(commands(), [...[..."hello world"].map(type), { action: "reload" }]);
});

test("a page that hangs after some answers is left too", async () => {
	const { sent, add, settle, commands } = tab(20);
	void add(type("a"));
	void add(type("b"));
	const reload = add({ action: "reload" });
	await settle();
	sent[0].answer({});
	await settle();
	for (let tries = 0; sent.length < 3 && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(sent.length, 3);
	sent[2].answer({});
	await reload;
	assert.deepEqual(commands(), [type("a"), type("b"), { action: "reload" }]);
});

test("a page that hangs is left without the rest, but a button it saw pressed is released", async () => {
	const { sent, failures, add, settle, commands } = tab(20);
	const given = [
		add(mouse("down")),
		add(mouse("move", 5)),
		add(mouse("up", 5)),
		add(type("lost")),
		add(mouse("down")),
	];
	const reload = add({ action: "reload" });
	void add(type("after"));
	assert.deepEqual(await Promise.all([given[0], given[1], given[3], given[4]]), Array(4).fill(undefined));
	sent[0].fail(new Error("too late to tell"));
	await settle();
	assert.deepEqual(commands(), [mouse("down"), { action: "reload" }]);
	sent[1].answer({ result: "reloaded" });
	assert.deepEqual(await reload, { result: "reloaded" });
	await settle();
	sent[2].answer({});
	await given[2];
	await settle();
	assert.deepEqual(commands().slice(2), [mouse("up", 5), type("after")]);
	assert.deepEqual(failures, []);
});
