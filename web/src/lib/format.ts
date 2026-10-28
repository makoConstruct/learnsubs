import { displayLocaleNow } from './languages';

/** A count in the site's language's digits and grouping: 1,234 or 1.234. */
export const fmtN = (n: number) => Math.round(n).toLocaleString(displayLocaleNow());
export const entryNo = (no: number) => String(no).padStart(4, '0');

/** Seconds as m:ss, or h:mm:ss. */
export function clock(s: number): string {
	const n = Math.max(0, Math.ceil(s)), h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, ss = String(n % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
