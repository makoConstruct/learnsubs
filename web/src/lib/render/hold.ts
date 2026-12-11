/** Subtitle hold (the player's toggle): lines shown longer for reading, into time when no other line of their layer is
 * on screen. Display only: the lines' own times still drive navigation, repeat and the `.ass` download. */

/** How long a line may come up before its start, and stay after its end, in seconds. */
export const HOLD_BEFORE = 1, HOLD_AFTER = 3;

type Range = { start: number; end: number };

/** Each range as shown with the hold, in the input's order and units. Between one empty stretch's edges the line that
 * comes next takes up to `before` first, and the lines that end there hold for up to `after` of what is left; before
 * the first line the stretch runs from 0, after the last it is unbounded. Lines that end or start while another is
 * shown, and lines of no length, are left as they are. */
export function held(ranges: readonly Range[], before = HOLD_BEFORE, after = HOLD_AFTER): Range[] {
	const out = ranges.map((x) => ({ start: x.start, end: x.end }));
	// A line of no length is never on screen: it is left as it is, and leaves the gaps around it to the others.
	const order = out.map((_, k) => k).filter((k) => out[k].end > out[k].start).sort((a, b) => out[a].start - out[b].start);
	let reach = 0; // where the lines so far end: the empty stretch before the next starts here
	let ending: number[] = []; // the lines so far that end at `reach`
	for (let i = 0; i < order.length;) {
		const start = ranges[order[i]].start;
		const starting: number[] = [];
		for (; i < order.length && ranges[order[i]].start === start; i++) starting.push(order[i]);
		if (start >= reach) {
			const gap = start - reach, advance = Math.min(before, gap), hold = Math.min(after, gap - advance);
			for (const k of ending) out[k].end = ranges[k].end + hold;
			for (const k of starting) out[k].start = start - advance;
			ending = [];
		}
		for (const k of starting) {
			const end = ranges[k].end;
			if (end > reach) { reach = end; ending = [k]; }
			else if (end === reach) ending.push(k);
		}
	}
	for (const k of ending) out[k].end = ranges[k].end + after;
	return out;
}
