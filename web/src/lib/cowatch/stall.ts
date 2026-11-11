const STALL_MS = 4000; // a video that should play, with the data here, not moving for this long is stuck

/** Whether a video that should be playing has stopped moving. `moving`: it should be moving now, by what the session and
 * the swarm know. Any move, or a moment it shouldn't be moving, starts the wait over; once stuck it starts over too, so
 * what is done about it isn't done again at once. */
export class Stall {
	private at = NaN;
	private since = 0;
	private should = false; // it should have been moving when last looked at
	/** How long (ms) it has been at `time` while it should move: 0 once it has moved, or while it shouldn't. */
	still(time: number, now: number): number {
		return this.should && time === this.at ? now - this.since : 0;
	}
	stuck(time: number, moving: boolean, now: number): boolean {
		this.should = moving;
		if (!moving || time !== this.at) {
			this.at = time;
			this.since = now;
			return false;
		}
		if (now - this.since < STALL_MS) return false;
		this.since = now;
		return true;
	}
}
