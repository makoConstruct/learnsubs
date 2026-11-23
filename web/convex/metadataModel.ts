import { v } from 'convex/values';
const romanization = v.object({ text: v.string(), language: v.string(), source: v.literal('wikidata'), property: v.optional(v.string()), aliasLanguage: v.optional(v.string()), scheme: v.optional(v.string()) });
const text = v.object({ language: v.string(), text: v.string(), native: v.optional(v.boolean()), romanizations: v.optional(v.array(romanization)) });
export const named = v.object({ id: v.string(), labels: v.array(text) });
export const metadataValue = v.object({
	qid: v.optional(v.string()), kind: v.union(v.literal('movie'), v.literal('other'), v.literal('series'), v.literal('unknown')),
	titles: v.array(text), aliases: v.array(text), descriptions: v.array(text), years: v.array(v.number()),
	genres: v.array(named), countries: v.array(named), creators: v.array(named),
	runtimes: v.array(v.object({ amount: v.number(), unit: v.string(), seconds: v.optional(v.number()), qualifiers: v.optional(v.string()) })),
	animated: v.optional(v.boolean()), revision: v.optional(v.number()), fetchedAt: v.number(),
	originalLanguages: v.optional(v.array(v.string()))
});
export const mediaValue = v.object({ version: v.literal(1), kind: v.union(v.literal('movie'), v.literal('other'), v.literal('episode')),
	verification: v.union(v.literal('provider-linked'), v.literal('unverified')), titles: v.array(text),
	qid: v.optional(v.string()), seriesQid: v.optional(v.string()), seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()) });
export const draftValue = v.object({ title: v.string(), kind: v.union(v.literal('movie'), v.literal('other'), v.literal('series')),
	existingId: v.optional(v.id('works')), qid: v.optional(v.string()), unverified: v.optional(v.boolean()),
	seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()) });
