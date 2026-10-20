/** Permanent free migration. Do not repurpose this module for future output versions. */
import { validateV2, type Timings as V2 } from './v2';
import { validateV3, type Timings, type Translation } from './v3';

/** v2's two slots were both English: `english` the maker's subtitles, `gloss` ours. */
export function v2ToV3(raw: unknown): Timings {
	validateV2(raw);
	const t = raw as V2;
	const translations: Translation[] = (['english', 'gloss'] as const).flatMap(slot => {
		const old = t.translations[slot];
		if (!old) return [];
		const { units, ...track } = old;
		return [{ ...track, kind: slot === 'english' ? 'subtitles' as const : 'gloss' as const, language: 'en',
			units: units.map(({ en, ...u }) => ({ ...u, tr: en })) }];
	});
	const { translations: _, version: __, ...rest } = t;
	const result: Timings = { ...rest, version: 3, translations };
	validateV3(result);
	return structuredClone(result);
}
