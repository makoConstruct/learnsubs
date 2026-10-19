/** Optional read-only upstream smoke test. --record saves compact regression fixtures locally. */
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { compactEntities, ids, relatedIds, normalizeEntity, retryDelay, type Entity } from '../src/lib/library/wikidata';
import { rankCandidates } from '../src/lib/library/metadata';
const cases: { qid: string; title: string; language: string; queries: Record<string, string> }[] = JSON.parse(await readFile(new URL('../src/lib/library/fixtures/coverage-cases.json', import.meta.url), 'utf8'));
const collisionIds = ['Q59958500', 'Q23022901', 'Q45751074', 'Q7783672', 'Q3853767', 'Q65061543', 'Q109788700', 'Q110652727'];
const wanted = [...cases.map(c => c.qid), ...collisionIds];
const entities: Record<string, Entity> = {};
let nextAt = 0;
async function get(params: Record<string, string>) {
	for (let attempt = 0; ; attempt++) {
		await delay(Math.max(0, nextAt - Date.now()));
		const response = await fetch(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ ...params, format: 'json', maxlag: '5' })}`, { headers: { 'User-Agent': 'Learnsubs/1.0 (https://learnsubs.dreamshrine.org; media metadata lookup)' }, signal: AbortSignal.timeout(10000) });
		nextAt = Date.now() + 1000;
		if (!response.ok) {
			if (attempt < 2 && (response.status === 429 || response.status >= 500)) { nextAt = Date.now() + retryDelay(response.headers.get('Retry-After'), attempt); continue; }
			throw new Error(`Wikidata HTTP ${response.status}`);
		}
		const data = await response.json();
		if (data.error) throw new Error(`Wikidata API ${data.error.code}`);
		return data;
	}
}
async function hydrate(wantedIds: string[]) {
	const missing = [...new Set(wantedIds)].filter(id => !entities[id]).sort();
	for (let i = 0; i < missing.length; i += 50) Object.assign(entities, compactEntities((await get({ action: 'wbgetentities', ids: missing.slice(i, i + 50).join('|'), props: 'labels|aliases|descriptions|claims' })).entities));
}
await hydrate(wanted);
await hydrate(wanted.flatMap(id => relatedIds(entities[id])));
let layer = wanted.flatMap(id => ids(entities[id], 'P31'));
const seen = new Set<string>();
for (let depth = 0; depth < 6 && seen.size < 100; depth++) {
	layer = [...new Set(layer)].filter(id => !seen.has(id)).slice(0, 100 - seen.size);
	if (!layer.length) break;
	await hydrate(layer); layer.forEach(id => seen.add(id)); layer = layer.flatMap(id => ids(entities[id], 'P279'));
}
const normalized = wanted.map(id => normalizeEntity(id, entities, Date.now()));
console.log(JSON.stringify({ entityCount: Object.keys(entities).length, targets: normalized.map(m => ({ qid: m?.qid, kind: m?.kind, title: m?.titles[0]?.text })) }, null, 2));
if (normalized.some(m => !m || m.kind === 'unknown')) throw new Error('Some benchmark screen works could not be classified.');
const search = await get({ action: 'wbsearchentities', search: cases[0].queries.native, language: cases[0].language, uselang: 'en', type: 'item', limit: '10' });
if (!search.search.some((r: { id: string }) => r.id === cases[0].qid)) throw new Error('Smoke search missed Spirited Away.');
const match = rankCandidates(normalized.filter(m => !!m), { title: cases[0].queries.native, durationSeconds: 7500 });
if (match.suggested !== cases[0].qid) throw new Error('Smoke matching did not suggest Spirited Away.');
if (process.argv.includes('--record')) {
	// Retain the languages exercised by this corpus and only the statement values consumed by the adapter.
	const languages = new Set(['en', 'fr', 'ja', 'zh', 'zh-hans', 'zh-hant', 'mul']);
	const fixture = Object.fromEntries(Object.entries(entities).map(([id, entity]) => [id, {
		...entity,
		labels: Object.fromEntries(Object.entries(entity.labels ?? {}).filter(([language]) => languages.has(language))),
		aliases: Object.fromEntries(Object.entries(entity.aliases ?? {}).filter(([language]) => languages.has(language))),
		descriptions: Object.fromEntries(Object.entries(entity.descriptions ?? {}).filter(([language]) => languages.has(language))),
		claims: Object.fromEntries(Object.entries(entity.claims ?? {}).map(([property, rows]) => [property, rows.map(row => ({ rank: row.rank, mainsnak: { snaktype: row.mainsnak.snaktype, ...(row.mainsnak.datavalue ? { datavalue: row.mainsnak.datavalue } : {}) }, ...(property === 'P2047' && row.qualifiers ? { qualifiers: row.qualifiers } : {}) }))]))
	}]));
	await writeFile(new URL('../src/lib/library/fixtures/entities.json', import.meta.url), JSON.stringify(fixture, null, 2) + '\n');
}
console.log('Live search, hydration, classification, and supported matching passed.');
