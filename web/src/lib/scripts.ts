/** A language's second script (languages.json: a language's `second`, and `conversions`): text in its stored script
 * written in the other, letter for letter. Serbian Cyrillic to Latin is the one there is. The pipeline has the same
 * rule (learnsubs/langs/scripts.py), and tests/scripts.json holds both to the same cases. */
import registry from '../../../learnsubs/langs/languages.json' with { type: 'json' };

const TABLES: Record<string, Record<string, string>> = registry.conversions;
const LANGUAGES = registry.languages as Record<string, { second?: { script: string; by: string } }>;

/** The second script `code` is written in, and the converter that makes it from its stored script. */
export const secondScript = (code: string): { script: string; by: string } | undefined =>
	(Object.hasOwn(LANGUAGES, code) ? LANGUAGES[code].second : undefined);

const letter = (c: string) => /^\p{L}$/u.test(c);
const capital = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();

/** `text` converted by the table `by`, and where each of its code points is in the result, with one more for the end:
 * a span [a, b) of `text` is [at[a], at[b]) of the result. Positions count code points, as layers do.
 *
 * A lower-case letter in the table becomes its entry; a letter not in it, and anything that isn't a letter, stays. A
 * capital becomes its entry's capital form: where that is two letters (Љ), both are capitals (LJ) when the letter
 * beside it is a capital, and otherwise the first only (Lj). The letter beside it is the character right after it if
 * that is a letter, and if not, the one right before. */
export function convert(by: string, text: string): { text: string; at: number[] } {
	if (!Object.hasOwn(TABLES, by)) throw new Error(`No conversion ${by}.`);
	const table = TABLES[by], characters = [...text], at: number[] = [];
	let out = '', n = 0;
	characters.forEach((c, i) => {
		at.push(n);
		const becomes = Object.hasOwn(table, c.toLowerCase()) ? table[c.toLowerCase()] : undefined;
		let piece = c;
		if (becomes !== undefined && Object.hasOwn(table, c)) piece = becomes;
		else if (becomes !== undefined) {
			const after = characters[i + 1] ?? '', beside = letter(after) ? after : characters[i - 1] ?? '';
			piece = becomes.length === 1 || capital(beside) ? becomes.toUpperCase() : becomes[0].toUpperCase() + becomes.slice(1);
		}
		out += piece;
		n += [...piece].length;
	});
	return { text: out, at: [...at, n] };
}
