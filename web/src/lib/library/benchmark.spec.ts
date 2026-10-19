import { expect, it } from 'vitest';
import cases from './fixtures/coverage-cases.json';
import raw from './fixtures/entities.json';
import { normalizeEntity, type Entity } from './wikidata';
import { displayTitles, rankCandidates } from './metadata';
const entities = raw as Record<string, Entity>;
const extra = ['Q59958500', 'Q23022901', 'Q45751074', 'Q7783672', 'Q3853767', 'Q65061543', 'Q109788700', 'Q110652727'];
const candidates = [...cases.map(c => c.qid), ...extra].flatMap(id => { const m = normalizeEntity(id, entities, 1); return m ? [m] : []; });
it('classifies the recorded screen targets and makes no incorrect preselection across the 49 title variants', () => {
	let suggestions = 0, total = 0;
	for (const c of cases) {
		expect(candidates.find(m => m.qid === c.qid)?.kind).not.toBe('unknown');
		const year = Number(c.title.match(/(?:19|20)\d{2}/)?.[0]);
		for (const title of Object.values(c.queries)) {
			total++;
			const result = rankCandidates(candidates, { title, year });
			if (result.suggested) { suggestions++; expect(result.suggested, title).toBe(c.qid); }
		}
	}
	expect(total).toBe(49); expect(suggestions).toBeGreaterThan(0);
	console.info(`Hydrated benchmark: ${suggestions}/${total} supported suggestions; zero incorrect suggestions.`);
});
it('keeps documented adaptations ambiguous until type and date distinguish them', () => {
	const erased = candidates.filter(c => ['Q59958500', 'Q23022901', 'Q45751074'].includes(c.qid!));
	expect(rankCandidates(erased, { title: '僕だけがいない街', year: 2016 }).suggested).toBeUndefined();
	expect(rankCandidates(erased, { title: '僕だけがいない街', year: 2016, kind: 'movie' }).suggested).toBe('Q23022901');
	const revenants = candidates.filter(c => ['Q7783672', 'Q3853767'].includes(c.qid!));
	expect(rankCandidates(revenants, { title: 'Les Revenants' }).suggested).toBeUndefined();
	expect(rankCandidates(revenants, { title: 'Les Revenants', episodic: true }).suggested).toBe('Q3853767');
	const threeBody = candidates.filter(c => ['Q65061543', 'Q109788700', 'Q110652727'].includes(c.qid!));
	expect(rankCandidates(threeBody, { title: '三体', episodic: true }).suggested).toBeUndefined();
});
it('finds native display titles from original-language codes without guessing from the dub', () => {
	expect(displayTitles(candidates.find(c => c.qid === 'Q107012574')!, 'fr').title).toBe('时光代理人');
	expect(displayTitles(candidates.find(c => c.qid === 'Q155653')!, 'fr').title).toBe('千と千尋の神隠し');
});
