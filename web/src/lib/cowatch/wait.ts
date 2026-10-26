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
