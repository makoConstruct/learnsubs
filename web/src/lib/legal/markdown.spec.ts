import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blocks, inlines, type Inline } from './markdown';

const plain = (parts: Inline[]) => parts.map((p) => p.text).join('');

describe('the legal texts’ Markdown', () => {
	it('reads headings, paragraphs and lists whose items go on over indented lines', () => {
		expect(blocks('# Title\n\nOne line\nand its next.\n\n## 1. Part\n\n- first\n  goes on\n- second\n')).toEqual([
			{ kind: 'h1', text: [{ text: 'Title' }] },
			{ kind: 'p', text: [{ text: 'One line and its next.' }] },
			{ kind: 'h2', text: [{ text: '1. Part' }] },
			{ kind: 'ul', items: [[{ text: 'first goes on' }], [{ text: 'second' }]] }
		]);
	});
	it('reads bold and links, and leaves the rest as text', () => {
		expect(inlines('**We don’t.** Tell us at [a@b.c](mailto:a@b.c) (really) * [not a link]')).toEqual([
			{ text: 'We don’t.', bold: true }, { text: ' Tell us at ' }, { text: 'a@b.c', href: 'mailto:a@b.c' }, { text: ' (really) * [not a link]' }
		]);
	});
});

describe('the terms of use', () => {
	const doc = blocks(readFileSync(new URL('./terms.md', import.meta.url), 'utf8'));
	const texts = doc.flatMap((b) => b.kind === 'ul' ? b.items : [b.text]);
	it('are a title and ten numbered sections', () => {
		expect(doc[0]).toEqual({ kind: 'h1', text: [{ text: 'Terms of Use' }] });
		expect(doc.flatMap((b) => b.kind === 'h2' ? [plain(b.text).split('.')[0]] : [])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
	});
	it('leave no Markdown, placeholder or unwritten document on the page', () => {
		for (const text of texts) expect(plain(text)).not.toMatch(/\*\*|\]\(|\[[A-Z ]+\]|^#|^- |privacy/i);
	});
	it('link nowhere but the contact address', () => {
		const links = texts.flat().filter((p) => p.href);
		expect(links.length).toBeGreaterThan(0);
		for (const link of links) expect(link.href).toBe(`mailto:${link.text}`);
	});
});
