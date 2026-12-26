// DevTools' binary protocol (`--remote-debugging-pipe=cbor`, Chromium's crdtp/cbor.h): every message is an envelope
// (tag 24 around a byte string with a 32-bit length) holding one map. Maps and arrays are indefinite length; strings are
// UTF-8 text or UTF-16LE byte strings; binary values (a screencast frame) are byte strings tagged 22, which JSON carries
// as base64. Doubles are 64-bit. Only what DevTools writes is read, and only what it reads is written.

const ENVELOPE_HEAD = 7; // 0xd8 0x18 0x5a, then the length in 4 bytes

/** The length of the envelope that starts `bytes` at `at`, or undefined while its head hasn't all come. */
export function envelopeLength(bytes: Uint8Array, at: number): number | undefined {
	if (bytes.length - at < ENVELOPE_HEAD) return undefined;
	if (bytes[at] !== 0xd8 || bytes[at + 1] !== 0x18 || bytes[at + 2] !== 0x5a)
		throw new Error("DevTools sent no CBOR envelope");
	const length = ((bytes[at + 3]! << 24) | (bytes[at + 4]! << 16) | (bytes[at + 5]! << 8) | bytes[at + 6]!) >>> 0;
	return ENVELOPE_HEAD + length;
}

const utf8 = new TextDecoder();
const utf16 = new TextDecoder("utf-16le");
const BREAK = Symbol("break");

/** One message (an envelope) as JSON text: binary values as base64 strings. */
export function cborToJson(bytes: Uint8Array): string {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let at = 0;
	const length = (info: number): number => {
		if (info < 24) return info;
		if (info === 24) return bytes[at++]!;
		if (info === 25) {
			const value = view.getUint16(at);
			at += 2;
			return value;
		}
		if (info === 26) {
			const value = view.getUint32(at);
			at += 4;
			return value;
		}
		if (info === 27) {
			const value = Number(view.getBigUint64(at));
			at += 8;
			return value;
		}
		throw new Error(`CBOR: length ${info}`);
	};
	const read = (): unknown => {
		const head = bytes[at++]!;
		const major = head >> 5;
		const info = head & 31;
		switch (major) {
			case 0:
				return length(info);
			case 1:
				return -1 - length(info);
			case 2: {
				const size = length(info);
				const text = utf16.decode(bytes.subarray(at, at + size));
				at += size;
				return text;
			}
			case 3: {
				const size = length(info);
				const text = utf8.decode(bytes.subarray(at, at + size));
				at += size;
				return text;
			}
			case 4: {
				const list: unknown[] = [];
				if (info === 31) {
					for (let item = read(); item !== BREAK; item = read()) list.push(item);
				} else for (let n = length(info); n > 0; n--) list.push(read());
				return list;
			}
			case 5: {
				const map: Record<string, unknown> = {};
				if (info === 31) {
					for (let key = read(); key !== BREAK; key = read()) map[key as string] = read();
				} else for (let n = length(info); n > 0; n--) map[read() as string] = read();
				return map;
			}
			case 6: {
				const tag = length(info);
				if (tag === 24) {
					// An envelope: a byte string whose content is one item.
					const inner = bytes[at++]!;
					const size = length(inner & 31);
					const end = at + size;
					const value = read();
					at = end;
					return value;
				}
				if (tag === 22) {
					const inner = bytes[at++]!;
					const size = length(inner & 31);
					const value = Buffer.from(bytes.buffer, bytes.byteOffset + at, size).toString("base64");
					at += size;
					return value;
				}
				return read();
			}
			case 7: {
				if (info === 20) return false;
				if (info === 21) return true;
				if (info === 22 || info === 23) return null;
				if (info === 27) {
					const value = view.getFloat64(at);
					at += 8;
					return value;
				}
				if (info === 26) {
					const value = view.getFloat32(at);
					at += 4;
					return value;
				}
				if (info === 31) return BREAK;
				throw new Error(`CBOR: simple ${info}`);
			}
		}
		throw new Error(`CBOR: major ${major}`);
	};
	return JSON.stringify(read());
}

/** A message from JSON text as DevTools reads it: an envelope around its map. */
export function jsonToCbor(text: string): Uint8Array {
	const out: number[] = [];
	const head = (major: number, value: number) => {
		const m = major << 5;
		if (value < 24) out.push(m | value);
		else if (value < 0x100) out.push(m | 24, value);
		else if (value < 0x10000) out.push(m | 25, value >> 8, value & 0xff);
		else out.push(m | 26, (value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
	};
	const double = (value: number) => {
		const bytes = new Uint8Array(8);
		new DataView(bytes.buffer).setFloat64(0, value);
		out.push(0xfb, ...bytes);
	};
	const envelope = (write: () => void) => {
		out.push(0xd8, 0x18, 0x5a, 0, 0, 0, 0);
		const start = out.length;
		write();
		const size = out.length - start;
		out[start - 4] = (size >>> 24) & 0xff;
		out[start - 3] = (size >> 16) & 0xff;
		out[start - 2] = (size >> 8) & 0xff;
		out[start - 1] = size & 0xff;
	};
	const string = (value: string) => {
		if (![...value].some((character) => character.charCodeAt(0) > 0x7f)) {
			head(3, value.length);
			for (let i = 0; i < value.length; i++) out.push(value.charCodeAt(i));
			return;
		}
		head(2, value.length * 2);
		for (let i = 0; i < value.length; i++) {
			const unit = value.charCodeAt(i);
			out.push(unit & 0xff, unit >> 8);
		}
	};
	const write = (value: unknown): void => {
		if (value === null || value === undefined) out.push(0xf6);
		else if (value === true) out.push(0xf5);
		else if (value === false) out.push(0xf4);
		else if (typeof value === "number") {
			if (Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff) {
				if (value >= 0) head(0, value);
				else head(1, -1 - value);
			} else double(value);
		} else if (typeof value === "string") string(value);
		else if (Array.isArray(value)) {
			out.push(0x9f);
			for (const item of value) write(item);
			out.push(0xff);
		} else {
			envelope(() => {
				out.push(0xbf);
				for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
					if (item === undefined) continue;
					string(key);
					write(item);
				}
				out.push(0xff);
			});
		}
	};
	write(JSON.parse(text));
	return Uint8Array.from(out);
}
