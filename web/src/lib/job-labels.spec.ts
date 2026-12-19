import { expect, it } from 'vitest';
import { downloadName, failure, jobKickerTail, newestTranslations, skippedReason, translationTags, zipName } from './job-labels';

it('names the download after the video when there is one', () => expect(downloadName('Film (2001).mkv', 'Film')).toBe('Film (2001).ass'));
it('falls back to the title, made safe for a file system', () => {
	expect(downloadName(null, 'Fate/Zero: Re?')).toBe('Fate_Zero_ Re_.ass');
	expect(downloadName(null, '  ')).toBe('learnsub.ass');
	expect(downloadName(null, 'Film.2001.MKV')).toBe('Film.2001.ass'); // a plain cowatch film's title is its file's name
	expect(downloadName(null, 'Re:Zero 2.5')).toBe('Re_Zero 2.5.ass');
});
it('zips a video’s learnsubs under its name', () => {
	expect(zipName('Film (2001).mkv', 'Film')).toBe('Film (2001).learnsubs.zip');
	expect(zipName(null, 'Film.2001.mkv')).toBe('Film.2001.learnsubs.zip');
});
it('takes each translation from the newest version that has it', () => {
	const en = { kind: 'subtitles', language: 'en' }, gloss = { kind: 'gloss', language: 'en' }, tw = { kind: 'gloss', language: 'zh', region: 'TW' };
	const old = { _id: 'old', createdAt: 1, translations: [en, gloss, tw] }, mid = { _id: 'mid', createdAt: 2, translations: [gloss] }, last = { _id: 'last', createdAt: 3, translations: [en] };
	expect(newestTranslations([old, last, mid]).map(({ version, tag }) => [version._id, tag])).toEqual([['last', 'learnsub.en'], ['mid', 'gloss.en'], ['old', 'gloss.zh-TW']]);
	expect(newestTranslations([])).toEqual([]);
});
it('tags each translation with its kind and language, the language last', () => {
	expect(downloadName('Film.mkv', 'Film', 'learnsub.en')).toBe('Film.learnsub.en.ass');
	expect(translationTags([{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'en' }, { kind: 'gloss', language: 'zh', region: 'TW' },
		{ kind: 'subtitles', language: 'en' }])).toEqual(['learnsub.en', 'gloss.en', 'gloss.zh-TW', 'learnsub2.en']);
});
const se = (s: number, e: number) => `S${s}E${e}`;
it('follows the title with year and episode', () => {
	expect(jobKickerTail({ year: 2024, media: { kind: 'episode', seasonNumber: 1, episodeNumber: 3 } }, se)).toBe(' · 2024 · S1E3');
	expect(jobKickerTail({ year: 2001 }, se)).toBe(' · 2001');
	expect(jobKickerTail({ media: { kind: 'episode', seasonNumber: 0, episodeNumber: 2 } }, se)).toBe(' · S0E2');
	expect(jobKickerTail({ media: { kind: 'episode', seasonNumber: 1 } }, se)).toBe('');
});
it('says why a job failed by its code, and anything else as some other failure', () => {
	expect(failure('subsMismatch')).toBe('subsMismatch');
	expect(failure('noReport')).toBe('noReport');
	expect(failure('somethingNew')).toBe('other');
	expect(failure(undefined)).toBe('other'); // a job from before codes: only its English error
	expect(failure('constructor')).toBe('other');
});
it('a skipped reason is shown only for a code that has its own words', () => {
	for (const code of ['subsCoverage', 'subsTooLong', 'noDialogue', 'freeLimit']) expect(skippedReason(code)).toBe(code);
	// A code whose words are about a failed job, an unknown one, or none: the job page says nothing more than that it's ready.
	for (const code of ['subsMismatch', 'keyMismatch', 'noReport', 'somethingNew', 'constructor', undefined]) expect(skippedReason(code)).toBeNull();
});
