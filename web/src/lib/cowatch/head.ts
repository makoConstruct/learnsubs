/** Where the video's playhead is in the film's bytes, for both swarms' windows and urgency. Pure, no connections.
 *
 * At the film's average bitrate, `t / duration × size`, the estimate can be minutes of film out on a real file (a
 * faststart header, VBR, low-bitrate credits). So the head is anchored at the latest jump (a seek, the join target, any
 * playhead not continuous with the last) to the byte the video first reads after it: at time t it is
 * byte₀ + (t − t₀) × size / duration. Until that read, the average-bitrate estimate stands. */

const BEHIND_S = 0.25; // a playhead this far behind the last one is a jump back
const SLACK_S = 1; // ... and one further ahead than the last plus 4× the time since (the fastest rate) a jump on

export class Head {
	/** The playhead, in seconds; null until told. */
	seconds: number | null = null;
	private told = 0; // when it was last told (performance.now())
	private t0 = 0; // the latest jump's playhead ...
	private byte0: number | null = null; // ... and the byte the video read first after it, once it has
	private last: number | null = null; // the end of the video's latest read: a read that doesn't follow it starts a new request

	/** The playhead is at `seconds`. */
	move(seconds: number, now = performance.now()): void {
		const last = this.seconds, elapsed = (now - this.told) / 1000;
		this.seconds = seconds;
		this.told = now;
		if (last !== null && seconds >= last - BEHIND_S && seconds <= last + 4 * elapsed + SLACK_S) return;
		this.t0 = seconds;
		this.byte0 = null;
	}

	/** The video read bytes `start` to `end` (inclusive). The first read after a jump that starts a request of its own
	 * (not where the last one ended) anchors the head: a read that follows on is the stream from before the jump. */
	read(start: number, end: number): void {
		if (this.byte0 === null && this.seconds !== null && (this.last === null || start !== this.last + 1)) this.byte0 = start;
		this.last = end;
	}

	/** The video byte at `seconds` (the playhead if not given): anchored, or at the average bitrate. Null until there is a
	 * playhead and a duration. */
	byte(duration: number, size: number, seconds = this.seconds): number | null {
		if (seconds === null || !(duration > 0) || !(size > 0)) return null;
		const at = this.byte0 === null ? (seconds / duration) * size : this.byte0 + ((seconds - this.t0) / duration) * size;
		return Math.min(size - 1, Math.max(0, Math.floor(at)));
	}
}
