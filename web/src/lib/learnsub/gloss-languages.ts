import { LANGUAGES, displayLocales, info, languageName, parseTranslationTag, translationTag } from '../languages';

/** What a source can have a gloss added in, as translationTags: any language a gloss can be made in, and any region of
 * one ('zh-TW'), that none of its current translations, of either kind, is in (the same language in the same region's
 * words, or both in none's), by name in the site's language. The spoken language stays, for SameLanguage to ask about. */
export function glossLanguages(present: readonly { language: string; region?: string | null }[]): string[] {
	const has = new Set(present.map((x) => translationTag(x.language, x.region)));
	const name = (tag: string) => { const { language, region } = parseTranslationTag(tag)!; return languageName(language, region); };
	return LANGUAGES.flatMap((code) => [code, ...Object.keys(info(code)?.regions ?? {}).map((region) => translationTag(code, region))])
		.filter((tag) => !has.has(tag)).sort((a, b) => name(a).localeCompare(name(b), displayLocales()));
}
/** Whether a source is offered a gloss in the viewer's `language` unasked, without a region: when a gloss can be made in
 * it and none of the source's translations, of either kind or any region, is in it. A Taiwan gloss is one in Chinese, so
 * a Chinese reader is offered a mainland one only from the list (glossLanguages), as any other. */
export const offeredUnasked = (present: readonly { language: string; region?: string | null }[], language: string) =>
	LANGUAGES.includes(language) && !present.some((x) => x.language === language);
