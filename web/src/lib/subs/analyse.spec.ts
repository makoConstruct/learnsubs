import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyseSubtitles, type SubAnalysis } from './analyse';

const CASES: { name: string; subs: string; other?: string; summary: string }[] = JSON.parse(readFileSync('../tests/subtitle_cases.json', 'utf8'));

/** An analysis in the words of ingest.as_srt's summary line. */
function summary(a: SubAnalysis): string {
	const named = (role: string) => a.styles.filter((s) => s.role === role).map((s) => s.name).sort();
	const sum = (role: string, f: 'lines' | 'joined') => a.styles.filter((s) => s.role === role).reduce((n, s) => n + (s[f] ?? 0), 0);
	let out = `${a.lines} lines in, ${a.dialogue} dialogue lines out`;
	if (named('furigana').length) out += `; ${sum('furigana', 'lines')} furigana (${named('furigana').join(', ')})`;
	if (named('sign').length) out += `; ${sum('sign', 'lines')} signs or karaoke (${named('sign').join(', ')})`;
	if (named('typeset').length)
		out += `; ${sum('typeset', 'lines')} typeset pieces joined into ${sum('typeset', 'joined')} lines (${named('typeset').join(', ')})`;
	return out;
}

describe('analyseSubtitles', () => {
	for (const c of CASES)
		it(`summarises as the pipeline does: ${c.name}`, () => {
			const a = analyseSubtitles(c.subs, c.other);
			expect(summary(a)).toBe(c.summary);
		});

	it('spans the dialogue left, not the signs', () => {
		const furigana = CASES.find((c) => c.name.startsWith('furigana track'))!;
		const a = analyseSubtitles(furigana.subs);
		expect([a.start, a.end]).toEqual([1900, 52000]);
		expect(a.styles.map((s) => [s.name, s.role])).toEqual([
			['mainja', 'typeset'], ['mainja-furigana', 'furigana'], ['credits', 'sign'], ['credits-furigana', 'furigana']
		]);
	});

	it('reads karaoke tracks of hundreds of thousands of pieces', () => {
		const head = '[Script Info]\nPlayResY: 360\n\n[V4+ Styles]\nStyle: fx\n\n[Events]\n';
		const fx = Array.from({ length: 200_000 }, (_, i) => `Dialogue: 0,0:00:01.00,0:00:02.00,fx,,0,0,0,fx,{\\pos(${i % 640},30)\\k1}a`).join('\n');
		expect(analyseSubtitles(head + fx).styles).toEqual([{ name: 'fx', role: 'sign', lines: 200_000 }]);
	});

	it('tells SRT from ASS by the text, as pysubs2 does: a script without styles is no ASS', () => {
		const a = analyseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nhi\n');
		expect([a.lines, a.dialogue, a.styles]).toEqual([1, 1, [{ name: 'Default', role: 'dialogue', lines: 1 }]]);
		expect(analyseSubtitles('[Script Info]\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,hi\n').lines).toBe(0);
	});
});
