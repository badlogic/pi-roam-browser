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

	/**
	 * Runs `input` once those before it are done. The next one starts when it is done, or after `most` ms unless it called
	 * `keep` by then; called later, that throws.
	 */
	async take<T>(input: (keep: () => void) => Promise<T>, most?: number): Promise<T> {
		const before = this.last;
		const { promise, resolve: done } = Promise.withResolvers<void>();
		this.last = promise;
		while (!(await within(before, this.since + this.patience - performance.now()))) {
			if (performance.now() - this.since < this.patience) continue; // another one's turn began meanwhile
			void before.then(done);
			throw unanswered();
		}
		this.since = performance.now();
		let over = false;
		const end = () => {
			over = true;
			done();
		};
		const timer = most === undefined ? undefined : setTimeout(end, most);
		const keep = () => {
			if (over) throw unanswered();
			clearTimeout(timer);
		};
		try {
			return await input(keep);
		} finally {
			clearTimeout(timer);
			done();
		}
	}
}

function unanswered() {
	return new Error("The page isn't answering, so this didn't reach it. Try again, or reload the page.");
}

async function within(promise: Promise<void>, ms: number): Promise<boolean> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<boolean>((resolve) => {
		timer = setTimeout(resolve, Math.max(0, ms), false);
	});
	const answer = await Promise.race([promise.then(() => true), late]);
	clearTimeout(timer);
	return answer;
}
