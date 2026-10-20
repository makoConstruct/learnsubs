import { describe, expect, it } from 'vitest';
import { parseMeta } from './meta';

const unit = (id: unknown) => ({ id, start: 1, end: 2, src_words: [], en_words: [], influence: null });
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
});
