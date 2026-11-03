import { joinTarget, JOIN_LEAD, MAX_LEAD, position, type Playback } from '../../../convex/cowatchRules';

/** Where a joining peer's video aims, when it seeks there and when it comes in (Session.reconcile). Pure, no video.
 *
 * It aims a little ahead of a playing room (`lead`), at a paused one's position, and comes in as soon as the video can
 * play where it aimed (it may stall later, on a slow link), once the room is there. It seeks there only once `ready`
 * (the swarm holds a Matroska film's Cues, which the first seek reads: Swarm.holdsCues), and waits meanwhile at
 * `waiting`, where the swarm buffers. Once it has sought there it keeps the video there, every step: a seek on the
 * player meanwhile, by someone without control, is undone. The lead is how long the last seek took to be playable, with
 * some to spare, measured from the seek made, not the wait before it; if the room gets past where it aims before it can
 * play there, it aims again: further ahead (twice the lead) if it had sought there, at once if it was still waiting. */
export class Aim {
	/** Where it aims; null until it has, or after the room got past it. */
	at: number | null = null;
	lead = JOIN_LEAD;
	private sought: number | null = null; // when it sought `at`, until the video could play there
	private unsought = false; // it aims at `at` and hasn't sought there yet

	/** Aim afresh at the next step. */
	reset(): void { this.at = null; }

	/** Where the video waits to seek to, while it waits for `ready`: the swarm buffers there meanwhile. */
	get waiting(): number | null { return this.unsought ? this.at : null; }

	/** One step against the room `r` at `now` (ms) of a film `duration` s long. `ready`: the video may seek. `canPlay`:
	 * whether the video can play at a time it has sought. `seek`: where the video is to be, once it may seek (a seek to
	 * where it is does nothing: Session.seekTo); `in`: it comes in. */
	step(r: Playback, now: number, duration: number, ready: boolean, canPlay: (at: number) => boolean): { seek?: number; in: boolean } {
		const roomAt = position(r, now);
		if (this.at !== null && this.unsought && !r.paused && roomAt > this.at) this.at = null; // past it while waiting
		if (this.at === null || (r.paused && Math.abs(this.at - r.pos) > 0.05)) {
			this.at = joinTarget(r, now, this.lead, duration);
			this.unsought = true;
			this.sought = null;
		}
		if (this.unsought && ready) {
			this.unsought = false;
			this.sought = now;
		}
		if (this.unsought) return { in: false };
		const seek = this.at, playable = canPlay(this.at), took = this.sought === null ? 0 : (now - this.sought) / 1000;
		if (playable && this.sought !== null) {
			this.lead = Math.min(MAX_LEAD, took * 1.5 + 0.5);
			this.sought = null;
		}
		if (!playable && !r.paused && roomAt > this.at) {
			this.lead = Math.min(MAX_LEAD, Math.max(this.lead, took) * 2);
			this.at = null;
			return { in: false };
		}
		return { seek, in: playable && (r.paused || roomAt >= this.at - 0.05) };
	}
}
