export interface CueRange { start: number; end: number }

export function currentCue(cues: readonly CueRange[], time: number, grace = 0): CueRange | null {
	const active = cues.filter((c) => c.start <= time && time < c.end);
	if (active.length) return active.reduce((a, b) => b.start > a.start ? b : a);
	if (grace <= 0) return null;
	const recent = cues.filter((c) => c.end <= time && time - c.end <= grace);
	return recent.length ? recent.reduce((a, b) => b.end > a.end ? b : a) : null;
}

export function mediaRange(cue: CueRange, offset: number, duration: number): CueRange | null {
	const start = Math.max(0, cue.start - offset);
	const end = Math.min(duration, cue.end - offset);
	return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

export function backwardTime(cues: readonly CueRange[], time: number, offset: number, duration: number): number {
	const cue = currentCue(cues, time + offset, 1.1);
	return Math.max(0, Math.min(duration, cue ? cue.start - offset : time - 4));
}
