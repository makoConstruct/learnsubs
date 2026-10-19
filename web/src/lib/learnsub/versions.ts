/** All compatibility lives at loading/maintenance boundaries, never inside the player. */
import { v1ToV2, type MigrationContext } from './v1-to-v2';
import { validateV2, type Timings as CoreTimings, type TranslationKind } from './v2';
import { withMedia, type MediaIdentity } from '../library/metadata';
export type Timings = CoreTimings & { media?: MediaIdentity };
export type { LegacyTimings, MigrationContext } from './v1-to-v2';
export type { TranslationKind, Translation, TimingUnit, CueTrack } from './v2';
export const CURRENT_VERSION = 2;
export interface Migration {
	from: number; to: number; kind: 'free' | 'regenerate';
	run: (raw: unknown, context: MigrationContext) => unknown;
}
export const MIGRATIONS: readonly Migration[] = [{ from: 1, to: 2, kind: 'free', run: v1ToV2 }];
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
export function validateTimings(raw: unknown): asserts raw is Timings { validateV2(raw); }
export function upgradeTimings(raw: unknown, context: MigrationContext = {}): Timings {
	const result = migrateToVersion(raw, CURRENT_VERSION, context);
	validateTimings(result);
	return result;
}
export function defaultTranslation(t: Timings): TranslationKind { return t.translations.english ? 'english' : 'gloss'; }
