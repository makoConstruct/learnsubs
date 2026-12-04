/** The little Markdown the site's legal texts are written in (terms.md), as blocks to draw: `#` and `##` headings,
 * paragraphs, `-` lists whose items go on over indented lines, `**bold**` and `[text](url)`. Blocks are parted by a
 * blank line; anything else is text. */
export type Inline = { text: string; bold?: true; href?: string };
export type Block = { kind: 'h1' | 'h2' | 'p'; text: Inline[] } | { kind: 'ul'; items: Inline[][] };

export function inlines(s: string): Inline[] {
	const out: Inline[] = [];
	let at = 0;
	for (const m of s.matchAll(/\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
		if (m.index > at) out.push({ text: s.slice(at, m.index) });
		out.push(m[1] !== undefined ? { text: m[1], bold: true } : { text: m[2], href: m[3] });
		at = m.index + m[0].length;
	}
	if (at < s.length) out.push({ text: s.slice(at) });
	return out;
}

export function blocks(source: string): Block[] {
	const out: Block[] = [];
	for (const chunk of source.trim().split(/\n{2,}/)) {
		const lines = chunk.split('\n'), head = lines.length === 1 ? /^(##?) (.+)$/.exec(lines[0]) : null;
		if (head) out.push({ kind: head[1] === '#' ? 'h1' : 'h2', text: inlines(head[2]) });
		else if (lines[0].startsWith('- ')) {
			const items: string[] = [];
			for (const line of lines) if (line.startsWith('- ')) items.push(line.slice(2)); else items[items.length - 1] += ` ${line.trim()}`;
			out.push({ kind: 'ul', items: items.map(inlines) });
		} else out.push({ kind: 'p', text: inlines(lines.map((line) => line.trim()).join(' ')) });
	}
	return out;
}
