import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseLearnsub, type Theme } from './learnsub';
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

describe('ASS export follows the player file sync', () => {
	const theme = { ...DEFAULT_THEME, attack: 0.25, release: 0.25, lead_in: 0, lead_out: 0 };
	const blocks = plan([{
		id: 1, start: 2, end: 5,
		src_words: [{ surface: 'Bonjour', core: 'Bonjour', start: 3, end: 3.5 }],
		tr_words: [{ surface: 'Hello', core: 'Hello' }], influence: [[1]]
	}], theme);

	it.each([[1, '0:00:01.00', '0:00:04.00'], [-1, '0:00:03.00', '0:00:06.00']])(
		'shifts cue times for offset %s without shifting relative word animations', (offset, start, end) => {
			const ass = toAss(blocks, theme, 'fr', offset);
			expect(ass).toContain(`Dialogue: 0,${start},${end},`);
			expect(ass).toContain('\\t(750,1000,');
			expect(blocks[0].t0).toBe(2);
		}
	);

	it('clips cues at video start and rebases their word animations', () => {
		const ass = toAss(blocks, theme, 'fr', 2.9);
		expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:02.10,');
		expect(ass).toContain('\\t(0,100,');
		expect(ass).not.toContain('\\t(-');
	});

	it('omits cues ending before the video starts', () => {
		expect(toAss(blocks, theme, 'fr', 5)).not.toContain('Dialogue:');
	});
});
