import { describe, expect, it } from 'vitest';
import cases from '../../../tests/scripts.json' with { type: 'json' };
import { convert, secondScript } from './scripts';

type Case = { from: string; to: string; at: number[] };

describe('a language\'s second script', () => {
	const converters = Object.entries(cases).filter(([by]) => !by.startsWith('_')) as unknown as [string, Case[]][];
	it('has the cases the pipeline\'s converter is held to', () => {
		expect(converters.map(([by]) => by)).toEqual(['sr-Cyrl-Latn']);
		expect(converters[0][1].length).toBeGreaterThan(10);
	});
	for (const [by, list] of converters) {
		it.each(list)(`${by} converts $from, with the place of every code point`, ({ from, to, at }) => {
			expect(convert(by, from)).toEqual({ text: to, at });
		});
	}
	it('counts code points, not UTF-16 units', () => {
		// 😀 is one code point and two units: what follows it is one place on, as in Python.
		expect(convert('sr-Cyrl-Latn', '😀Љ')).toEqual({ text: '😀Lj', at: [0, 1, 3] });
	});
	it('throws for a converter the registry does not have', () => {
		expect(() => convert('xx-Cyrl-Latn', 'а')).toThrow();
	});
	it('says which languages have one', () => {
		expect(secondScript('sr')).toEqual({ script: 'Latn', by: 'sr-Cyrl-Latn' });
		for (const code of ['en', 'ru', 'zh', 'und', 'xx', '']) expect(secondScript(code)).toBeUndefined();
	});
});
