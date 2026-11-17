import { describe, expect, it } from 'vitest';
import { parseMeta } from './meta';
import { Fault } from '../fault';

const unit = (id: unknown) => ({ id, start: 1, end: 2, src_words: [], tr_words: [], influence: null });
const learnsub = (units: unknown[]) => ({ version: 3, translations: [{ kind: 'subtitles', language: 'en', units }] });
const track = (number: unknown, extra = {}) => ({ number, codec: 'S_TEXT/UTF8', language: 'eng', name: '', isDefault: true, isForced: false,
	cues: [{ start: 0, end: 1000, text: 'Hi' }], supported: true, ...extra });

describe('the film details a peer sends', () => {
	it('keeps what the source sent', () => {
		expect(parseMeta({ title: 'Film', lang: 'ja', learnsub: learnsub([unit(0), unit(1)]) }))
			.toMatchObject({ title: 'Film', lang: 'ja', learnsub: { units: [unit(0), unit(1)] } });
		const plain = { kind: 'plain', title: 'Film', audioTrack: 2, subtitles: [track(1), track(2, { supported: false, reason: 'image', cues: [] })] };
		expect(parseMeta(JSON.parse(JSON.stringify(plain)))).toEqual(plain);
	});

	it('keeps the signs of the source’s learnsub, and drops ones that aren’t sound, keeping the film', () => {
		const signs = { en: [[1000, 2500, 'EXIT']] };
		const film = (s: unknown) => JSON.parse(JSON.stringify({ title: 'Film', lang: 'ja', learnsub: { ...learnsub([unit(0)]), signs: s } }));
		expect(parseMeta(film(signs))).toMatchObject({ title: 'Film', learnsub: { signs, units: [unit(0)] } });
		const m = parseMeta(film({ en: [[2500, 1000, 'EXIT']] }));
		expect(m).toMatchObject({ title: 'Film', learnsub: { units: [unit(0)] } });
		expect('learnsub' in m && 'signs' in m.learnsub).toBe(false);
	});

	it('rejects what would crash the player', () => {
		const bad: unknown[] = [
			null, 'film', { title: 7, lang: 'ja', learnsub: learnsub([]) },
			{ title: 'Film', lang: 'ja', learnsub: learnsub([unit(0), unit(0)]) }, // duplicate keys in the subtitles' each
			{ title: 'Film', lang: 'ja', learnsub: learnsub([unit('x')]) },
			{ title: 'Film', kind: 'other' },
			{ kind: 'plain', title: 'Film', subtitles: [track(1), track(1)] }, // duplicate keys in the track menu
			{ kind: 'plain', title: 'Film', subtitles: {} },
			{ kind: 'plain', title: 'Film', subtitles: [track('1')] },
			{ kind: 'plain', title: 'Film', subtitles: [track(1, { cues: [{ start: 0, end: 'x', text: 'Hi' }] })] },
			{ kind: 'plain', title: 'Film', audioTrack: 1.5, subtitles: [] }
		];
		for (const m of bad) expect(() => parseMeta(m), JSON.stringify(m)).toThrow();
	});

	it('says what was wrong by a stable code, in no language', () => {
		const code = (m: unknown) => { try { parseMeta(m); } catch (e) { return e instanceof Fault ? e.code : e; } };
		expect(code(null)).toBe('meta.notObject');
		expect(code({ kind: 'plain', title: 'Film', subtitles: {} })).toBe('meta.tracks');
		expect(code({ kind: 'plain', title: 'Film', subtitles: [track(1), track(1)] })).toBe('meta.duplicate');
		expect(code({ title: 'Film', lang: 'ja', learnsub: learnsub([unit(0), unit(0)]) })).toBe('learnsub.unitId');
	});

	it('keeps where the film’s Cues are when that is a range of its bytes, and drops it otherwise, keeping the rest', () => {
		const film = { title: 'Film', lang: 'ja', learnsub: learnsub([]) };
		expect(parseMeta({ ...film, cues: [1000, 3000] }).cues).toEqual([1000, 3000]);
		for (const x of [[3000, 1000], [0, 1 << 30], [-1, 5], [1.5, 4], [1, 2, 3], 'x', null]) {
			const m = parseMeta({ ...film, cues: x });
			expect('cues' in m, JSON.stringify(x)).toBe(false);
			expect(m.title).toBe('Film');
		}
	});

	it('keeps the film’s index when it is sound, and drops it otherwise, keeping the rest', () => {
		const film = { title: 'Film', lang: 'ja', learnsub: learnsub([]) };
		const index = [[0, 4000], [1.5, 90_000], [3, 200_000]];
		expect(parseMeta({ ...film, index }).index).toEqual(index);
		expect(parseMeta({ kind: 'plain', title: 'Film', subtitles: [], index }).index).toEqual(index);
		const bad: unknown[] = [
			{}, [], [[0, 1, 2]], [[0, 4000], [0, 5000]], [[0, 4000], [1, 4000]], [[1, 4000], [0, 5000]], [[0, -1]], [[-1, 0]],
			[[0, 1.5]], [[NaN, 0]], [[0, '1']], Array.from({ length: 8193 }, (_, i) => [i, i])
		];
		for (const x of bad) {
			const m = parseMeta({ ...film, index: x });
			expect(m.title, JSON.stringify(x).slice(0, 50)).toBe('Film');
			expect('index' in m, JSON.stringify(x).slice(0, 50)).toBe(false);
		}
	});
});
