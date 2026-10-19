import { expect, it } from 'vitest';
import { normalizeEntity, parseQid, retryDelay, compactEntities } from './wikidata';

const claim = (value: unknown, rank = 'normal', qualifiers?: unknown) => ({ rank, mainsnak: { snaktype: 'value', datavalue: { value } }, ...(qualifiers ? { qualifiers } : {}) });
it('normalizes native monolingual titles, subclasses, runtime units and statement ranks', () => {
	const entities = {
		Q1: { id: 'Q1', lastrevid: 42, labels: { en: { language: 'en', value: 'Film' }, ja: { language: 'ja', value: '映画' } }, claims: {
			P31: [claim({ id: 'Q99' })], P1476: [claim({ language: 'ja', text: '映画' })], P577: [claim({ time: '+2001-01-01T00:00:00Z', precision: 9 })],
			P2047: [claim({ amount: '+125', unit: 'http://www.wikidata.org/entity/Q7727' }), claim({ amount: '+2', unit: 'http://www.wikidata.org/entity/Q25235' }), claim({ amount: '+42', unit: '1' }), claim({ amount: '+10', unit: 'http://www.wikidata.org/entity/Q11574' }, 'deprecated')]
		} }, Q99: { id: 'Q99', claims: { P279: [claim({ id: 'Q11424' })] } }
	};
	const m = normalizeEntity('Q1', entities, 123)!;
	expect(m).toMatchObject({ kind: 'movie', revision: 42, years: [2001], fetchedAt: 123 });
	expect(m.titles[0]).toEqual({ language: 'ja', text: '映画', native: true });
	expect(m.runtimes.map(r => r.seconds)).toEqual([7500, 7200, undefined]);
});
it('rejects non-screen entities and handles cycles or incomplete types conservatively', () => {
	expect(normalizeEntity('Q1', { Q1: { claims: { P31: [claim({ id: 'Q5' })] } } }, 1)).toBeNull();
	expect(normalizeEntity('Q1', { Q1: { labels: { en: { language: 'en', value: 'Maybe' } }, claims: { P31: [claim({ id: 'Q99' })] } }, Q99: { claims: { P279: [claim({ id: 'Q99' })] } } }, 1)?.kind).toBe('unknown');
});
it('only accepts Wikidata entity IDs/links and honors numeric or dated Retry-After', () => {
	expect(parseQid('https://www.wikidata.org/wiki/Q42')).toBe('Q42');
	expect(parseQid('Q42')).toBe('Q42');
	expect(parseQid('https://evil.example/Q42')).toBeUndefined();
	expect(retryDelay('12', 0, 0)).toBe(12000);
	expect(retryDelay('Thu, 01 Jan 1970 00:01:00 GMT', 0, 0)).toBe(60000);
	expect(retryDelay(null, 1, 0)).toBeGreaterThanOrEqual(2000);
});
it('bounds cached entity data to metadata claims without statement references', () => {
	const value = { Q1: { id: 'Q1', claims: { P2047: [{ ...claim({ amount: '+125', unit: 'http://www.wikidata.org/entity/Q7727' }), references: [{ huge: 'irrelevant references' }] }], P99999: [claim('unrelated')] } } };
	expect(compactEntities(value)).toEqual({ Q1: { id: 'Q1', claims: { P2047: [claim({ amount: '+125', unit: 'http://www.wikidata.org/entity/Q7727' })] } } });
});
