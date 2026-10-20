/** All compatibility lives at loading/maintenance boundaries, never inside the player. */
import { v1ToV2, type MigrationContext } from './v1-to-v2';
import { v2ToV3 } from './v2-to-v3';
import { validateV3, type Timings as CoreTimings, type Translation } from './v3';
import { languageName } from '../languages';
import { withMedia, type MediaIdentity } from '../library/metadata';
export type Timings = CoreTimings & { media?: MediaIdentity };
export type { LegacyTimings, MigrationContext } from './v1-to-v2';
export type { TranslationKind, Translation, TimingUnit, CueTrack } from './v3';
export const CURRENT_VERSION = 3;
export interface Migration {
	from: number; to: number; kind: 'free' | 'regenerate';
	run: (raw: unknown, context: MigrationContext) => unknown;
}
export const MIGRATIONS: readonly Migration[] = [{ from: 1, to: 2, kind: 'free', run: v1ToV2 }, { from: 2, to: 3, kind: 'free', run: v2ToV3 }];
export function migrateToVersion(raw: unknown, target: number, context: MigrationContext = {}, migrations: readonly Migration[] = MIGRATIONS): unknown {
	if (!raw || typeof raw !== 'object' || (raw as Timings).format !== 'learnsub-timings') throw new Error('Invalid learnsub format.');
	let version = (raw as Timings).version as number | undefined;
	version ??= 1;
	if (!Number.isSafeInteger(version) || version < 1) throw new Error('Invalid learnsub version.');
	if (version > target) throw new Error('This learnsub uses a newer version. Update Learnsubs to open it.');
	let result = raw;
	while (version < target) {
		const step = migrations.find(m => m.from === version && m.to === version! + 1);
		if (!step) throw new Error(`No migration from learnsub version ${version}.`);
		if (step.kind !== 'free') throw new Error(`Learnsub version ${version} requires explicit regeneration; automatic upgrades are free only.`);
		result = step.run(result, context) as object;
		version = step.to;
	}
	return withMedia(result as object, (raw as { media?: unknown }).media);
}
export function validateTimings(raw: unknown): asserts raw is Timings { validateV3(raw); }
export function upgradeTimings(raw: unknown, context: MigrationContext = {}): Timings {
	const result = migrateToVersion(raw, CURRENT_VERSION, context);
	validateTimings(result);
	return result;
}
/** Which translation a viewer reads: one in their language, the maker's subtitles before our gloss; else the first. */
export function defaultTranslation(t: { translations: readonly Pick<Translation, 'kind' | 'language'>[] }, viewer: string): number {
	const rank = (x: Pick<Translation, 'kind' | 'language'>) => (x.language === viewer ? 0 : 2) + (x.kind === 'subtitles' ? 0 : 1);
	return t.translations.reduce((best, x, i) => rank(x) < rank(t.translations[best]) ? i : best, 0);
}
/** How a translation is named in menus: 'English', 'German gloss'. */
export const translationLabel = (x: Pick<Translation, 'kind' | 'language'>) => `${languageName(x.language)}${x.kind === 'gloss' ? ' gloss' : ''}`;
