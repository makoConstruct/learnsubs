import { isLatinReading, isShown, shownTexts, type Romanization, type LocalizedText, type NamedEntity, type WorkMetadata } from './metadata';
import { normalizeLanguage } from '../languages';

// Raw data is confined to this adapter; the rest of the application uses WorkMetadata.
export interface Entity {
	id?: string; lastrevid?: number; missing?: string;
	labels?: Record<string, { language: string; value: string }>;
	aliases?: Record<string, { language: string; value: string }[]>;
	descriptions?: Record<string, { language: string; value: string }>;
	claims?: Record<string, Statement[]>;
}
interface Statement { rank?: string; mainsnak: { snaktype?: string; datavalue?: { value: any } }; qualifiers?: unknown }
// These properties explicitly identify transliterations. English labels/aliases do not.
const romanizationProperties: Record<string, { scheme?: string; languages?: string[]; language?: string }> = {
	P2125: { scheme: 'Revised Hepburn', languages: ['ja'] },
	P1721: { scheme: 'Hanyu Pinyin', languages: ['zh', 'cmn', 'zh-cn', 'zh-tw', 'zh-hans', 'zh-hant'], language: 'cmn' },
	P2001: { scheme: 'Revised Romanization', languages: ['ko'] },
	P1942: { scheme: 'McCune–Reischauer', languages: ['ko'] },
	P2183: { scheme: 'ISO 9' }, P2440: {}, P8991: { scheme: 'ALA-LC' },
	P4187: { scheme: 'Wylie', languages: ['bo'] }, P4189: { scheme: 'THL', languages: ['bo'] },
	P5825: { scheme: 'ISO 15919' }, P7581: { scheme: 'IAST', languages: ['sa'] },
	P10694: { scheme: 'Royal Thai General System', languages: ['th'] },
	P2126: { scheme: 'Georgian national romanization', languages: ['ka'] }
};
function titleRomanizations(statement: Statement, language: string): Romanization[] {
	const qualifiers = statement.qualifiers as Record<string, { snaktype?: string; datavalue?: { value: unknown } }[]> | undefined;
	return Object.entries(romanizationProperties).flatMap(([property, policy]) => {
		if (policy.languages && !policy.languages.includes(language.toLowerCase())) return [];
		return (qualifiers?.[property] ?? []).flatMap(s => {
			const text = s.datavalue?.value;
			if (s.snaktype !== 'value' || typeof text !== 'string' || !text.trim() || text.length > 1000 || !isLatinReading(text)) return [];
			return [{ text, language: policy.language ?? language, source: 'wikidata' as const, property, ...(policy.scheme ? { scheme: policy.scheme } : {}) }];
		});
	}).slice(0, 20);
}
const statements = (e: Entity | undefined, p: string) => (e?.claims?.[p] ?? []).filter(s => s.rank !== 'deprecated' && s.mainsnak?.snaktype === 'value' && s.mainsnak.datavalue);
const values = (e: Entity | undefined, p: string): any[] => statements(e, p).map(s => s.mainsnak.datavalue!.value);
export const ids = (e: Entity | undefined, p: string): string[] => values(e, p).flatMap(v => typeof v?.id === 'string' && /^Q\d+$/.test(v.id) ? [v.id] : []);
const texts = (v?: Entity['labels']): LocalizedText[] => Object.values(v ?? {}).filter(t => typeof t?.value === 'string').map(t => ({ language: t.language, text: t.value }));
export function relatedIds(e: Entity | undefined) { return [...new Set(['P31', 'P279', 'P364', 'P136', 'P495', 'P57', 'P170'].flatMap(p => ids(e, p)))]; }
/** What each wbgetentities request in a lookup asks for: the matched works, the entities they name (labels for genres,
 * countries and creators; language codes; the first type layer) and the rest of the type ancestry. */
export const entityProps = { work: 'labels|aliases|descriptions|claims', related: 'labels|claims', ancestry: 'claims' } as const;
// The claims normalizeEntity reads from each kind: everything about a work; a named entity's ISO codes (P218/P220) and,
// for a work's types, superclasses (P279); only superclasses further up the ancestry.
const keptClaims: Record<string, Set<string>> = {
	[entityProps.work]: new Set(['P31', 'P279', 'P1476', 'P364', 'P218', 'P220', 'P136', 'P495', 'P57', 'P170', 'P577', 'P580', 'P2047']),
	[entityProps.related]: new Set(['P279', 'P218', 'P220']),
	[entityProps.ancestry]: new Set(['P279'])
};
export function compactEntities(entities: Record<string, Entity>, props: string = entityProps.work): Record<string, Entity> {
	const properties = keptClaims[props] ?? keptClaims[entityProps.work], qualified = properties === keptClaims[entityProps.work];
	// A work's labels are its titles, searched in any language; another entity's are names, shown only in a viewer's.
	const labels = (l: NonNullable<Entity['labels']>) => qualified ? l : Object.fromEntries(Object.entries(l).filter(([, t], i) => i === 0 || isShown(t.language)));
	return Object.fromEntries(Object.entries(entities).map(([id, e]) => [id, {
		...(e.id ? { id: e.id } : {}), ...(e.lastrevid ? { lastrevid: e.lastrevid } : {}), ...(e.missing !== undefined ? { missing: e.missing } : {}),
		...(e.labels ? { labels: labels(e.labels) } : {}), ...(e.aliases ? { aliases: e.aliases } : {}), ...(e.descriptions ? { descriptions: e.descriptions } : {}),
		claims: Object.fromEntries(Object.entries(e.claims ?? {}).filter(([p]) => properties.has(p)).map(([p, rows]) => [p, rows.map(s => ({ mainsnak: s.mainsnak, ...(s.rank ? { rank: s.rank } : {}), ...(qualified && s.qualifiers ? { qualifiers: s.qualifiers } : {}) }))]))
	}]));
}
export function parseQid(text: string): string | undefined {
	return /^(?:https:\/\/(?:www\.)?wikidata\.org\/(?:wiki|entity)\/)?(Q[1-9]\d*)\/?$/.exec(text.trim())?.[1];
}
export function retryDelay(value: string | null, attempt: number, now = Date.now()) {
	const seconds = value && /^\d+$/.test(value) ? Number(value) * 1000 : value ? Date.parse(value) - now : NaN;
	return Number.isFinite(seconds) ? Math.max(1000, seconds) : Math.min(60_000, 2000 * 2 ** attempt);
}
/** The languages Wikidata states a work was made in (P364), as WorkMetadata.originalLanguages keeps them: each one's ISO
 * codes (P218, P220) normalised (normalizeLanguage) and deduplicated, except that Mandarin (P220 `cmn`) is kept as
 * `cmn`, apart from the macrolanguage Chinese (P218 `zh`, P220 `zho`), which says nothing of the variety. A language that
 * carries Chinese's code beside a variety's (`cmn`, `yue`) keeps the variety's alone. Codes that name no language
 * (`und`, `mul`, `zxx`, `mis`) say nothing of which was spoken and are left out. */
function statedLanguages(entity: Entity, entities: Record<string, Entity>): string[] {
	return [...new Set(ids(entity, 'P364').flatMap(id => {
		const codes = [...values(entities[id], 'P218'), ...values(entities[id], 'P220')].filter((v): v is string => typeof v === 'string')
			.map(code => code.trim().toLowerCase() === 'cmn' ? 'cmn' : normalizeLanguage(code)).filter(code => code && !['und', 'mul', 'zxx', 'mis'].includes(code));
		return codes.some(code => code === 'cmn' || code === 'yue') ? codes.filter(code => code !== 'zh') : codes;
	}))];
}
export function normalizeEntity(qid: string, entities: Record<string, Entity>, now: number): WorkMetadata | null {
	const entity = entities[qid];
	if (!entity || entity.missing !== undefined) return null;
	const ancestors = new Set<string>();
	let layer = ids(entity, 'P31');
	for (let depth = 0; depth < 7 && ancestors.size < 100; depth++) {
		const fresh = layer.filter(id => !ancestors.has(id));
		fresh.forEach(id => ancestors.add(id)); layer = fresh.flatMap(id => ids(entities[id], 'P279'));
	}
	const movie = ['Q11424', 'Q202866', 'Q24862'].some(id => ancestors.has(id));
	const series = ['Q5398426', 'Q63952888'].some(id => ancestors.has(id));
	// Season groups are represented by the selected series plus the entered season number.
	if (ancestors.has('Q3464665')) return null;
	// Positive video evidence is required; an unknown type is never a selectable work.
	// Music videos/video albums inherit film too; keep their more useful classification.
	const other = ['Q193977', 'Q10590726'].some(id => ancestors.has(id));
	const video = other || ['Q34508', 'Q15416', 'Q1107'].some(id => ancestors.has(id));
	if (!(movie || series || video)) return null;
	const kind = other ? 'other' : movie && !series ? 'movie' : series && !movie ? 'series' : 'other';
	// The stated languages' codes as written, which mark labels in them native where the work has no P1476.
	const originalLanguages = ids(entity, 'P364').flatMap(id => [...values(entities[id], 'P218'), ...values(entities[id], 'P220')]).filter(v => typeof v === 'string');
	const stated = statedLanguages(entity, entities);
	const native: LocalizedText[] = statements(entity, 'P1476').flatMap(s => {
		const v = s.mainsnak.datavalue!.value;
		if (typeof v?.text !== 'string' || typeof v.language !== 'string') return [];
		const romanizations = titleRomanizations(s, v.language);
		return [{ language: v.language, text: v.text, native: true, ...(romanizations.length ? { romanizations } : {}) }];
	});
	const labels = texts(entity.labels).map(t => ({ ...t, ...(!native.length && originalLanguages.includes(t.language) ? { native: true } : {}) }));
	const titles = [...native, ...labels.filter(t => !native.some(n => n.text === t.text && n.language === t.language))];
	const named = (properties: string[]): NamedEntity[] => [...new Set(properties.flatMap(p => ids(entity, p)))].map(id => ({ id, labels: shownTexts(texts(entities[id]?.labels)) }));
	const years = [...new Set(['P577', 'P580'].flatMap(p => values(entity, p)).filter(v => v?.precision >= 9 && typeof v.time === 'string').map(v => Number(/^\+(\d+)-/.exec(v.time)?.[1])).filter(y => y > 0 && Number.isSafeInteger(y)))].sort((a, b) => a - b);
	const runtimes = statements(entity, 'P2047').flatMap(s => {
		const v = s.mainsnak.datavalue!.value, amount = Number(v?.amount);
		if (!Number.isFinite(amount) || amount <= 0 || typeof v.unit !== 'string') return [];
		const unit = v.unit.split('/').at(-1)!, factor = ({ Q11574: 1, Q7727: 60, Q25235: 3600 } as Record<string, number>)[unit];
		return [{ amount, unit, ...(factor ? { seconds: amount * factor } : {}), ...(s.qualifiers ? { qualifiers: JSON.stringify(s.qualifiers) } : {}) }];
	});
	return { qid, kind, titles: titles.length ? titles : [{ language: 'und', text: qid }],
		aliases: Object.values(entity.aliases ?? {}).flat().map(t => ({ language: t.language, text: t.value })), descriptions: shownTexts(texts(entity.descriptions)),
		years, genres: named(['P136']), countries: named(['P495']), creators: named(['P57', 'P170']), runtimes,
		...(stated.length ? { originalLanguages: stated } : {}),
		...(['Q202866', 'Q63952888', 'Q1107'].some(id => ancestors.has(id)) ? { animated: true } : {}),
		...(entity.lastrevid ? { revision: entity.lastrevid } : {}), fetchedAt: now };
}
