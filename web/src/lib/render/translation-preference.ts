/** Which kind of translation the player shows, kept in this browser: alone, and on the lower line when both are shown.
 * Each film opens this way where it has that kind; the choice changes only when the viewer changes it in the player.
 * `both` applies only to films with a gloss and subtitles in the viewer's language (versions.ts `hasBothKinds`): others
 * open with one, and showing both there doesn't change it. */
import type { TranslationKind } from '../learnsub/versions';

export type TranslationPreference = { both: boolean; alone: TranslationKind; lower: TranslationKind };
const KEY = 'translation-preference';
const DEFAULT: TranslationPreference = { both: true, alone: 'subtitles', lower: 'gloss' };
const isKind = (x: unknown): x is TranslationKind => x === 'subtitles' || x === 'gloss';

export function parseTranslationPreference(raw: string | null): TranslationPreference {
	let x: unknown;
	try { x = JSON.parse(raw ?? '{}'); } catch { return { ...DEFAULT }; }
	const o = x && typeof x === 'object' ? x as Record<string, unknown> : {};
	return { both: typeof o.both === 'boolean' ? o.both : DEFAULT.both, alone: isKind(o.alone) ? o.alone : DEFAULT.alone,
		lower: isKind(o.lower) ? o.lower : DEFAULT.lower };
}
export function loadTranslationPreference(): TranslationPreference {
	try { return parseTranslationPreference(localStorage.getItem(KEY)); } catch { return { ...DEFAULT }; }
}
export function saveTranslationPreference(p: TranslationPreference) {
	try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private window */ }
}
