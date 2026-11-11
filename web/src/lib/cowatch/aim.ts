import { joinTarget, JOIN_LEAD, MAX_LEAD, position, type Playback } from '../../../convex/cowatchRules';

/** Where a joining peer's video aims, when it seeks there and when it comes in (Session.reconcile). Pure, no video.
 *
 * It aims a little ahead of a playing room (`lead`), at a paused one's position, and comes in as soon as the video can
 * play where it aimed (it may stall later, on a slow link), once the room is there. It seeks there only once `ready`
 * (the swarm holds a Matroska film's Cues, which the first seek reads: Swarm.holdsCues), and waits meanwhile at
 * `waiting`, where the swarm buffers. Once it has sought there it keeps the video there, every step: a seek on the
 * player meanwhile, by someone without control, is undone. The lead is how long the last seek took to be playable, with
 * some to spare, measured from the seek made, not the wait before it; if the room gets past where it aims before it can
 * play there, it aims again: further ahead (twice the lead) if it had sought there, at once if it was still waiting.
 *
 * A dead path is not a slow one. While nothing at all arrives (`received` stands still) the lead still doubles, so the
 * video seeks less and less often, but once that has gone on for DEAD_MS it says nothing of what the link needs: the
 * lead from when something last arrived is kept (`calm`), and as soon as something arrives again it aims close to the
 * room, at twice that lead, where otherwise it would sit playable far ahead, waiting up to a minute for the room to
 * reach it. A few seconds with nothing is not that: when a whole room seeks at once, each waits its turn at the source. */

const DEAD_MS = 8000; // nothing received for this long while an aim is missed: the path is dead, not slow
export class Aim {
	/** Where it aims; null until it has, or after the room got past it. */
	at: number | null = null;
	lead = JOIN_LEAD;
	private sought: number | null = null; // when it sought `at`, until the video could play there
	private unsought = false; // it aims at `at` and hasn't sought there yet
	private seen = NaN; // what the swarm had received when last looked at
	private quiet = 0; // since when (ms) it has received nothing more
	private before = JOIN_LEAD; // the lead when something last arrived
	private calm: number | null = null; // `before`, once aims are missed on a dead path; null on a live one
	private after: number | null = null; // this aim was taken as the path came back: its lead is no more than this

	/** Aim afresh at the next step. */
	reset(): void { this.at = null; }

	/** Where the video waits to seek to, while it waits for `ready`: the swarm buffers there meanwhile. */
	get waiting(): number | null { return this.unsought ? this.at : null; }

	/** One step against the room `r` at `now` (ms) of a film `duration` s long. `ready`: the video may seek. `canPlay`:
	 * whether the video can play at a time it has sought. `seek`: where the video is to be, once it may seek (a seek to
	 * where it is does nothing: Session.seekTo); `in`: it comes in. `received`: the film's bytes the swarm has received
	 * so far, where that is known. */
	step(r: Playback, now: number, duration: number, ready: boolean, canPlay: (at: number) => boolean, received = NaN): { seek?: number; in: boolean } {
		const roomAt = position(r, now);
		if (this.at !== null && this.unsought && !r.paused && roomAt > this.at) this.at = null; // past it while waiting
		if (!Number.isNaN(received) && received !== this.seen) {
			// The path is back after aims missed on a dead one: close to the room again, if this aim is far from it.
			if (this.at !== null && this.calm !== null) {
				const lead = Math.min(this.lead, Math.max(JOIN_LEAD, this.calm) * 2);
				this.lead = this.after = lead;
				if (!r.paused && this.at - roomAt > lead + 1) this.at = null;
				else if (this.sought !== null) this.sought = now; // timed from here: what went before was the dead path, not the link
			}
			this.calm = null;
			this.seen = received;
			this.quiet = now;
			this.before = this.lead;
		}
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
			this.lead = Math.min(MAX_LEAD, took * 1.5 + 0.5, this.after ?? Infinity);
			this.sought = null;
			this.after = null;
		}
		if (!playable && !r.paused && roomAt > this.at) {
			// Missed on a dead path: the lead it had when something last arrived says more of the link than this does.
			if (!Number.isNaN(received) && now - this.quiet >= DEAD_MS) this.calm ??= this.before;
			this.after = null;
			this.lead = Math.min(MAX_LEAD, Math.max(this.lead, took) * 2);
			this.at = null;
			return { in: false };
		}
		return { seek, in: playable && (r.paused || roomAt >= this.at - 0.05) };
	}
}
