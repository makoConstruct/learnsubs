import { expect, it } from 'vitest';
import { normalizeEntity, parseQid, retryDelay, compactEntities, entityProps, type Entity } from './wikidata';
import { likelyDub } from '../render/track-choice';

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
it('keeps the languages Wikidata states a work was made in (P364), Mandarin as cmn, and none when it states none', () => {
	const work = (...languages: string[]) => ({ id: 'Q1', claims: { P31: [claim({ id: 'Q11424' })], ...(languages.length ? { P364: languages.map(id => claim({ id })) } : {}) } });
	const stated = (entities: Record<string, Entity>) => normalizeEntity('Q1', entities, 1)!.originalLanguages;
	// As fetched 2026-11-24: Yue Chinese (Q7033959) P220 yue; Chinese (Q7850) P218 zh, P220 zho; Mandarin (Q9192) P220 cmn.
	const yue = { id: 'Q7033959', claims: { P220: [claim('yue')] } };
	const chinese = { id: 'Q7850', claims: { P218: [claim('zh')], P220: [claim('zho')] } };
	const mandarin = { id: 'Q9192', claims: { P220: [claim('cmn')] } };
	expect(stated({ Q1: work('Q7033959'), Q7033959: yue })).toEqual(['yue']);
	expect(stated({ Q1: work('Q7850'), Q7850: chinese })).toEqual(['zh']);
	expect(stated({ Q1: work('Q9192'), Q9192: mandarin })).toEqual(['cmn']);
	expect(normalizeEntity('Q1', { Q1: work() }, 1)).not.toHaveProperty('originalLanguages');
	// Two languages, deduplicated, normalised (ja, jpn → ja); a language entity with Chinese's code and a variety's keeps the variety's.
	const japanese = { id: 'Q5287', claims: { P218: [claim('ja')], P220: [claim('jpn')] } };
	expect(stated({ Q1: work('Q5287', 'Q7850', 'Q5287'), Q5287: japanese, Q7850: chinese })).toEqual(['ja', 'zh']);
	expect(stated({ Q1: work('Q2'), Q2: { claims: { P218: [claim('zh')], P220: [claim('cmn')] } } })).toEqual(['cmn']);
	expect(stated({ Q1: work('Q2'), Q2: { claims: { P218: [claim('zh')], P220: [claim('yue')] } } })).toEqual(['yue']);
	expect(stated({ Q1: work('Q7850', 'Q9192'), Q7850: chinese, Q9192: mandarin })).toEqual(['zh', 'cmn']);
	// Codes that name no language (mul "multiple languages", zxx "no linguistic content") say nothing; an entity without
	// codes neither (cases written for the test).
	expect(stated({ Q1: work('Q2', 'Q7033959'), Q2: { claims: { P220: [claim('mul')] } }, Q7033959: yue })).toEqual(['yue']);
	expect(normalizeEntity('Q1', { Q1: work('Q2', 'Q3'), Q2: { claims: { P220: [claim('zxx')] } }, Q3: { claims: {} } }, 1)).not.toHaveProperty('originalLanguages');
	expect(normalizeEntity('Q1', { Q1: work('Q2'), Q2: { claims: { P220: [claim('zxx')] } } }, 1)).not.toHaveProperty('originalLanguages');
	expect(stated({ Q1: work('Q2', 'Q5287'), Q2: { claims: { P220: [claim('mul')] } }, Q5287: japanese })).toEqual(['ja']);
});
it('reads Cantonese, whose only ISO code Wikidata deprecates, as yue, and keeps no statement where a language has no code', () => {
	const work = (...languages: string[]) => ({ id: 'Q1', claims: { P31: [claim({ id: 'Q11424' })], P364: languages.map(id => claim({ id })) } });
	const stated = (entities: Record<string, Entity>) => normalizeEntity('Q1', entities, 1)!.originalLanguages;
	// As fetched 2026-11-24: Cantonese (Q9186), stated by 1,355 films, has P220 and P305 `yue` at deprecated rank only;
	// Standard Chinese (Q727694) P219 chi and zho deprecated, P220 cmn; English (Q1860) P218 en, P220 eng.
	const cantonese = { id: 'Q9186', claims: { P220: [claim('yue', 'deprecated')], P305: [claim('yue', 'deprecated')] } };
	const standardChinese = { id: 'Q727694', claims: { P219: [claim('chi', 'deprecated'), claim('zho', 'deprecated')], P220: [claim('cmn')] } };
	const english = { id: 'Q1860', claims: { P218: [claim('en')], P220: [claim('eng')] } };
	const japanese = { id: 'Q5287', claims: { P218: [claim('ja')], P220: [claim('jpn')] } };
	// A Hong Kong film: its Chinese title tagged zh-hant, a Cantonese and a Mandarin track.
	const titles = ['zh-hant'], audio = ['yue', 'zh'];
	const dubs = (languages: string[]) => ['yue', 'zh'].map(l => likelyDub(l, titles, audio, languages));
	expect(stated({ Q1: work('Q9186'), Q9186: cantonese })).toEqual(['yue']);
	const both = stated({ Q1: work('Q9186', 'Q727694'), Q9186: cantonese, Q727694: standardChinese })!;
	expect(both).toEqual(['yue', 'cmn']);
	expect(dubs(both)).toEqual([false, false]);
	const withEnglish = stated({ Q1: work('Q9186', 'Q1860'), Q9186: cantonese, Q1860: english })!;
	expect(withEnglish).toEqual(['yue', 'en']);
	expect(dubs(withEnglish)).toEqual([false, true]); // the Mandarin track a dub, the Cantonese not
	// A language with no code at normal rank and none in the table (written for the test), beside Japanese: no statement,
	// so the titles decide, as before the statement was kept. Its deprecated code is not read.
	const codeless = { id: 'Q2', claims: { P220: [claim('xyz', 'deprecated')] } };
	expect(normalizeEntity('Q1', { Q1: work('Q2', 'Q5287'), Q2: codeless, Q5287: japanese }, 1)).not.toHaveProperty('originalLanguages');
	// A language entity not loaded at all counts the same.
	expect(normalizeEntity('Q1', { Q1: work('Q5287', 'Q404'), Q5287: japanese }, 1)).not.toHaveProperty('originalLanguages');
});
it('rejects non-screen entities and handles cycles or incomplete types conservatively', () => {
	expect(normalizeEntity('Q1', { Q1: { claims: { P31: [claim({ id: 'Q5' })] } } }, 1)).toBeNull();
	expect(normalizeEntity('Q1', { Q1: { labels: { en: { language: 'en', value: 'Maybe' } }, claims: { P31: [claim({ id: 'Q99' })] } }, Q99: { claims: { P279: [claim({ id: 'Q99' })] } } }, 1)).toBeNull();
});
it('excludes unclassified light-novel volumes, missing types', () => {
 for (const types of [[], ['Q999']]) {
  expect(normalizeEntity('Q1', { Q1: { claims: { P31: types.map(id => claim({ id })) } } }, 1)).toBeNull();
 }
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

it('keeps only what normalization reads of related and ancestry entities, and normalizes the same', () => {
	const text = (value: string) => ({ en: { language: 'en', value }, ja: { language: 'ja', value: `${value}・日本語` } });
	const full = (id: string, claims: Record<string, unknown[]>): Entity => ({ id, labels: text(id), aliases: { en: [{ language: 'en', value: `${id} alias` }] }, descriptions: text('about'), claims: claims as Entity['claims'] });
	const work = full('Q1', { P31: [claim({ id: 'Q11424' })], P364: [claim({ id: 'Q5287' })], P136: [claim({ id: 'Q130232' })], P57: [claim({ id: 'Q7' })], P1476: [claim({ language: 'ja', text: '映画' }, 'normal', { P2125: [{ snaktype: 'value', datavalue: { value: 'Eiga' } }] })] });
	const related = { Q11424: full('Q11424', { P31: [claim({ id: 'Q0' })], P279: [claim({ id: 'Q900' }, 'normal', { P580: [] })] }), Q5287: full('Q5287', { P218: [claim('ja')], P220: [claim('jpn')], P31: [claim({ id: 'Q0' })] }),
		Q130232: full('Q130232', { P31: [claim({ id: 'Q0' })] }), Q7: full('Q7', { P31: [claim({ id: 'Q5' })] }) };
	const ancestry = { Q900: full('Q900', { P31: [claim({ id: 'Q0' })], P279: [claim({ id: 'Q34508' })] }) };
	const strip = (e: Record<string, Entity>, props: string[]) => Object.fromEntries(Object.entries(e).map(([id, x]) => [id, Object.fromEntries(Object.entries(x).filter(([k]) => k === 'id' || props.includes(k)))]));
	const split = { ...compactEntities({ Q1: work }), ...compactEntities(strip(related, ['labels', 'claims']), entityProps.related), ...compactEntities(strip(ancestry, ['claims']), entityProps.ancestry) };
	expect(split.Q11424).toEqual({ id: 'Q11424', labels: text('Q11424'), claims: { P279: [claim({ id: 'Q900' })] } });
	expect(split.Q5287.claims).toEqual({ P218: [claim('ja')], P220: [claim('jpn')] });
	expect(split.Q900).toEqual({ id: 'Q900', claims: { P279: [claim({ id: 'Q34508' })] } });
	const before = normalizeEntity('Q1', compactEntities({ Q1: work, ...related, ...ancestry }), 1);
	expect(before).toMatchObject({ kind: 'movie', genres: [{ id: 'Q130232', labels: [{ text: 'Q130232' }, { text: 'Q130232・日本語' }] }], creators: [{ id: 'Q7', labels: [{ text: 'Q7' }, { text: 'Q7・日本語' }] }] });
	expect(before?.titles.map(t => [t.text, t.native, t.romanizations?.[0].text])).toEqual([['映画', true, 'Eiga'], ['Q1', undefined, undefined], ['Q1・日本語', undefined, undefined]]);
	expect(normalizeEntity('Q1', split, 1)).toEqual(before);
});

it('associates provider romanization qualifiers with their own native titles, preserving provider spelling', () => {
 const snak = (value: string) => ({ snaktype: 'value', datavalue: { value } });
 const entities = { Q1: { claims: { P31: [claim({ id: 'Q11424' })], P1476: [
  claim({ language: 'ja', text: '薬屋のひとりごと' }, 'normal', { P2125: [snak('Kusuriya no Hitorigoto')] }),
  claim({ language: 'zh', text: '卧虎藏龙' }, 'normal', { P1721: [snak('Wòhǔ Cánglóng')] }),
  claim({ language: 'ko', text: '기생충' }, 'normal', { P2001: [snak('Gisaengchung')] }),
  claim({ language: 'ru', text: 'Солярис' }, 'normal', { P2440: [snak('Solyaris'), snak('ソラリス')] })
 ] }, aliases: { en: [{ language: 'en', value: 'The Apothecary Diaries' }] } } };
 const metadata = normalizeEntity('Q1', compactEntities(entities), 1)!;
 expect(metadata.titles.map(t => t.romanizations)).toEqual([
  [{ text: 'Kusuriya no Hitorigoto', language: 'ja', source: 'wikidata', property: 'P2125', scheme: 'Revised Hepburn' }],
  [{ text: 'Wòhǔ Cánglóng', language: 'cmn', source: 'wikidata', property: 'P1721', scheme: 'Hanyu Pinyin' }],
  [{ text: 'Gisaengchung', language: 'ko', source: 'wikidata', property: 'P2001', scheme: 'Revised Romanization' }],
  [{ text: 'Solyaris', language: 'ru', source: 'wikidata', property: 'P2440' }]
 ]);
 expect(metadata.aliases[0].romanizations).toBeUndefined();
});

it('does not impose Mandarin on Cantonese or use unrelated translations as readings', () => {
 const snak = { snaktype: 'value', datavalue: { value: 'Mandarin reading' } };
 const m = normalizeEntity('Q1', { Q1: { claims: { P31: [claim({ id: 'Q11424' })], P1476: [claim({ language: 'yue', text: '香港' }, 'normal', { P1721: [snak] })] }, labels: { en: { language: 'en', value: 'Hong Kong' } } } }, 1)!;
 expect(m.titles[0].romanizations).toBeUndefined();
});

it('preserves modifier letters used in provider romanizations', () => {
 const readings = ['Shinʼichi', 'ʿArabī', 'Obʺekt'];
 const m = normalizeEntity('Q1', { Q1: { claims: { P31: [claim({ id: 'Q11424' })], P1476: [claim({ language: 'ar', text: 'العربية' }, 'normal', { P2440: readings.map(value => ({ snaktype: 'value', datavalue: { value } })) })] } } }, 1)!;
 expect(m.titles[0].romanizations?.map(r => r.text)).toEqual(readings);
});

it('accepts other video formats but excludes audio, print and games even with broad audiovisual ancestry', () => {
 for (const type of ['Q34508', 'Q15416', 'Q193977']) {
  expect(normalizeEntity('Q1', { Q1: { claims: { P31: [claim({ id: type })] } } }, 1)?.kind).toBe('other');
 }
 for (const type of ['Q7366', 'Q482994', 'Q7889', 'Q571']) {
  expect(normalizeEntity('Q1', { Q1: { claims: { P31: [claim({ id: type })] } }, [type]: { claims: { P279: [claim({ id: 'Q2431196' })] } } }, 1)).toBeNull();
 }
});
it('retains video albums despite their audio-album ancestry', () => {
 const m = normalizeEntity('Q1', {
  Q1: { claims: { P31: [claim({ id: 'Q10590726' })] } },
  Q10590726: { claims: { P279: [claim({ id: 'Q482994' }), claim({ id: 'Q11424' })] } }
 }, 1);
 expect(m?.kind).toBe('other');
});
it('keeps season groupings out of the picker that identifies a series and then its episode', () => {
 expect(normalizeEntity('Q1', {
  Q1: { claims: { P31: [claim({ id: 'Q100269041' })] } },
  Q100269041: { claims: { P279: [claim({ id: 'Q3464665' }), claim({ id: 'Q1107' })] } }
 }, 1)).toBeNull();
});
it('keeps a work’s labels in every language, and other entities’ only in a viewer’s', () => {
	const labels = Object.fromEntries(['ab', 'en', 'ace', 'fr'].map((language) => [language, { language, value: `name ${language}` }]));
	expect(Object.keys(compactEntities({ Q1: { labels } })['Q1'].labels!)).toEqual(['ab', 'en', 'ace', 'fr']);
	expect(Object.keys(compactEntities({ Q2: { labels } }, entityProps.related)['Q2'].labels!)).toEqual(['ab', 'en', 'fr']);
});
