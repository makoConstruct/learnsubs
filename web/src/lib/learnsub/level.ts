/** How good a version (a source) is to learn from, 1 to 3: supplied subtitles that fit the audio, then a transcript,
 * then supplied subtitles that don't. */
export type Level = 1 | 2 | 3;
/** The share of a source's lines that must sit near their speech (`sources.check.fit`) for supplied subtitles to fit. */
export const FIT_THRESHOLD = 0.65;

/** A source's level. A transcript is heard from the audio, so its check says nothing of it. Subtitles with no check keep
 * the top level they were offered at: those made before the check was recorded, and those it couldn't judge, with fewer
 * than 20 lines to judge or no scores for their words (learnsubs/job.py alignment_check). */
export function sourceLevel(source: { kind: 'transcript' | 'subtitles'; check?: { fit: number } }): Level {
	if (source.kind === 'transcript') return 2;
	return !source.check || source.check.fit >= FIT_THRESHOLD ? 3 : 1;
}

/** A level as three bars, the filled ones first: `▮▮▮`, `▮▮▯`, `▮▯▯`. */
export function levelGlyphs(level: Level): string {
	return '▮'.repeat(level) + '▯'.repeat(3 - level);
}
