import { expect, it } from 'vitest';
import { downloadName, jobKicker } from './job-labels';

it('names the download after the video when there is one', () => expect(downloadName('Film (2001).mkv', 'Film')).toBe('Film (2001).ass'));
it('falls back to the title, made safe for a file system', () => {
	expect(downloadName(null, 'Fate/Zero: Re?')).toBe('Fate_Zero_ Re_.ass');
	expect(downloadName(null, '  ')).toBe('learnsub.ass');
	expect(downloadName(null, 'Film.2001.MKV')).toBe('Film.2001.ass'); // a plain cowatch film's title is its file's name
	expect(downloadName(null, 'Re:Zero 2.5')).toBe('Re_Zero 2.5.ass');
});
const se = (s: number, e: number) => `S${s}E${e}`;
it('joins title, year and episode', () => {
	expect(jobKicker({ title: 'Show', year: 2024, media: { kind: 'episode', seasonNumber: 1, episodeNumber: 3 } }, se)).toBe('Show · 2024 · S1E3');
	expect(jobKicker({ title: 'Film', year: 2001 }, se)).toBe('Film · 2001');
	expect(jobKicker({ title: 'Show', media: { kind: 'episode', seasonNumber: 0, episodeNumber: 2 } }, se)).toBe('Show · S0E2');
	expect(jobKicker({ title: 'Show', media: { kind: 'episode', seasonNumber: 1 } }, se)).toBe('Show');
});
