import { ENGLISH, t } from './i18n/index.svelte';
import { Fault } from './fault';
import { languageName } from './languages';

/** The general sentence with a fault's code after it: the code is for whoever the viewer reports it to. */
const general = (code: string) => `${t('error.common.retry')} (${code})`;

/** What to tell the viewer about an error: a server error's code (convex/errors.ts userError) as the catalogue's
 * message in their language (a `language` parameter is a code, named in it too); a fault (convex/errors.ts fault,
 * fault.ts), or a code this build has no message for, as the general sentence and its code; else the error's own text. */
export function errorText(e: unknown): string {
	const data = (e as { data?: unknown } | null)?.data;
	if (data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string') {
		const { code, params } = data as { code: string; params?: Record<string, string | number> };
		if (!(`error.${code}` in ENGLISH)) return general(code);
		// A declined card's sentence points to the account page; as text, the link is its words (TopUp.svelte links them).
		if (code === 'make.cardDeclined') return t('error.make.cardDeclined', { link: t('site.you.addCreditToAccount') });
		return t(`error.${code}`, typeof params?.language === 'string' ? { ...params, language: languageName(params.language) } : params);
	}
	if (typeof data === 'string') return data;
	if (e instanceof Fault) return general(e.code);
	return e instanceof Error && e.message ? e.message : t('error.common.retry');
}

/** A stored error (a metadata lookup's): a code (`metadata.timeout`) as the catalogue's `error.<code>`, else the text as stored. */
export const storedErrorText = (stored: string): string => `error.${stored}` in ENGLISH ? t(`error.${stored}`) : stored;
