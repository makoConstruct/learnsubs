import { LANGUAGES, languageName } from '../languages';

/** The languages a source can have a gloss added in: any a gloss can be made in that it has no current translation in,
 * by name in the site's language. The spoken language stays, for SameLanguage to ask about. */
export function glossLanguages(present: readonly string[]): string[] {
	return LANGUAGES.filter((code) => !present.includes(code)).sort((a, b) => languageName(a).localeCompare(languageName(b)));
}
