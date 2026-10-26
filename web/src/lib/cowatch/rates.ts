/** Rates, B/s, as a moving average in which the last HALF_LIFE_MS weighs half: what a lane delivers this peer, and
 * what a channel has been sending. Pure, no connections. */

export const HALF_LIFE_MS = 250;
const SAMPLE_MS = 50; // samples are taken at least this far apart
const LANE_YOUNG_MS = 1000; // a lane's rate is a first estimate until its first frame is this old ...
const SETTLE_MS = 200, SETTLE_FRAMES = 4; // ... and none until then, before this long or this many frames

/** A rate, and the start of the current sample: when (`at`), and the bytes then (`mark`). */
export type Rate = { rate: number; at: number; mark: number };

/** `total` bytes by `now`: the rate since the last sample (at least SAMPLE_MS ago) weighs in as the time since then
 * against HALF_LIFE_MS (half for 250 ms, three-quarters for 500 ms), so a change shows within half a second however
 * often it is sampled; with no rate yet, the first is taken whole. `busy`: it had something to send all along, so what came is what it could; otherwise the rate is
 * kept unless it delivered more. */
export function sample(m: Rate, total: number, now: number, busy = true): number {
	const dt = now - m.at;
	if (dt < SAMPLE_MS) return m.rate;
	const x = (total - m.mark) / dt * 1000, w = m.rate ? 0.5 ** (dt / HALF_LIFE_MS) : 0; // the first is taken whole
	if (busy || x > m.rate) m.rate = w * m.rate + (1 - w) * x;
	m.at = now;
	m.mark = total;
	return m.rate;
}

/** What a lane has delivered: `got` bytes in `frames` frames in all, at `rate` B/s (0 until measured). `first`: when its
 * first frame came (NaN before), `base` the bytes then. */
export type Meter = Rate & { got: number; first: number; base: number; frames: number };
export const meter = (): Meter => ({ got: 0, rate: 0, first: NaN, base: 0, at: 0, mark: 0, frames: 0 });

/** Whether a meter has delivered for under LANE_YOUNG_MS: its rate is a first estimate. */
export const young = (m: Meter, now: number) => !(now - m.first >= LANE_YOUNG_MS);

/** A frame of `bytes` arrived at `now`. */
export function arrive(m: Meter, bytes: number, now: number): void {
	if (Number.isNaN(m.first)) { m.first = m.at = now; m.base = m.mark = m.got + bytes; }
	m.got += bytes;
	m.frames++;
}

/** The meter's rate at `now`, B/s. Young: the bytes since its first frame over the time since, once SETTLE_MS have
 * passed or SETTLE_FRAMES frames have come (until then 0: the holder's prior stands). Then `sample`d. `busy`: it owed
 * blocks. */
export function measure(m: Meter, now: number, busy: boolean): number {
	if (Number.isNaN(m.first)) return m.rate;
	const age = now - m.first;
	if (age < LANE_YOUNG_MS) {
		const x = (m.got - m.base) / age * 1000;
		if ((age >= SETTLE_MS || m.frames >= SETTLE_FRAMES) && (busy || x > m.rate)) m.rate = x;
		m.at = now;
		m.mark = m.got;
		return m.rate;
	}
	return sample(m, m.got, now, busy);
}
