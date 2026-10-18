/** Permanent free migration. Do not repurpose this module for future output versions. */
import { validateMetadata, validateTrack, validateUnits, validateV2, type Cue, type TimingUnit, type Timings } from './v2';

export interface LegacyTimings {
	format: 'learnsub-timings'; version: 1; lang: string;
	audioTrack?: number; subtitleOffsetSeconds?: number;
	tracks: Record<'src' | 'en', { cues: Cue[] }>;
	texts?: Record<'src' | 'en', (string | null)[]>;
	units: TimingUnit[];
}
export interface MigrationContext { generated?: string[]; audioTrack?: number }

export function v1ToV2(raw: unknown, context: MigrationContext = {}): Timings {
	const t = raw as LegacyTimings;
	if (!t || typeof t !== 'object' || t.version !== undefined && t.version !== 1) throw new Error('Invalid legacy learnsub version.');
	validateMetadata(t as unknown as Record<string, unknown>);
	if (!t.tracks?.src || !t.tracks?.en) throw new Error('Invalid legacy learnsub tracks.');
	const source = { ...t.tracks.src, ...(t.texts && { texts: t.texts.src }) };
	const translated = { ...t.tracks.en, ...(t.texts && { texts: t.texts.en }) };
	validateTrack(source); validateTrack(translated); validateUnits(t.units, source, translated);
	const gloss = context.generated?.includes('en') ?? false;
	const audioTrack = t.audioTrack ?? context.audioTrack;
	const result: Timings = {
		format: 'learnsub-timings', version: 2, lang: t.lang,
		...(audioTrack !== undefined && { audioTrack }),
		...(t.subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }),
		source,
		translations: { [gloss ? 'gloss' : 'english']: { ...translated, units: t.units,
			provenance: gloss ? 'generated' : context.generated ? 'provided' : 'unknown' } }
	};
	validateV2(result);
	return structuredClone(result);
}
