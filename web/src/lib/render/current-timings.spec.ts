import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { upgradeTimings, validateTimings } from '../learnsub/versions';
import { rebuild, withTexts, hasTexts } from './timings';

it('accepts the shared Python export and retains both translations through rebuilding', () => {
	const raw = JSON.parse(readFileSync(new URL('../../../../tests/fixtures/learnsub-v2.json', import.meta.url), 'utf8'));
	const t = upgradeTimings(raw);
	const english = rebuild(t, [], 0), gloss = rebuild(t, [], 1);
	expect(english.learnsub.translations.map(x => [x.kind, x.language])).toEqual([['subtitles', 'en'], ['gloss', 'en']]);
	expect(gloss.learnsub.units).toEqual(gloss.learnsub.translations[1].units);
	expect(english.learnsub.units).not.toEqual(gloss.learnsub.units);
	expect(withTexts(t)).toEqual(t);
	expect(hasTexts(t)).toBe(true);
});

it('uses Python codepoint spans when a cue contains supplementary characters', () => {
	const t = upgradeTimings({ format: 'learnsub-timings', version: 1, lang: 'ja',
		tracks: { src: { cues: [[0, 1000, 's']] }, en: { cues: [[0, 1000, 'e']] } },
		texts: { src: ['🐈猫'], en: ['🐈 Cat'] },
		units: [{ start: 0, end: 1, src: [[0, [1, 2], 0, 1]], en: [[0, [2, 5]]], influence: [[1]] }] });
	const u = rebuild(t).learnsub.units[0];
	expect(u.src_words[0].surface).toBe('猫');
	expect(u.tr_words[0].surface).toBe('Cat');
});

it('exports the chosen translation with its saved file correction', async () => {
	const { learnsubAss } = await import('./build');
	const { DEFAULT_THEME } = await import('./learnsub');
	const t = upgradeTimings(JSON.parse(readFileSync(new URL('../../../../tests/fixtures/learnsub-v2.json', import.meta.url), 'utf8')));
	t.subtitleOffsetSeconds = 0.5;
	const { ass } = learnsubAss(t, [], { ...DEFAULT_THEME, lead_in: 0, lead_out: 0, attack: 0, release: 0 }, 1);
	expect(ass).toContain('Dialogue: 0,0:00:00.50,0:00:01.50,');
	expect(ass).toContain('Good');
	expect(ass).not.toContain('Hello');
	expect(t.translations[1].units[0].start).toBe(1);
});

it("validates the pipeline's v3 export, which is the v2 fixture upgraded", () => {
	const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
	const v3 = read('learnsub-v3.json');
	expect(() => validateTimings(v3)).not.toThrow();
	expect(upgradeTimings(read('learnsub-v2.json'))).toEqual(v3);
});
