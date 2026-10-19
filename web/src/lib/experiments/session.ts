import { upgradeTimings } from '../learnsub/versions';
import type { TranslationKind } from '../learnsub/versions';
import { hasTexts } from '../render/timings';
import { validateLimits, type PageLimits } from './pagination';

export interface Rendering { showSource: boolean; romaji: boolean; furigana: boolean; enChars: number; srcChars: number }
export const DEFAULT_RENDERING: Rendering = { showSource: true, romaji: true, furigana: true, enChars: 70, srcChars: 40 };
export interface Experiment {
	format: 'learnsubs-pagination-experiment'; version: 1; algorithm: 1;
	input: { name: string; sha256: string };
	translation: TranslationKind;
	limits: PageLimits;
	rendering: Rendering;
	offset: number;
	time: number;
	rate: number;
	audioTrack?: number;
	notes: string;
}
export function loadTimings(text: string) {
	const timings = upgradeTimings(JSON.parse(text));
	if (!hasTexts(timings)) throw new Error('This file is missing subtitle text. Open a full “Backup for Learnsubs” downloaded from the player.');
	return timings;
}
export function readExperiment(text: string, sha256: string): Experiment {
	const x = JSON.parse(text) as Experiment;
	if (!x || x.format !== 'learnsubs-pagination-experiment' || x.version !== 1 || x.algorithm !== 1)
		throw new Error('Unsupported experiment format or pagination algorithm.');
	if (!x.input || typeof x.input.name !== 'string' || !/^[a-f0-9]{64}$/.test(x.input.sha256)) throw new Error('Invalid experiment input.');
	if (x.input.sha256 !== sha256) throw new Error('This experiment belongs to a different timings file. Open the original file first.');
	if (!x.limits) throw new Error('Missing page targets.');
	validateLimits(x.limits);
	const r = x.rendering;
	if (!r || [r.showSource, r.romaji, r.furigana].some(v => typeof v !== 'boolean')
		|| [r.enChars, r.srcChars].some(v => !Number.isInteger(v) || v < 1 || v > 500)) throw new Error('Invalid rendering controls.');
	if (!['english', 'gloss'].includes(x.translation) || !Number.isFinite(x.offset) || !Number.isFinite(x.time) || x.time < 0 || typeof x.notes !== 'string'
		|| ![0.5, 0.75, 1, 1.25, 1.5, 2].includes(x.rate)
		|| x.audioTrack !== undefined && (!Number.isSafeInteger(x.audioTrack) || x.audioTrack < 0))
		throw new Error('Invalid experiment playback settings.');
	return x;
}
