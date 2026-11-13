export interface CueRange { start: number; end: number }

/** The speeds the player offers. At any but 1x the audio is played stretched (stretched-audio.ts). */
export const SPEEDS = [0.6, 0.7, 0.8, 1, 1.2, 1.5] as const;

export function currentCue(cues: readonly CueRange[], time: number): CueRange | null {
	const active = cues.filter((c) => c.start <= time && time < c.end);
	return active.length ? active.reduce((a, b) => b.start > a.start ? b : a) : null;
}

export function mediaRange(cue: CueRange, offset: number, duration: number): CueRange | null {
	const start = Math.max(0, cue.start - offset);
	const end = Math.min(duration, cue.end - offset);
	return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

function frameStarts(cues: readonly CueRange[], offset: number, duration: number): number[] {
	return [...new Set(cues.flatMap((cue) => {
		const range = mediaRange(cue, offset, duration);
		return range ? [range.start] : [];
	}))].sort((a, b) => a - b);
}

export function backwardTime(cues: readonly CueRange[], time: number, offset: number, duration: number): number {
	const starts = frameStarts(cues, offset, duration);
	if (!starts.length) return time;
	const current = starts.findLastIndex((start) => start <= time + 0.001);
	if (current < 0) return 0;
	return starts[time - starts[current] <= 2 ? Math.max(0, current - 1) : current];
}

export function forwardTime(cues: readonly CueRange[], time: number, offset: number, duration: number): number {
	return frameStarts(cues, offset, duration).find((start) => start > time + 0.001) ?? time;
}
