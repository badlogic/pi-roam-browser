// Which machines hold a session's browser profile (besides This device's, in the plugin's own folder): kept in a file so
// that a session archived or removed later, also while the plugin was off, has its profiles removed there too.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class ProfileIndex {
	private data: Record<string, string[]> = {};
	private readonly file: string;

	constructor(file: string) {
		this.file = file;
		try {
			this.data = JSON.parse(readFileSync(file, "utf8")) as Record<string, string[]>;
		} catch {}
	}

	/** Session `session` has a profile on machine `machine`. */
	add(session: string, machine: string) {
		const machines = this.data[session] ?? [];
		if (machines.includes(machine)) return;
		this.data[session] = [...machines, machine];
		this.save();
	}

	/** The machines holding a profile of `session`. */
	machines(session: string): readonly string[] {
		return this.data[session] ?? [];
	}

	/** Machine `machine` no longer holds a profile of `session`. */
	drop(session: string, machine: string) {
		const machines = (this.data[session] ?? []).filter((held) => held !== machine);
		if (machines.length) this.data[session] = machines;
		else delete this.data[session];
		this.save();
	}

	/** Every session with a profile on another machine. */
	sessions(): string[] {
		return Object.keys(this.data);
	}

	private save() {
		try {
			mkdirSync(dirname(this.file), { recursive: true });
			writeFileSync(this.file, JSON.stringify(this.data));
		} catch {}
	}
}
