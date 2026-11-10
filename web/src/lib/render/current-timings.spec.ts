import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { validateTimings, type Timings } from '../learnsub/versions';
import { rebuild } from './timings';

// A learnsub in one piece (version 3) as learnsubs/timings.py's export once wrote it: nothing regenerates it, and only
// this spec reads it.
const shared = (): Timings => JSON.parse(readFileSync(new URL('../../../../tests/fixtures/learnsub-v3.json', import.meta.url), 'utf8'));

it('accepts a learnsub the Python export wrote and retains both translations through rebuilding', () => {
	const t = shared();
	validateTimings(t);
	const english = rebuild(t, 0), gloss = rebuild(t, 1);
	expect(english.learnsub.translations.map(x => [x.kind, x.language])).toEqual([['subtitles', 'en'], ['gloss', 'en']]);
	expect(gloss.learnsub.units).toEqual(gloss.learnsub.translations[1].units);
	expect(english.learnsub.units).not.toEqual(gloss.learnsub.units);
});

it('uses Python codepoint spans when a cue contains supplementary characters', () => {
	const t: Timings = { format: 'learnsub-timings', version: 3, lang: 'ja',
		source: { cues: [[0, 1000, 's']], texts: ['🐈猫'] },
		translations: [{ kind: 'subtitles', language: 'en', cues: [[0, 1000, 'e']], texts: ['🐈 Cat'],
			units: [{ start: 0, end: 1, src: [[0, [1, 2], 0, 1]], tr: [[0, [2, 5]]], influence: [[1]] }] }] };
	validateTimings(t);
	const u = rebuild(t).learnsub.units[0];
	expect(u.src_words[0].surface).toBe('猫');
	expect(u.tr_words[0].surface).toBe('Cat');
});

it('exports the chosen translation with its saved file correction', async () => {
	const { learnsubAss } = await import('./build');
	const { DEFAULT_THEME } = await import('./learnsub');
	const t = shared();
	t.subtitleOffsetSeconds = 0.5;
	const { ass } = learnsubAss(t, { ...DEFAULT_THEME, lead_in: 0, lead_out: 0, attack: 0, release: 0 }, 1);
	expect(ass).toContain('Dialogue: 0,0:00:00.50,0:00:01.50,');
	expect(ass).toContain('Good');
	expect(ass).not.toContain('Hello');
	expect(t.translations[1].units[0].start).toBe(1);
});
