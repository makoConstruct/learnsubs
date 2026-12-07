/** The little Markdown the site's legal texts are written in (terms.md, and the credits in ATTRIBUTIONS.md), as blocks
 * to draw: `#` to `###` headings, paragraphs, `-` lists whose items go on over indented lines, `**bold**`,
 * `` `code` ``, `[text](url)` and `<https://…>`. Blocks are parted by a blank line; anything else is text. */
export type Inline = { text: string; bold?: true; code?: true; href?: string };
export type Block = { kind: 'h1' | 'h2' | 'h3' | 'p'; text: Inline[] } | { kind: 'ul'; items: Inline[][] };

export function inlines(s: string): Inline[] {
	const out: Inline[] = [];
	let at = 0;
	for (const m of s.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|<(https?:\/\/[^>\s]+)>/g)) {
		if (m.index > at) out.push({ text: s.slice(at, m.index) });
		out.push(m[1] !== undefined ? { text: m[1], bold: true }
			: m[2] !== undefined ? { text: m[2], code: true }
			: m[3] !== undefined ? { text: m[3], href: m[4] }
			: { text: m[5], href: m[5] });
		at = m.index + m[0].length;
	}
	if (at < s.length) out.push({ text: s.slice(at) });
	return out;
}

export function blocks(source: string): Block[] {
	const out: Block[] = [];
	for (const chunk of source.trim().split(/\n{2,}/)) {
		const lines = chunk.split('\n'), head = lines.length === 1 ? /^(#{1,3}) (.+)$/.exec(lines[0]) : null;
		if (head) out.push({ kind: (['h1', 'h2', 'h3'] as const)[head[1].length - 1], text: inlines(head[2]) });
		else if (lines[0].startsWith('- ')) {
			const items: string[] = [];
			for (const line of lines) if (line.startsWith('- ')) items.push(line.slice(2)); else items[items.length - 1] += ` ${line.trim()}`;
			out.push({ kind: 'ul', items: items.map(inlines) });
		} else out.push({ kind: 'p', text: inlines(lines.map((line) => line.trim()).join(' ')) });
	}
	return out;
}
