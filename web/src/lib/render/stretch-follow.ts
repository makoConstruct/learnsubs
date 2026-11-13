// How stretched audio (stretched-audio.ts) keeps to the picture, and how decoded audio is laid out for it: the parts
// that need no AudioContext.

/** Audio-context time `at` sounds film time `film`, which then moves at `rate` film seconds a second. */
export type Anchor = { readonly at: number; readonly film: number; readonly rate: number };

export const filmAt = (anchor: Anchor, at: number): number => anchor.film + (at - anchor.at) * anchor.rate;

/** Sound this far from the picture, in seconds as heard, is put where the picture is at once. */
export const JUMP_SECONDS = 0.1;
/** While the sound starts (it is fading in, and a video's clock stutters for its first tenth of a second), this far. */
export const STARTING_JUMP_SECONDS = 0.012;
/** A smaller error is taken out over about this long, */
const SETTLE_SECONDS = 0.75;
/** by stretching at most this much more or less than the film's rate, */
const TRIM = 0.06;
/** and one under this, in film seconds, is left alone: the clocks' readings jitter by more. */
const DEAD_SECONDS = 0.003;
/** At 1x the audio is played as it is, not stretched (the worklet passes it through), for as long as its rate is
 * exactly 1: there an error is left alone until it is this large, and then taken out as above. */
export const UNSTRETCHED_DEAD_SECONDS = 0.02;

/** The audio's course from context time `heard` (the time whose sound is leaving the speakers now), where the picture
 * shows film time `picture` and plays at `rate`. The picture is the clock: the audio is stretched a little more or
 * less to stay with it, and is moved to it only when far off (a start, a seek, a stall). */
export function follow(anchor: Anchor | null, heard: number, picture: number, rate: number, jump = JUMP_SECONDS): Anchor {
	if (!anchor) return { at: heard, film: picture, rate };
	const sounding = filmAt(anchor, heard), error = sounding - picture;
	if (Math.abs(error) > jump * rate) return { at: heard, film: picture, rate };
	// An error being taken out (the audio is off the film's rate) is taken out to the end.
	const dead = rate === 1 && anchor.rate === 1 ? UNSTRETCHED_DEAD_SECONDS : DEAD_SECONDS;
	const trim = Math.abs(error) < dead ? 0 : Math.max(-TRIM * rate, Math.min(TRIM * rate, -error / SETTLE_SECONDS));
	return { at: heard, film: sounding, rate: rate + trim };
}

/** Where a decoded sample goes on a timeline that has `cursor` frames so far, when its first frame belongs at frame
 * `at`: silent frames to add before it (a gap in the track), or frames of its own to leave out (it starts before
 * the timeline does, or overlaps what came before). A frame or two either way is the timestamps' rounding. */
export function place(cursor: number, at: number): { readonly pad: number; readonly skip: number } {
	const gap = at - cursor;
	return Math.abs(gap) <= 2 ? { pad: 0, skip: 0 } : gap > 0 ? { pad: gap, skip: 0 } : { pad: 0, skip: -gap };
}

/** A decoded sample's channels (planar, in WebCodecs' order: L R C LFE SL SR for 5.1) as stereo, from frame `from`,
 * mixed down as the Web Audio API does. Mono stays one channel, which both speakers play. */
export function stereo(planes: readonly Float32Array[], from = 0): Float32Array[] {
	const [a, b, c, , e, f] = planes.map((plane) => plane.subarray(from));
	if (planes.length < 3) return planes.length === 1 ? [a.slice()] : [a.slice(), b.slice()];
	const left = new Float32Array(a.length), right = new Float32Array(a.length);
	if (planes.length === 4) { // quad: L R SL SR
		for (let i = 0; i < left.length; i++) { left[i] = 0.5 * (a[i] + c[i]); right[i] = 0.5 * (b[i] + planes[3][from + i]); }
	} else if (planes.length >= 6) { // 5.1, and 7.1's first six
		for (let i = 0; i < left.length; i++) { left[i] = a[i] + Math.SQRT1_2 * (c[i] + e[i]); right[i] = b[i] + Math.SQRT1_2 * (c[i] + f[i]); }
	} else { left.set(a); right.set(b); }
	return [left, right];
}
