/** Checks generated catalogues against English: every message present, parsing, taking the same arguments and written
 * in its language's script (catalogue.ts). Lists messages left identical to English, which may be untranslated.
 *
 *   node --import tsx scripts/check-catalogue.ts [code ...]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkTranslation, wrongScript } from './catalogue';

const dir = new URL('../src/lib/i18n/messages/', import.meta.url).pathname;
const read = (path: string): Record<string, string> => JSON.parse(readFileSync(path, 'utf8'));
const english: Record<string, string> = Object.assign({}, ...readdirSync(join(dir, 'en')).sort().map((name) => read(join(dir, 'en', name))));
const codes = process.argv.slice(2).length ? process.argv.slice(2)
	: readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
let failed = false;
for (const code of codes) {
	const path = join(dir, `${code}.json`), sources = join(dir, 'sources', `${code}.json`);
	const messages = existsSync(path) ? read(path) : {}, from = existsSync(sources) ? read(sources) : {};
	const problems = Object.keys(english).flatMap((key) => {
		if (!(key in messages)) return [`${key}: missing`];
		const why = checkTranslation(english[key], messages[key]) ?? (wrongScript(code, messages[key]) && `letters from another script: ${wrongScript(code, messages[key])}`)
			?? (from[key] !== english[key] ? 'translated from older English' : null);
		return why ? [`${key}: ${why}`] : [];
	});
	const same = Object.keys(english).filter((key) => messages[key] === english[key]);
	console.log(`${code}: ${problems.length} problems${same.length ? `; same as English: ${same.join(', ')}` : ''}`);
	for (const p of problems) console.log(`  ${p}`);
	failed ||= problems.length > 0;
}
process.exitCode = failed ? 1 : 0;
