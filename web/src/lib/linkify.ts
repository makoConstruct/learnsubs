// Someone's own text with its web addresses as links: only http(s) URLs, so nothing in it can run as a page
// (javascript:, data:), and everything else stays text.

export type Part = { text: string; href?: string };

const URL_LIKE = /\bhttps?:\/\/[^\s<>"]+/gi;

/** `text` cut into plain runs and links. A link stops before punctuation that ends a sentence around it, and before a
 * closing bracket it didn't open. */
export function linkify(text: string): Part[] {
	const parts: Part[] = [];
	let from = 0;
	for (const m of text.matchAll(URL_LIKE)) {
		let url = m[0];
		for (;;) {
			const last = url.at(-1)!;
			if (/[.,;:!?'*]/.test(last)) url = url.slice(0, -1);
			else if (last === ')' && count(url, '(') < count(url, ')')) url = url.slice(0, -1);
			else break;
		}
		const href = web(url);
		if (!href) continue;
		if (m.index > from) parts.push({ text: text.slice(from, m.index) });
		parts.push({ text: url, href });
		from = m.index + url.length;
	}
	if (from < text.length) parts.push({ text: text.slice(from) });
	return parts;
}

const count = (s: string, c: string) => s.split(c).length - 1;
function web(url: string) {
	try {
		const u = new URL(url);
		return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.href : undefined;
	} catch { return undefined; }
}
