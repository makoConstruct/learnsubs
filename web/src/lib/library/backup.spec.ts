import { expect, it } from 'vitest';
import { upgradeTimings } from '../learnsub/versions';
import { withMedia } from './metadata';
import fixture from '../../../../tests/fixtures/learnsub-v2.json';
const media = { version: 1 as const, kind: 'movie' as const, verification: 'provider-linked' as const, qid: 'Q1', titles: [{ language: 'ja', text: '映画', native: true, romanizations: [{ text: 'Eiga', language: 'ja', source: 'wikidata' as const, property: 'P2125', scheme: 'Revised Hepburn' }] }] };
it('round-trips portable metadata while accepting old and malformed optional metadata', () => {
	const exported = withMedia(fixture, media);
	expect(upgradeTimings(JSON.parse(JSON.stringify(exported))).media).toEqual(media);
	expect(upgradeTimings(fixture).media).toBeUndefined();
	expect(upgradeTimings({ ...fixture, media: { version: 999 } }).media).toBeUndefined();
	expect(withMedia(exported, { ...media, qid: 'Q2' }).media?.qid).toBe('Q2');
});
it('preserves the extension through the permanent v1 migration', () => {
	const legacy = { format: 'learnsub-timings', version: 1, lang: 'ja', tracks: { src: { cues: [] }, en: { cues: [] } }, units: [], media };
	expect(upgradeTimings(legacy).media).toEqual(media);
});
