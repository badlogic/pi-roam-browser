// How long the input of one caller may keep the others waiting. Input takes milliseconds: a page that takes longer hangs.
const patienceMs = 5000;

/**
 * Lets one input at a time into a page, whoever sends it. A shortcut is several events that share the keyboard's
 * modifiers, and what a page copies is known only until the next key.
 */
export class Turns {
	private last = Promise.resolve();
	/** When the input under way began. */
	private since = 0;
	private patience: number;

	constructor(patience = patienceMs) {
		this.patience = patience;
	}

	/** Runs `input` once those before it are done, however long it takes itself. */
	async take<T>(input: () => Promise<T>): Promise<T> {
		const before = this.last;
		const { promise, resolve: done } = Promise.withResolvers<void>();
		this.last = promise;
		while (!(await within(before, this.since + this.patience - performance.now()))) {
			if (performance.now() - this.since < this.patience) continue; // another one's turn began meanwhile
			void before.then(done);
			throw unanswered();
		}
		this.since = performance.now();
		try {
			return await input();
		} finally {
			done();
		}
	}
}

export function unanswered() {
	return new Error("The page isn't answering, so this didn't reach it. Try again, or reload the page.");
}

/** Whether `promise` is done within `ms`. */
export async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<boolean>((resolve) => {
		timer = setTimeout(resolve, Math.max(0, ms), false);
	});
	const answer = await Promise.race([promise.then(() => true), late]);
	clearTimeout(timer);
	return answer;
}
