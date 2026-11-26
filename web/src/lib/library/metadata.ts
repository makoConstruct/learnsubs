/** Provider-neutral display and portable identity. No file-compatibility evidence belongs here. */
import type { Id } from '../../../convex/_generated/dataModel';
import { LANGUAGES, NO_LANGUAGE_CODES, isChinese, normalizeLanguage, primarySubtag } from '../languages';
/** Readings are attached to the exact source title, never inferred from a translated label. */
export interface Romanization { text: string; language: string; source: 'wikidata'; property?: string; aliasLanguage?: string; scheme?: string }
export interface LocalizedText { language: string; text: string; native?: boolean; romanizations?: Romanization[] }
export interface NamedEntity { id: string; labels: LocalizedText[] }
export interface RuntimeClaim { amount: number; unit: string; seconds?: number; qualifiers?: string }
export interface WorkMetadata {
	qid?: string; kind: 'movie' | 'series' | 'other' | 'unknown'; titles: LocalizedText[]; aliases: LocalizedText[];
	descriptions: LocalizedText[]; years: number[]; genres: NamedEntity[]; countries: NamedEntity[]; creators: NamedEntity[];
	runtimes: RuntimeClaim[]; animated?: boolean; revision?: number; fetchedAt: number;
	/** The languages Wikidata states the work was made in (P364), normalised, with Mandarin kept as `cmn` apart from the
	 * macrolanguage `zh` (wikidata.ts statedLanguages). Absent where it states none, and on works stored before it was kept. */
	originalLanguages?: string[];
}
export interface IdentityDraft {
	title: string; kind: 'movie' | 'series' | 'other'; existingId?: Id<'works'>; qid?: string;
	seasonNumber?: number; episodeNumber?: number; unverified?: boolean;
}
export interface MediaIdentity {
	version: 1; kind: 'movie' | 'episode' | 'other'; verification: 'provider-linked' | 'unverified';
	titles: LocalizedText[]; qid?: string; seriesQid?: string; seasonNumber?: number; episodeNumber?: number;
}
export const normalizedTitle = (s: string) => s.trim().replace(/\s+/g, ' ').normalize('NFKC').toLowerCase();
/** Discovery only: accent folding must not change automatic identity evidence. */
/** Matching that ignores punctuation and spacing ("Spider-Man" = "Spiderman"), but not accents or readings. */
const looseTitle = (s: string) => normalizedTitle(s).replace(/[\p{P}\p{S}\s]/gu, '');
export const searchableTitle = (s: string) => normalizedTitle(s).normalize('NFD').replace(/\p{M}/gu, '');
export const titleSearchTexts = (metadata?: Pick<WorkMetadata, 'titles' | 'aliases'>) => [...(metadata?.titles ?? []), ...(metadata?.aliases ?? [])].flatMap(t => [t.text, ...(t.romanizations ?? []).map(r => r.text)]);
// U+02B9–02BF includes modifier apostrophes, primes, hamza and ayn used by romanization schemes.
export const isLatinReading = (text: string) => /\p{Script=Latin}/u.test(text) && !/[^\p{Script=Latin}\u02B9-\u02BF\p{M}\p{N}\p{P}\p{Z}\p{S}\s]/u.test(text);
function portableTitle(t: LocalizedText): LocalizedText {
	const romanizations = Array.isArray(t.romanizations) ? t.romanizations.slice(0, 20).flatMap(r => {
		if (!r || typeof r.text !== 'string' || !r.text.trim() || r.text.length > 1000 || !isLatinReading(r.text) || typeof r.language !== 'string' || !/^[a-zA-Z0-9-]{1,35}$/.test(r.language) || r.source !== 'wikidata' || r.scheme !== undefined && (typeof r.scheme !== 'string' || r.scheme.length > 100)) return [];
		const property = typeof r.property === 'string' && /^P[1-9]\d*$/.test(r.property) && r.aliasLanguage === undefined;
		const alias = typeof r.aliasLanguage === 'string' && /^[a-zA-Z0-9-]{1,35}$/.test(r.aliasLanguage) && r.property === undefined;
		if (!property && !alias) return [];
		return [{ text: r.text, language: r.language, source: r.source, ...(property ? { property: r.property } : { aliasLanguage: r.aliasLanguage }), ...(r.scheme ? { scheme: r.scheme } : {}) }];
	}) : [];
	return { language: t.language, text: t.text, ...(t.native ? { native: true } : {}), ...(romanizations.length ? { romanizations } : {}) };
}
/** Keep an administrator's alias choice only while the same provider still supplies it for the same title. */
export function preserveRomanizationChoices(next: WorkMetadata, previous?: WorkMetadata): WorkMetadata {
	if (!previous?.qid || previous.qid !== next.qid) return next;
	return { ...next, titles: next.titles.map(t => {
		const chosen = previous.titles.find(p => p.text === t.text && p.language === t.language)?.romanizations?.filter(r => r.aliasLanguage && next.aliases.some(a => a.language === r.aliasLanguage && a.text === r.text)) ?? [];
		return chosen.length ? { ...t, romanizations: [...chosen, ...(t.romanizations ?? [])] } : t;
	}) };
}
const primary = (tag: string) => tag.toLowerCase().split('-')[0];
/** The text in the viewer's language: exactly tagged ('pt'), else a regional form ('pt-br'), else English. */
export function inLanguage<T extends { language: string }>(texts: readonly T[], language = 'en'): T | undefined {
	return texts.find(t => t.language === language) ?? texts.find(t => primary(t.language) === language)
		?? (language === 'en' ? undefined : inLanguage(texts, 'en'));
}
/** Whether a text is in `language` itself, where inLanguage would let English stand in. */
export const hasLanguage = (texts: readonly { language: string }[], language: string) => texts.some(t => t.language === language || primary(t.language) === language);
export const entityLabel = (entity: NamedEntity, language = 'en') => inLanguage(entity.labels, language)?.text ?? entity.labels[0]?.text ?? entity.id;
const SHOWN = new Set(LANGUAGES);
/** Whether a text in `language` can be shown to a viewer: inLanguage picks it for one of LANGUAGES (or English). */
export const isShown = (language: string) => SHOWN.has(primary(language));
/** The texts of a name or description that any viewer can be shown, and the first, which stands in when none is.
 * Wikidata gives names in ~300 languages. */
export const shownTexts = <T extends { language: string }>(texts: readonly T[]) => texts.filter((t, i) => i === 0 || isShown(t.language));
/** Only the texts `pick` picks, and the first, in their order: inLanguage and entityLabel then give the same answer. */
const only = <T>(texts: readonly T[], ...pick: (T | undefined)[]) => texts.filter((t, i) => i === 0 || pick.includes(t));
/** Metadata as a viewer in `language` sees it (displayTitles, entityLabel, inLanguage with that language give what
 * they would with all of it). `whole`: keep every title and alias too, for rankCandidates. */
export const titlesIn = (titles: readonly LocalizedText[], language: string) => only(titles, inLanguage(titles, language), titles.find((t) => t.native));
export function metadataIn(m: WorkMetadata, language: string, whole = false): WorkMetadata {
	const named = (list: NamedEntity[]) => list.map((e) => ({ ...e, labels: only(e.labels, inLanguage(e.labels, language)) }));
	return { ...m, ...(!whole && { titles: titlesIn(m.titles, language), aliases: [] }),
		descriptions: only(m.descriptions, inLanguage(m.descriptions, language)), genres: named(m.genres), countries: named(m.countries), creators: named(m.creators) };
}
/** The title in the language the work was made in (and its romanization), and beside it the one in the viewer's. */
export function displayTitles(metadata: Pick<WorkMetadata, 'titles'>, language = 'en') {
	const local = inLanguage(metadata.titles, language);
	const primary = metadata.titles.find(t => t.native) ?? local ?? metadata.titles[0];
	const title = primary?.text ?? 'Untitled', romanized = primary?.romanizations?.[0]?.text;
	return { title, ...(romanized && romanized !== title ? { romanized } : {}), ...(local && local.text !== title && local.text !== romanized ? { localized: local.text } : {}) };
}
/** Metadata with a native title where the provider marks none: the label in `spoken`, the language of the recording it
 * is attached for. Wikidata items with no title (P1476) and no original language (P364) mark nothing native, and the
 * title would otherwise be the viewer's. A Chinese variety with no label of its own takes `zh`, then a regional `zh-*`.
 * The same object where a title is already native, or none is in `spoken`. */
export function withSpokenOriginal<M extends Pick<WorkMetadata, 'titles'>>(metadata: M, spoken?: string): M {
	if (!spoken || metadata.titles.some(t => t.native)) return metadata;
	const code = normalizeLanguage(spoken), labels = metadata.titles.filter(t => !NO_LANGUAGE_CODES.includes(normalizeLanguage(t.language)));
	const label = labels.find(t => t.language === spoken) ?? labels.find(t => normalizeLanguage(t.language) === code)
		?? (isChinese(code) && code !== 'zh' ? labels.find(t => t.language === 'zh') ?? labels.find(t => primarySubtag(t.language) === 'zh') : undefined);
	return label ? { ...metadata, titles: metadata.titles.map(t => t === label ? { ...t, native: true } : t) } : metadata;
}
/** What goes beside a title already shown as `shown` (which may carry an episode's numbers): its romanization and the viewer's translation. */
export function otherTitles(metadata: Pick<WorkMetadata, 'titles'>, language = 'en', shown?: string) {
	const { romanized, localized } = displayTitles(metadata, language);
	return [romanized, localized].filter((text): text is string => !!text && text !== shown && !shown?.startsWith(`${text} · `));
}
export interface LookupEvidence { title: string; /** Other titles the file gives, e.g. its metadata title tags. */ alternateTitles?: string[]; year?: number; durationSeconds?: number; episodic?: boolean; kind?: 'movie' | 'series' | 'other' }
function isEpisodeRuntime(runtime: RuntimeClaim): boolean {
	// P518: applies to part. An unscoped series duration may be the whole series.
	try {
		const qualifiers = JSON.parse(runtime.qualifiers ?? '{}');
		return Array.isArray(qualifiers?.P518) && qualifiers.P518.some((s: any) => s.snaktype === 'value' && ['Q21191270', 'Q1983062'].includes(s.datavalue?.value?.id));
	} catch { return false; }
}
export function rankCandidates(candidates: WorkMetadata[], evidence: LookupEvidence) {
	const ranked = candidates.map(metadata => {
		// Ids of the catalogue's site.match.* messages (Convex imports this file, so no text here).
		const reasons: string[] = [], warnings: string[] = [];
		const names = [...metadata.titles, ...metadata.aliases].map(t => t.text), queries = [evidence.title, ...evidence.alternateTitles ?? []].filter(q => q.trim());
		const exact = names.some(n => queries.some(q => normalizedTitle(n) === normalizedTitle(q)));
		const close = !exact && names.some(n => queries.some(q => looseTitle(q) && looseTitle(n) === looseTitle(q)));
		let corroboration = false, contradiction = false, score = exact ? 10 : close ? 8 : 0;
		if (exact) reasons.push('titleMatch'); else if (close) reasons.push('titleNear');
		if (evidence.kind && metadata.kind !== 'unknown' && evidence.kind !== metadata.kind || evidence.episodic && metadata.kind === 'movie') { warnings.push('otherType'); contradiction = true; }
		if (evidence.year && metadata.years.length) {
			if (metadata.years.includes(evidence.year)) { reasons.push('yearMatch'); corroboration = true; score += 4; }
			else { warnings.push('otherYear'); contradiction = true; }
		}
		if (evidence.episodic && metadata.kind === 'series') { reasons.push('episodeSeries'); corroboration = true; score += 2; }
		const runtimes = metadata.runtimes.flatMap(r => r.seconds === undefined ? [] : [r.seconds]);
		if (evidence.durationSeconds && runtimes.length) {
			const match = runtimes.some(seconds => Math.abs(seconds - evidence.durationSeconds!) <= Math.max(120, seconds * .05));
			if (metadata.kind === 'movie') {
				if (match) { reasons.push('runtimeClose'); corroboration = true; score += 3; }
				else { warnings.push('runtimeOther'); contradiction = true; }
			} else if (metadata.kind === 'series' && match) {
				const episodeMatch = metadata.runtimes.some(r => r.seconds && isEpisodeRuntime(r) && Math.abs(r.seconds - evidence.durationSeconds!) <= Math.max(120, r.seconds * .05));
				reasons.push(episodeMatch ? 'episodeRuntime' : 'seriesRuntimeClose');
				corroboration ||= episodeMatch; score += 2;
			} else if (metadata.kind === 'series') reasons.push('seriesRuntimeInfo');
		}
		if (metadata.kind === 'unknown') warnings.push('typeUnverified');
		return { metadata, reasons, warnings, exact, close, corroboration, contradiction, score: score - (contradiction ? 20 : 0) };
	}).sort((a, b) => b.score - a.score || (a.metadata.qid ?? '').localeCompare(b.metadata.qid ?? ''));
	// The only uncontradicted title match is taken; near matches count only when nothing matches exactly.
	const usable = ranked.filter(c => !c.contradiction && c.metadata.kind !== 'unknown'), exacts = usable.filter(c => c.exact);
	const plausible = exacts.length ? exacts : usable.filter(c => c.close);
	const best = plausible.length === 1 ? plausible[0] : undefined;
	return { candidates: ranked, ...(best?.metadata.qid ? { suggested: best.metadata.qid } : {}) };
}
export function portableMedia(metadata: WorkMetadata, kind: 'movie' | 'episode' | 'other', episode: { seasonNumber?: number; episodeNumber?: number } = {}): MediaIdentity {
	return { version: 1, kind, verification: metadata.qid ? 'provider-linked' : 'unverified',
		titles: metadata.titles.map(portableTitle),
		...(metadata.qid ? kind === 'episode' ? { seriesQid: metadata.qid } : { qid: metadata.qid } : {}),
		...(kind === 'episode' ? episode : {}) };
}
export function manualMetadata(title: string): WorkMetadata {
	return { kind: 'unknown', titles: [{ language: 'und', text: title }], aliases: [], descriptions: [], years: [], genres: [], countries: [], creators: [], runtimes: [], fetchedAt: Date.now() };
}
/** Invalid/future optional metadata must not prevent playing otherwise valid subtitles. */
export function readMedia(value: unknown): MediaIdentity | undefined {
	if (!value || typeof value !== 'object') return;
	const m = value as MediaIdentity;
	if (m.version !== 1 || !['movie', 'episode', 'other'].includes(m.kind) || !['provider-linked', 'unverified'].includes(m.verification)) return;
	if (!Array.isArray(m.titles) || !m.titles.length || m.titles.length > 200 || m.titles.some(t => !t || typeof t.language !== 'string' || !/^[a-zA-Z0-9-]{1,35}$/.test(t.language) || typeof t.text !== 'string' || !t.text.trim() || t.text.length > 1000 || t.native !== undefined && typeof t.native !== 'boolean')) return;
	if ([m.qid, m.seriesQid].some(id => id !== undefined && (typeof id !== 'string' || !/^Q[1-9]\d*$/.test(id)))) return;
	if (m.kind === 'episode' && (!Number.isSafeInteger(m.seasonNumber) || m.seasonNumber! < 0 || !Number.isSafeInteger(m.episodeNumber) || m.episodeNumber! < 1)) return;
	if (m.kind !== 'episode' && (m.seriesQid || m.seasonNumber !== undefined || m.episodeNumber !== undefined) || m.kind === 'episode' && m.qid) return;
	if (m.verification === 'provider-linked' && !(m.kind === 'episode' ? m.seriesQid : m.qid) || m.verification === 'unverified' && (m.qid || m.seriesQid)) return;
	return { version: 1, kind: m.kind, verification: m.verification, titles: m.titles.map(portableTitle),
		...(m.qid ? { qid: m.qid } : {}), ...(m.seriesQid ? { seriesQid: m.seriesQid } : {}),
		...(m.kind === 'episode' ? { seasonNumber: m.seasonNumber, episodeNumber: m.episodeNumber } : {}) };
}
