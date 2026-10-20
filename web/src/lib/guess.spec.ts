import { describe, expect, it } from 'vitest';
import { guessTitle } from './guess';

describe('filename title hints', () => {
	it.each([
		['[SubsPlease] Tenmaku no Jaadugar - 02 (1080p) [3DA1FD4D].mkv', undefined, 2],
		['Show.S02E03.1080p.mkv', 2, 3],
		['Show.2x03.720p.mkv', 2, 3],
		['Show S00E01 Special.mkv', 0, 1],
		['[Group] Show - 02v2 [1080p].mkv', undefined, 2],
		['Spider-Man 2 (2004).mkv', undefined, undefined]
	])('retains structured TV hints from %s', (name, seasonNumber, episodeNumber) => {
		expect(guessTitle(name)).toMatchObject({ seasonNumber, episodeNumber });
	});
	it.each([
		['[SubsPlease] Tenmaku no Jaadugar - 02 (1080p) [3DA1FD4D].mkv', 'Tenmaku no Jaadugar'],
		['[Group] Show - 02v2 [1080p HEVC AAC] [1234ABCD].mkv', 'Show'],
		['Show.Name.S02E03.Episode.Title.1080p.WEB-DL.mkv', 'Show Name'],
		['Show_Name_1x03_Episode_Title_720p.mkv', 'Show Name'],
		['[SubsPlease] 86 - 01 (1080p).mkv', '86'],
		['[Group] 天幕のジャードゥーガル - 02 (1080p).mkv', '天幕のジャードゥーガル'],
		['[SubsPlease] [Oshi no Ko] - 01 (1080p) [1234ABCD].mkv', '[Oshi no Ko]']
	])('separates release and episode information from %s', (name, title) => {
		expect(guessTitle(name)).toMatchObject({ title, kind: 'series', year: undefined });
	});
	it.each([
		['The.Wind.Rises.2013.1080p.BluRay.mkv', 'The Wind Rises', 2013],
		['[Group] The Wind Rises (2013) [1080p] [ABCD1234].mkv', 'The Wind Rises', 2013],
		['Film.2001.mp4', 'Film', 2001],
		['1917.2019.1080p.mkv', '1917', 2019],
		['[Group] 1917.2019.1080p.mkv', '1917', 2019],
		['2001.A.Space.Odyssey.1968.1080p.mkv', '2001 A Space Odyssey', 1968],
		['1917.mkv', '1917', undefined],
		['2001 A Space Odyssey.mkv', '2001 A Space Odyssey', undefined],
		['Blade Runner 2049.mkv', 'Blade Runner 2049', undefined],
		['Evangelion 1.11 (You Are Not Alone) [1080p].mkv', 'Evangelion 1.11 (You Are Not Alone)', undefined],
		['Spider-Man 2 (2004) 1080p.mkv', 'Spider-Man 2', 2004],
		['[Oshi no Ko].mkv', '[Oshi no Ko]', undefined],
		['[REC].2007.1080p.mkv', '[REC]', 2007]
	])('preserves meaningful title text in %s', (name, title, year) => {
		expect(guessTitle(name)).toMatchObject({ title, year, kind: 'movie' });
	});
	it.each([['VID_20240101_123456.mp4'], ['20240101.mkv'], ['video.mp4'], ['____.mkv']])('finds no title in %s', (name) => {
		expect(guessTitle(name).found).toBe(false);
	});
	it.each([['1917.mkv'], ['[SubsPlease] 86 - 01 (1080p).mkv'], ['The.Wind.Rises.2013.mkv']])('finds a title in %s', (name) => {
		expect(guessTitle(name).found).toBe(true);
	});
});
