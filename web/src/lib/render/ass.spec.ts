import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLearnsub, type Theme } from './learnsub';
import { plan } from './plan';
import { toAss } from './ass';
import learnsub from './fixtures/B_kaworu.learnsub.json';
import ref from './fixtures/B_kaworu.ref.json';

// B_kaworu.ref.ass was written by learnsubs/render.py (block_events) for the same units and theme.
describe('toAss matches render.py', () => {
	it('writes the same file', () => {
		const th = ref.theme as Theme;
		const want = readFileSync(new URL('./fixtures/B_kaworu.ref.ass', import.meta.url), 'utf8');
		const got = toAss(plan(parseLearnsub(learnsub).units, th), th, 'ja');
		const [g, w] = [got.split('\n'), want.split('\n')];
		g.forEach((line, k) => expect(line, `line ${k + 1}`).toBe(w[k]));
		expect(g.length).toBe(w.length);
	});
});
