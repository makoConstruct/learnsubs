import { describe, expect, it } from 'vitest';
import { displayTitles, otherTitles, titlesIn, entityLabel, inLanguage, metadataIn, rankCandidates, portableMedia, readMedia, preserveRomanizationChoices, shownTexts, withSpokenOriginal, type LocalizedText, type WorkMetadata } from './metadata';

const film: WorkMetadata = { qid: 'Q1', kind: 'movie', titles: [{ language: 'ja', text: '千と千尋の神隠し', native: true }, { language: 'en', text: 'Spirited Away' }], aliases: [], descriptions: [], years: [2001], genres: [], countries: [], creators: [], runtimes: [{ amount: 125, unit: 'Q7727', seconds: 7500 }], fetchedAt: 1 };
describe('media identity evidence', () => {
	it('shows native titles first, separately from localized labels', () => {
		expect(displayTitles(film, 'en')).toEqual({ title: '千と千尋の神隠し', localized: 'Spirited Away' });
		expect(displayTitles({ ...film, titles: [{ language: 'en', text: 'Available label' }] }, 'fr')).toEqual({ title: 'Available label' });
	});
	it('suggests the only title match, exact or ignoring punctuation, including from alternate titles', () => {
		expect(rankCandidates([film], { title: 'Spirited Away' }).suggested).toBe('Q1');
		expect(rankCandidates([film], { title: 'Spirited-Away!' }).suggested).toBe('Q1');
		expect(rankCandidates([film], { title: 'Spirited' }).suggested).toBeUndefined();
		expect(rankCandidates([film], { title: 'Sen', alternateTitles: ['千と千尋の神隠し'] }).suggested).toBe('Q1');
		expect(rankCandidates([film, { ...film, qid: 'Q2', titles: [{ language: 'en', text: 'Spirited-Away' }] }], { title: 'Spirited Away' }).suggested).toBe('Q1');
		expect(rankCandidates([film], { title: 'spirited away', year: 2001 }).suggested).toBe('Q1');
		expect(rankCandidates([film], { title: 'Spirited Away', durationSeconds: 7510 }).suggested).toBe('Q1');
	});
	it('does not choose between same-title adaptations or hide a runtime conflict', () => {
		const remake = { ...film, qid: 'Q2', years: [2020] };
		expect(rankCandidates([film, remake], { title: 'Spirited Away', durationSeconds: 7500 }).suggested).toBeUndefined();
		expect(rankCandidates([film, remake], { title: 'Spirited Away', year: 2001 }).suggested).toBe('Q1');
		expect(rankCandidates([film], { title: 'Spirited Away', year: 2001, durationSeconds: 5000 }).suggested).toBeUndefined();
		expect(rankCandidates([film, { ...remake, years: [] }], { title: 'Spirited Away', year: 2001 }).suggested).toBeUndefined();
	});
	it('requires a choice for unknown types or a contradicting runtime', () => {
		expect(rankCandidates([{ ...film, kind: 'unknown' }], { title: 'Spirited Away', year: 2001 }).suggested).toBeUndefined();
		expect(rankCandidates([{ ...film, kind: 'series' }], { title: 'Spirited Away', durationSeconds: 7500 }).suggested).toBe('Q1');
		expect(rankCandidates([{ ...film, kind: 'series' }], { title: 'Spirited Away', durationSeconds: 7500, kind: 'movie' }).suggested).toBeUndefined();
		expect(rankCandidates([{ ...film, kind: 'series' }], { title: 'Spirited Away', episodic: true }).suggested).toBe('Q1');
	});
	it('exports only portable fields and rejects malformed metadata', () => {
		const media = portableMedia({ ...film, localId: 'secret', reference: [1, 2] } as WorkMetadata, 'episode', { seasonNumber: 0, episodeNumber: 2 });
		expect(media).toMatchObject({ version: 1, kind: 'episode', verification: 'provider-linked', seriesQid: 'Q1', seasonNumber: 0, episodeNumber: 2 });
		expect(JSON.stringify(media)).not.toMatch(/localId|secret|reference/);
		expect(readMedia(media)).toEqual(media);
		expect(readMedia({ ...media, episodeNumber: -1 })).toBeUndefined();
		expect(readMedia({ ...media, version: 99 })).toBeUndefined();
	});
});

it('displays the native title’s provider reading and keeps it in portable metadata', () => {
 const reading = { text: 'Sen to Chihiro no Kamikakushi', language: 'ja', scheme: 'Revised Hepburn', source: 'wikidata', property: 'P2125' } as const;
 const metadata = { ...film, titles: [{ ...film.titles[0], romanizations: [reading] }, film.titles[1]] };
 expect(displayTitles(metadata)).toEqual({ title: film.titles[0].text, romanized: reading.text, localized: 'Spirited Away' });
 expect(readMedia(portableMedia(metadata, 'movie'))?.titles[0].romanizations).toEqual([reading]);
});

it('discards malformed optional readings without losing the underlying portable identity', () => {
 const media = portableMedia(film, 'movie');
 media.titles[0] = { ...media.titles[0], romanizations: [{ text: '<invalid>', language: 'ja', source: 'untrusted' }] } as any;
 expect(readMedia(media)).toEqual(portableMedia(film, 'movie'));
});

it('does not use accent-folded readings as automatic identity evidence', () => {
 const metadata = { ...film, titles: [{ language: 'ja', text: '原題', native: true, romanizations: [{ text: 'Jādūgaru', language: 'ja', source: 'wikidata' as const, property: 'P2125' }] }] };
 expect(rankCandidates([metadata], { title: 'Jadugaru', year: 2001 }).suggested).toBeUndefined();
});
it('keeps explicitly selected provider aliases portable without claiming a romanization scheme', () => {
 const reading = { text: 'Sen to Chihiro no Kamikakushi', language: 'ja', source: 'wikidata' as const, aliasLanguage: 'en' };
 const metadata = { ...film, titles: [{ ...film.titles[0], romanizations: [reading] }] };
 expect(readMedia(portableMedia(metadata, 'movie'))?.titles[0].romanizations).toEqual([reading]);
});

it('does not retain an alias choice when its provider identity, native title or source alias changes', () => {
 const alias = { language: 'en', text: 'Sen to Chihiro no Kamikakushi' };
 const previous = { ...film, aliases: [alias], titles: [{ ...film.titles[0], romanizations: [{ text: alias.text, language: 'ja', source: 'wikidata' as const, aliasLanguage: 'en' }] }] };
 const next = { ...film, aliases: [alias] };
 for (const changed of [{ ...next, qid: 'Q2' }, { ...next, aliases: [] }, { ...next, titles: [{ ...film.titles[0], text: 'Different native title' }] }]) {
  expect(preserveRomanizationChoices(changed, previous)).toEqual(changed);
 }
});

it('uses episode-length provider runtimes to identify a series without mistaking aggregate runtimes for episodes', () => {
 const series = { ...film, qid: 'Q2', kind: 'series' as const, runtimes: [{ amount: 24, unit: 'Q7727', seconds: 1440, qualifiers: JSON.stringify({ P518: [{ snaktype: 'value', datavalue: { value: { id: 'Q21191270' } } }] }) }] };
 const ranked = rankCandidates([film, series], { title: 'Spirited Away', durationSeconds: 1375 });
 expect(ranked.candidates[0].metadata.kind).toBe('series');
 expect(ranked.suggested).toBe('Q2');
 expect(rankCandidates([series, { ...series, qid: 'Q3' }], { title: 'Spirited Away', durationSeconds: 1375 }).suggested).toBeUndefined();
 expect(rankCandidates([series], { title: 'Spirited Away', durationSeconds: 1375, kind: 'movie' }).suggested).toBeUndefined();
});
it('round-trips other video identities without giving them series identifiers', () => {
 const other = portableMedia({ ...film, kind: 'other' }, 'other');
 expect(other).toMatchObject({ kind: 'other', qid: 'Q1' });
 expect(other.seriesQid).toBeUndefined();
 expect(readMedia(other)).toEqual(other);
 expect(readMedia({ ...other, episodeNumber: 2 })).toBeUndefined();
});
it('does not treat a short aggregate or unscoped series runtime as episode evidence', () => {
 const series = { ...film, kind: 'series' as const, runtimes: [{ amount: 60, unit: 'Q7727', seconds: 3600 }] };
 const [ranked] = rankCandidates([series], { title: 'Spirited Away', durationSeconds: 3600 }).candidates;
 expect(ranked.corroboration).toBe(false);
 expect(ranked.reasons).toContain('seriesRuntimeClose');
});

it('keeps names only in languages a viewer can have, and gives each viewer just theirs', () => {
	const china = { id: 'Q148', labels: [{ language: 'ab', text: 'Китаи' }, { language: 'ace', text: 'Rèpublik Rakyat Cina' }, { language: 'zh-hant', text: '中華人民共和國' },
		{ language: 'en', text: 'China' }, { language: 'fr', text: 'Chine' }] };
	const work: WorkMetadata = { ...film, aliases: [{ language: 'ace', text: 'Alias' }], titles: [...film.titles, { language: 'ace', text: 'Chihiro' }, { language: 'fr', text: 'Le Voyage de Chihiro' }],
		descriptions: [{ language: 'ace', text: 'filem' }, { language: 'fr', text: 'film' }, { language: 'en', text: 'film by Miyazaki' }], countries: [china], genres: [china], creators: [] };
	// As wikidata.ts keeps them: the first stays, as the fallback.
	const labels = shownTexts(china.labels), descriptions = shownTexts(work.descriptions);
	expect(labels.map((l) => l.language)).toEqual(['ab', 'zh-hant', 'en', 'fr']);
	expect(descriptions.map((d) => d.language)).toEqual(['ace', 'fr', 'en']);
	for (const language of ['zh', 'fr', 'en', 'ja', 'sq']) {
		expect(entityLabel({ ...china, labels }, language)).toBe(entityLabel(china, language));
		expect(inLanguage(descriptions, language)).toEqual(inLanguage(work.descriptions, language));
		const seen = metadataIn(work, language);
		expect(entityLabel(seen.countries[0], language)).toBe(entityLabel(china, language));
		expect(inLanguage(seen.descriptions, language)).toEqual(inLanguage(work.descriptions, language));
		expect(displayTitles(seen, language)).toEqual(displayTitles(work, language));
		expect(seen.countries[0].labels.length).toBeLessThanOrEqual(2);
	}
	expect(metadataIn(work, 'fr').aliases).toEqual([]);
	expect(metadataIn(work, 'fr', true)).toMatchObject({ titles: work.titles, aliases: work.aliases });
});

describe('otherTitles', () => {
	const titles = [{ language: 'ja', native: true, text: 'コウペンちゃん', romanizations: [{ text: 'Kōpen-chan', language: 'ja-Latn', source: 'wikidata' as const }] },
		{ language: 'en', text: 'Koupen-chan' }, { language: 'fr', text: 'Petit Koupen' }];
	it('gives the romanization and then the viewer\'s translation', () => {
		expect(otherTitles({ titles }, 'fr', 'コウペンちゃん')).toEqual(['Kōpen-chan', 'Petit Koupen']);
	});
	it('falls back to English for a language with no title of its own', () => {
		expect(otherTitles({ titles }, 'de', 'コウペンちゃん')).toEqual(['Kōpen-chan', 'Koupen-chan']);
	});
	it('gives nothing for a title with no others, such as an unverified one', () => {
		expect(otherTitles({ titles: [{ language: 'und', text: 'Home video' }] }, 'en', 'Home video')).toEqual([]);
	});
	it('repeats no text, whether the shown title is that text or that text with an episode\'s numbers', () => {
		expect(otherTitles({ titles }, 'en', 'Koupen-chan')).toEqual(['Kōpen-chan']);
		expect(otherTitles({ titles: [{ language: 'en', text: 'Film' }, { language: 'ja', native: true, text: 'フィルム' }] }, 'en', 'Film · S01E02')).toEqual([]);
		expect(otherTitles({ titles: [{ language: 'en', text: 'Same' }, { language: 'ja', native: true, text: 'Same' }] }, 'en', 'Same')).toEqual([]);
	});
	it('titlesIn keeps what displayTitles needs for that language', () => {
		expect(displayTitles({ titles: titlesIn(titles, 'fr') }, 'fr')).toEqual(displayTitles({ titles }, 'fr'));
		expect(titlesIn(titles, 'fr')).toHaveLength(2);
	});
});
describe('withSpokenOriginal', () => {
	const world = { titles: [{ language: 'en', text: 'Another World' }, { language: 'mul', text: 'Another World' }, { language: 'zh', text: '世外' }, { language: 'vi', text: 'Vùng đất luân hồi' }] };
	const native = (m: { titles: { text: string; native?: boolean }[] }) => m.titles.filter(t => t.native).map(t => t.text);
	it('marks the label in the spoken language native', () => {
		const m = withSpokenOriginal(world, 'yue');
		expect(native(m)).toEqual(['世外']);
		expect(displayTitles(m, 'en')).toEqual({ title: '世外', localized: 'Another World' });
	});
	it('prefers a label in the variety, then zh, then a regional zh', () => {
		expect(native(withSpokenOriginal({ titles: [{ language: 'zh', text: 'A' }, { language: 'yue', text: 'B' }] }, 'yue'))).toEqual(['B']);
		expect(native(withSpokenOriginal({ titles: [{ language: 'zh-hk', text: 'A' }, { language: 'zh', text: 'B' }] }, 'yue'))).toEqual(['B']);
		expect(native(withSpokenOriginal({ titles: [{ language: 'en', text: 'A' }, { language: 'zh-hk', text: 'B' }] }, 'yue'))).toEqual(['B']);
	});
	it('leaves metadata alone that has a native title, no spoken language or no label in it', () => {
		const made = { titles: [{ language: 'ja', text: '映画', native: true }, { language: 'zh', text: '电影' }] };
		expect(withSpokenOriginal(made, 'yue')).toBe(made);
		expect(withSpokenOriginal(world, undefined)).toBe(world);
		expect(withSpokenOriginal(world, 'ja')).toBe(world);
	});
	it('never marks a mul label', () => {
		const titles: LocalizedText[] = [{ language: 'mul', text: 'X' }, { language: 'en', text: 'X' }];
		expect(withSpokenOriginal({ titles }, 'en').titles.map(t => [t.language, !!t.native])).toEqual([['mul', false], ['en', true]]);
	});
});
