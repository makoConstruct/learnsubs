/** How wide text is drawn, in columns: line wrapping counts these (learnsubs/width.py does the same). A character is
 * one column, two in the registry's `wide` ranges (CJK, Hangul, fullwidth forms: learnsubs/langs/languages.json), and
 * none if it is a combining mark (vowel signs, accents written as marks). */
import registry from '../../../../learnsubs/langs/languages.json' with { type: 'json' };

const WIDE = registry.wide as [number, number][];
const MARK = /\p{M}/u;

export function cols(text: string) {
	let n = 0;
	for (const ch of text) {
		if (MARK.test(ch)) continue;
		const c = ch.codePointAt(0)!;
		n += WIDE.some(([a, b]) => a <= c && c <= b) ? 2 : 1;
	}
	return n;
}
