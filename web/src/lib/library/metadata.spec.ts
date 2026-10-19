import { describe, expect, it } from 'vitest';
import { displayTitles, rankCandidates, portableMedia, readMedia, type WorkMetadata } from './metadata';

const film: WorkMetadata = { qid: 'Q1', kind: 'movie', titles: [{ language: 'ja', text: '千と千尋の神隠し', native: true }, { language: 'en', text: 'Spirited Away' }], aliases: [], descriptions: [], years: [2001], genres: [], countries: [], creators: [], runtimes: [{ amount: 125, unit: 'Q7727', seconds: 7500 }], fetchedAt: 1 };
describe('media identity evidence', () => {
	it('shows native titles first, separately from localized labels', () => {
		expect(displayTitles(film, 'en')).toEqual({ title: '千と千尋の神隠し', localized: 'Spirited Away' });
		expect(displayTitles({ ...film, titles: [{ language: 'en', text: 'Available label' }] }, 'fr')).toEqual({ title: 'Available label' });
	});
	it('suggests an exact title with corroboration but never a title alone', () => {
		expect(rankCandidates([film], { title: 'Spirited Away' }).suggested).toBeUndefined();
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
	it('requires a choice for unknown types and does not use series runtime as proof', () => {
		expect(rankCandidates([{ ...film, kind: 'unknown' }], { title: 'Spirited Away', year: 2001 }).suggested).toBeUndefined();
		expect(rankCandidates([{ ...film, kind: 'series' }], { title: 'Spirited Away', durationSeconds: 7500 }).suggested).toBeUndefined();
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
