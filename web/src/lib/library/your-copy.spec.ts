import { describe, expect, it } from 'vitest';
import { compareTracks, copyState, type FileRow } from './your-copy';

type Entry = { _id: string; workId?: string };
const a: Entry = { _id: 'a', workId: 'w' }, b: Entry = { _id: 'b', workId: 'w' }, other: Entry = { _id: 'x', workId: 'x' };
const row = (entry: Entry, audioTrack: number | null, compatible = false): FileRow<Entry> => ({ entry, audioTrack, compatible });

describe('copyState', () => {
	it('matches each of the title\'s recordings the file is known for, with the file\'s track for it', () => {
		const state = copyState([row(a, 1), row(b, 2, true)], 'w');
		expect([...state.matched]).toEqual([['a', row(a, 1)], ['b', row(b, 2, true)]]);
		expect(state.elsewhere).toBeNull();
		expect(state.unknown).toBe(false);
	});
	it('points a file known only for another title to that recording', () => {
		const state = copyState([row(other, 1)], 'w');
		expect(state.matched.size).toBe(0);
		expect(state.elsewhere).toEqual(row(other, 1));
		expect(state.unknown).toBe(false);
	});
	it('says nothing of another title where the file fits a recording here, or of a recording with no title', () => {
		expect(copyState([row(other, 1), row(a, 2)], 'w').elsewhere).toBeNull();
		expect(copyState([row({ _id: 'u' }, 1)], 'w')).toMatchObject({ elsewhere: row({ _id: 'u' }, 1), unknown: false });
	});
	it('knows a file with no row at all as unknown', () => {
		expect(copyState([], 'w')).toEqual({ matched: new Map(), elsewhere: null, unknown: true });
	});
});

describe('compareTracks', () => {
	const ja = { _id: 'a', lang: 'ja' }, en = { _id: 'b', lang: 'en' };
	const jpn = { number: 1, language: 'jpn' }, eng = { number: 2, language: 'eng' }, commentary = { number: 3, language: 'eng', name: 'Commentary' };
	it('takes, for each recording the file isn\'t known for, its first full track in the recording\'s language', () => {
		expect([...compareTracks([ja, en], new Set(['a']), [jpn, commentary, eng])]).toEqual([['b', 2]]);
		expect([...compareTracks([ja, en], new Set(), [jpn, eng])]).toEqual([['a', 1], ['b', 2]]);
	});
	it('compares a file whose one track is untagged with each recording', () => {
		expect([...compareTracks([ja, en], new Set(), [{ number: 1, language: 'und' }])]).toEqual([['a', 1], ['b', 1]]);
	});
	it('leaves out a recording the file has no track for', () => {
		expect([...compareTracks([ja], new Set(), [eng, { number: 4, language: 'fra' }])]).toEqual([]);
		expect([...compareTracks([en], new Set(), [commentary])]).toEqual([]);
		expect([...compareTracks([ja], new Set(), [{ number: 1, language: 'und' }, { number: 2, language: 'und' }])]).toEqual([]); // two untagged: which is it?
	});
	it('compares a Cantonese recording with the Chinese-tagged track whose title says Cantonese', () => {
		// The Last Dance: 国语 "Mandarin" first, 粤语 "Cantonese" second, both tagged only Chinese
		const audio = [{ number: 1, language: 'chi', name: '国语' }, { number: 2, language: 'chi', name: '粤语' }];
		expect([...compareTracks([{ _id: 'r', lang: 'yue' }], new Set(), audio)]).toEqual([['r', 2]]);
		expect([...compareTracks([{ _id: 'r', lang: 'zh' }], new Set(), audio)]).toEqual([['r', 1]]);
	});
});
