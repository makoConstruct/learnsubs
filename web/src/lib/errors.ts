import { t } from './i18n/index.svelte';

/** What to tell the viewer about an error: a server error's code (convex/errors.ts userError) as the catalogue's
 * message in their language, else the error's own text. */
export function errorText(e: unknown): string {
	const data = (e as { data?: unknown } | null)?.data;
	if (data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string') {
		const { code, params } = data as { code: string; params?: Record<string, string | number> };
		return t(`error.${code}`, params);
	}
	if (typeof data === 'string') return data;
	return e instanceof Error && e.message ? e.message : t('error.common.retry');
}
