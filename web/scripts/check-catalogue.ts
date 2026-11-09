/** Checks the translated catalogues against English (catalogue.ts `review`): every message present, parsing, taking the
 * same arguments, written in its language's script and from the English as it is now. Languages outside EVERY_CHANGE may
 * be behind: their missing and older messages are counted, not problems. Lists messages left identical to English, which
 * may be untranslated.
 *
 *   node --import tsx scripts/check-catalogue.ts [--behind] [code ...]     --behind: name the messages that are behind
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { review } from './catalogue';

const dir = new URL('../src/lib/i18n/messages/', import.meta.url).pathname;
const read = (path: string): Record<string, string> => JSON.parse(readFileSync(path, 'utf8'));
const english: Record<string, string> = Object.assign({}, ...readdirSync(join(dir, 'en')).sort().map((name) => read(join(dir, 'en', name))));
const args = process.argv.slice(2), named = args.filter((a) => !a.startsWith('--')), listBehind = args.includes('--behind');
const codes = named.length ? named : readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
let failed = false;
for (const code of codes) {
	const path = join(dir, `${code}.json`), sources = join(dir, 'sources', `${code}.json`);
	const { problems, behind, same } = review(code, english, existsSync(path) ? read(path) : {}, existsSync(sources) ? read(sources) : {});
	console.log(`${code}: ${problems.length} problems${behind.length ? `; ${behind.length} behind${listBehind ? `: ${behind.join(', ')}` : ''}` : ''}`
		+ `${same.length ? `; same as English: ${same.join(', ')}` : ''}`);
	for (const p of problems) console.log(`  ${p}`);
	failed ||= problems.length > 0;
}
process.exitCode = failed ? 1 : 0;
