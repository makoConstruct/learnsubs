/** Seconds until `missing` bytes, arriving at `rate` bytes/s in the order they're played, keep ahead of `play` seconds
 * of playback; Infinity if more than `ahead` bytes would have to be held first, null if the rate is unknown. */
export function waitFor(missing: number, rate: number, play: number, ahead: number): number | null {
	if (!missing) return 0;
	if (!rate) return null;
	const wait = missing / rate - play;
	if (wait <= 0) return 0;
	// What it can't fetch during playback, it must have ahead of it before it starts.
	return wait * rate > ahead ? Infinity : wait;
}

/** As waitFor, on the film's own schedule (its index, head.ts): `pieces` are the missing bytes in play order, each with
 * the seconds until the playhead needs it. The wait is the most any piece, fetched in that order at `rate` with all
 * those before it, would come after it is needed. */
export function waitForPieces(pieces: readonly (readonly [number, number])[], rate: number, ahead: number): number | null {
	if (!pieces.length) return 0;
	if (!rate) return null;
	let bytes = 0, wait = 0;
	for (const [missing, at] of pieces) wait = Math.max(wait, (bytes += missing) / rate - at);
	return wait * rate > ahead ? Infinity : wait;
}
