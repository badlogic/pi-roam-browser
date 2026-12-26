// The pane's side of a tab's video: chunks (`packChunks` on the server) come in packets that may overtake each other;
// they are put back in order and decoded from a key frame on, each picture drawn into a canvas. The decoder is
// configured at every key frame with its size, and made again after any error; until a key frame comes, deltas are
// dropped and the server is asked for one (`restart`). A decoder's trouble is never the page's: it only starts over.

const CODEC = "vp09.00.10.08";

type Chunk = { seq: number; key: boolean; width: number; height: number; data: Uint8Array };

/** Whether `frame` is a packet of video chunks. */
export function isVideo(frame: Uint8Array): boolean {
	return frame.length >= 6 && frame[0] === 0 && frame[1] === 0x50 && frame[2] === 0x56;
}

/** Whether this browser has a video decoder at all. */
export const canVideo = typeof VideoDecoder !== "undefined";

function parse(bytes: Uint8Array): Chunk[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const count = view.getUint16(4);
	const chunks: Chunk[] = [];
	let at = 6;
	for (let i = 0; i < count; i++) {
		const seq = view.getUint32(at);
		const key = bytes[at + 4] === 1;
		const width = view.getUint16(at + 5);
		const height = view.getUint16(at + 7);
		const length = view.getUint32(at + 9);
		chunks.push({ seq, key, width, height, data: bytes.subarray(at + 13, at + 13 + length) });
		at += 13 + length;
	}
	return chunks;
}

export class VideoSink {
	private decoder?: VideoDecoder;
	/** The size the decoder is configured for: a key frame of another size configures it again. */
	private size = "";
	/** Whether the decoder has had its key frame since it was configured. */
	private keyed = false;
	private expected?: number;
	private pending = new Map<number, Chunk>();
	private gapSince?: number;
	private canvas?: HTMLCanvasElement;
	/** Sizes the browser can't decode: said once, then nothing is tried for them. */
	private unsupported = new Set<string>();
	/** Why nothing can be shown (the browser can't decode this video), for the pane to say. */
	problem?: string;
	/** Called with each picture drawn, and when the sink starts over. */
	shown?: () => void;
	private readonly restart: () => void;

	constructor(restart: () => void) {
		this.restart = restart;
	}

	attach(canvas: HTMLCanvasElement | undefined) {
		this.canvas = canvas;
	}

	push(bytes: Uint8Array) {
		if (!canVideo) {
			this.problem = "This browser can't show the page: it has no WebCodecs video decoder.";
			this.shown?.();
			return;
		}
		for (const chunk of parse(bytes)) {
			if (this.expected === undefined || chunk.seq >= this.expected) this.pending.set(chunk.seq, chunk);
		}
		if (this.expected === undefined) {
			const keys = [...this.pending.values()].filter((chunk) => chunk.key).map((chunk) => chunk.seq);
			if (!keys.length) return;
			this.expected = Math.min(...keys);
			for (const seq of this.pending.keys()) if (seq < this.expected) this.pending.delete(seq);
		}
		for (let chunk = this.pending.get(this.expected); chunk; chunk = this.pending.get(this.expected)) {
			this.pending.delete(this.expected);
			this.expected++;
			void this.decode(chunk);
		}
		if (!this.pending.size) this.gapSince = undefined;
		else if (this.gapSince === undefined) this.gapSince = performance.now();
		else if (performance.now() - this.gapSince > 1000) this.over();
	}

	private queue: Promise<void> = Promise.resolve();

	/** Decodes in order: a key frame may first wait for the browser to say it can decode its size. */
	private decode(chunk: Chunk) {
		this.queue = this.queue.then(() => this.decodeNow(chunk)).catch(() => this.over());
		return this.queue;
	}

	private async decodeNow(chunk: Chunk) {
		if (chunk.key) {
			const size = `${chunk.width}x${chunk.height}`;
			if (!this.decoder || this.decoder.state === "closed" || this.size !== size) {
				if (this.unsupported.has(size)) return;
				const config: VideoDecoderConfig = {
					codec: CODEC,
					codedWidth: chunk.width,
					codedHeight: chunk.height,
					optimizeForLatency: true,
				};
				const support = await VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false }));
				if (!support.supported) {
					this.unsupported.add(size);
					this.problem = `This browser can't decode the page's video (VP9, ${size}).`;
					this.shown?.();
					return;
				}
				this.make(config);
				this.size = size;
			}
			this.keyed = true;
		} else if (!this.keyed || !this.decoder || this.decoder.state !== "configured") {
			return; // a delta before its key frame: dropped, the next key frame comes
		}
		const decoder = this.decoder!;
		// A decoder that can't keep up skips to the next key frame.
		if (decoder.decodeQueueSize > 8 && !chunk.key) return this.over();
		decoder.decode(
			new EncodedVideoChunk({ type: chunk.key ? "key" : "delta", timestamp: chunk.seq * 33_333, data: chunk.data }),
		);
	}

	private make(config: VideoDecoderConfig) {
		try {
			if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
		} catch {}
		this.problem = undefined;
		const decoder = new VideoDecoder({
			output: (frame) => {
				const canvas = this.canvas;
				if (canvas) {
					if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
					if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
					canvas.getContext("2d")?.drawImage(frame, 0, 0);
				}
				frame.close();
				this.shown?.();
			},
			error: () => {
				if (this.decoder === decoder) this.over();
			},
		});
		decoder.configure(config);
		this.decoder = decoder;
		this.keyed = false;
	}

	/** Starts over from the next key frame, with a new decoder. */
	private over() {
		this.expected = undefined;
		this.pending.clear();
		this.gapSince = undefined;
		this.keyed = false;
		this.size = "";
		try {
			if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
		} catch {}
		this.decoder = undefined;
		this.restart();
	}

	/** Forgets what came: another tab's video starts. */
	clear() {
		this.expected = undefined;
		this.pending.clear();
		this.gapSince = undefined;
		this.close();
	}

	close() {
		try {
			if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
		} catch {}
		this.decoder = undefined;
		this.keyed = false;
		this.size = "";
	}
}
