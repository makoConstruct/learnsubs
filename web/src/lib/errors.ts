import { ENGLISH, t } from './i18n/index.svelte';
import { languageName } from './languages';

/** What to tell the viewer about an error: a server error's code (convex/errors.ts userError) as the catalogue's
 * message in their language (a `language` parameter is a code, named in it too), else the error's own text. */
export function errorText(e: unknown): string {
	const data = (e as { data?: unknown } | null)?.data;
	if (data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string') {
		const { code, params } = data as { code: string; params?: Record<string, string | number> };
		return t(`error.${code}`, typeof params?.language === 'string' ? { ...params, language: languageName(params.language) } : params);
	}
	if (typeof data === 'string') return data;
	return e instanceof Error && e.message ? e.message : t('error.common.retry');
}

/** A stored error (a metadata lookup's): a code (`metadata.timeout`) as the catalogue's `error.<code>`, else the text as stored. */
export const storedErrorText = (stored: string): string => `error.${stored}` in ENGLISH ? t(`error.${stored}`) : stored;
