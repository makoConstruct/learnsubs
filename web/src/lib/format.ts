import { displayLocaleNow } from './languages';

/** A count in the site's language's digits and grouping: 1,234 or 1.234. */
export const fmtN = (n: number) => Math.round(n).toLocaleString(displayLocaleNow());
export const entryNo = (no: number) => String(no).padStart(4, '0');
