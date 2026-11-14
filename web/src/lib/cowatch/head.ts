/** Where the video's playhead is in the film's bytes, for the swarm's windows and urgency. Pure, no connections.
 *
 * Time maps to bytes through the film's own index when its source could read one (`index`: its video keyframes' times
 * and byte offsets, film-index.ts, carried in the meta), piecewise linear between entries; without one, at the film's
 * average bitrate, `t / duration × size`, which can be minutes of film out on a real file (a faststart header, VBR,
 * low-bitrate credits). Either way the head is anchored at the latest jump (a seek, the join target, any playhead not
 * continuous with the last) to the byte the video first reads after it, in a request of its own and not in the
 * container's index it reads to seek (read; without the film's index that can't be told, and Matroska's Cues, read at
 * the film's end, anchor the head there until the next jump): the map is shifted to put the jump's time at
 * that byte. Until that read, the map stands as it is. With an index, a read between the keyframes around the jump's
 * time is the index being right (the video reads from the keyframe before where it lands) and shifts nothing; only one
 * outside them does. A span of seconds ahead is the bytes the map puts between its ends, which the anchor doesn't
 * change. */

const BEHIND_S = 0.25; // a playhead this far behind the last one is a jump back
const SLACK_S = 1; // ... and one further ahead than the last plus 4× the time since (the fastest rate) a jump on
const FIRST_S = 5; // an index whose first entry is later than this isn't on the video's timeline ...
const PAST = { share: 1.05, s: 5 }; // ... nor one whose last is past the duration by more than 5% and 5 s
const SPAN_BACK_S = 0.5; // how far before a time the index's entry for its keyframe is looked for (span)

/** A film's index: [seconds, byte] pairs, both increasing (meta.ts checks it). */
export type Index = readonly (readonly [number, number])[];

export class Head {
	/** The playhead, in seconds; null until told. */
	seconds: number | null = null;
	/** The film's index, when it has one: one that reaches past the film's end, or isn't on its timeline, is not this
	 * film's, and is left out (indexed). */
	index: Index | null = null;
	private told = 0; // when it was last told (performance.now())
	private t0 = 0; // the latest jump's playhead ...
	private byte0: number | null = null; // ... and the byte the video read first after it, once it has
	private last: number | null = null; // the end of the video's latest read

	/** The playhead is at `seconds`. */
	move(seconds: number, now = performance.now()): void {
		const last = this.seconds, elapsed = (now - this.told) / 1000;
		this.seconds = seconds;
		this.told = now;
		if (last !== null && seconds >= last - BEHIND_S && seconds <= last + 4 * elapsed + SLACK_S) return;
		this.t0 = seconds;
		this.byte0 = null;
	}

	/** The video read bytes `start` to `end` (inclusive), the first read of a request (`first`) or the stream of one
	 * reading on, of a film of `duration` s and `size` bytes. Whether it starts a request of its own, which the player
	 * waits for: the first of a request, unless it starts where the video's last read ended (a player reopens a request
	 * there when it reads on past what it read ahead, a seek within what it holds or not: the stream going on). The first
	 * such read after a jump anchors the head: a read that follows on is a stream from before the jump. With the film's
	 * index, one past its last keyframe after a jump to before it doesn't: that is the container's own index (Matroska's
	 * Cues, after the last cluster), which the player reads to seek before it reads where it lands. */
	read(start: number, end: number, first: boolean, duration: number, size: number): boolean {
		const own = first && (this.last === null || start !== this.last + 1);
		this.last = end;
		if (!own || this.byte0 !== null || this.seconds === null) return own;
		const last = this.indexed(duration, size) ? this.index!.at(-1)! : null;
		if (!(last && start > last[1] && this.t0 < last[0])) this.byte0 = start;
		return own;
	}

	/** The video byte at `seconds` (the playhead if not given), within the film. Null until there is a playhead and a
	 * duration. */
	byte(duration: number, size: number, seconds = this.seconds): number | null {
		if (seconds === null || !(duration > 0) || !(size > 0)) return null;
		return Math.min(size - 1, Math.max(0, Math.floor(this.map(seconds, duration, size) + this.offset(duration, size))));
	}

	/** The bytes the film's `seconds` from `from` (the playhead if not given) take. Null as byte. */
	bytes(duration: number, size: number, seconds: number, from = this.seconds): number | null {
		if (from === null || !(duration > 0) || !(size > 0)) return null;
		return Math.max(0, this.map(from + seconds, duration, size) - this.map(from, duration, size));
	}

	/** When the playhead reaches the video byte `byte`, in seconds of the film (at least 0). */
	time(duration: number, size: number, byte: number): number { return this.timer(duration, size)(byte); }

	/** `time` for many bytes: the anchor and the map worked out once. */
	timer(duration: number, size: number): (byte: number) => number {
		const offset = this.offset(duration, size), avg = size / duration, x = this.points(duration, size);
		return (byte) => {
			const b = byte - offset;
			let k = 0, hi = x.length - 1;
			while (k < hi) { const mid = (k + hi + 1) >> 1; if (x[mid][1] <= b) k = mid; else hi = mid - 1; }
			const [t, at] = x[k], next = x[k + 1];
			const t1 = b < at ? t - (at - b) / avg : next ? t + ((b - at) / (next[1] - at)) * (next[0] - t) : t + (b - at) / avg;
			return Math.max(0, t1);
		};
	}

	/** Whether the film's index maps time to bytes here: it has one, within a film of `size` bytes, on the video's
	 * timeline (`duration` s): starting within FIRST_S and ending not far past the duration (PAST). */
	indexed(duration: number, size: number): boolean {
		const x = this.index;
		return !!x?.length && x[x.length - 1][1] < size && x[0][0] <= FIRST_S && x[x.length - 1][0] <= duration * PAST.share + PAST.s;
	}

	/** With the film's index, the bytes [from, to) a demuxer reads for the keyframe at or before `seconds`, for a picture
	 * of the film there (render/scrub-preview.ts). From the index's entry at or before SPAN_BACK_S earlier: a keyframe is
	 * found by its picture's time, and an MP4's index has decoding times, a few frames off. To the second entry after the
	 * one at or before `seconds`, or the film's end: a Matroska demuxer reads a cluster whole, and the next one too where
	 * the time is past the first's last block. The index's own bytes, unanchored: what reads them isn't the video. Null
	 * without an index. */
	span(duration: number, size: number, seconds: number): [number, number] | null {
		if (!this.indexed(duration, size)) return null;
		const x = this.index!;
		const at = (t: number) => { let k = 0, hi = x.length - 1; while (k < hi) { const mid = (k + hi + 1) >> 1; if (x[mid][0] <= t) k = mid; else hi = mid - 1; } return k; };
		return [x[at(seconds - SPAN_BACK_S)][1], x[at(seconds) + 2]?.[1] ?? size];
	}

	/** The anchor's shift of the map: the byte the video read after the latest jump less where the map puts the jump;
	 * with an index, none while that byte is between the index's keyframes at or before the jump's time and after it.
	 * The range reaches below the keyframe by a second at the average bitrate (or to the entry before, if nearer): a
	 * demuxer may read the sound interleaved just before a keyframe first. */
	private offset(duration: number, size: number): number {
		if (this.byte0 === null) return 0;
		if (this.indexed(duration, size)) {
			const x = this.points(duration, size);
			let k = -1, hi = x.length - 1;
			while (k < hi) { const mid = (k + hi + 1) >> 1; if (x[mid][0] <= this.t0) k = mid; else hi = mid - 1; }
			const lo = k < 0 ? 0 : Math.max(x[k][1] - size / duration, k > 0 ? x[k - 1][1] : 0);
			if (this.byte0 >= lo && this.byte0 <= (x[k + 1]?.[1] ?? size)) return 0;
		}
		return this.byte0 - this.map(this.t0, duration, size);
	}

	/** The index's points, ending at the film's end where that is past them; without an index (or one past the film's
	 * end), the film's start. */
	private points(duration: number, size: number): Index {
		const x = this.index, c = this.cached;
		if (!x || !this.indexed(duration, size)) return [[0, 0]];
		if (c?.index === x && c.duration === duration && c.size === size) return c.points;
		const [t, b] = x[x.length - 1];
		this.cached = { index: x, duration, size, points: duration > t && size > b ? [...x, [duration, size]] : x };
		return this.cached.points;
	}
	private cached: { index: Index; duration: number; size: number; points: Index } | null = null;

	/** The byte the map puts `seconds` at, unanchored and unbounded: between points, linearly; before and past them, at
	 * the average bitrate. */
	private map(seconds: number, duration: number, size: number): number {
		const avg = size / duration, x = this.points(duration, size);
		let lo = 0, hi = x.length - 1;
		if (seconds < x[0][0]) return x[0][1] - (x[0][0] - seconds) * avg;
		while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (x[mid][0] <= seconds) lo = mid; else hi = mid - 1; }
		const [t, b] = x[lo], next = x[lo + 1];
		return next ? b + ((seconds - t) / (next[0] - t)) * (next[1] - b) : b + (seconds - t) * avg;
	}
}
