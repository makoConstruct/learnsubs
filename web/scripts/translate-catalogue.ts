/** Writes the site's catalogues for every language (src/lib/i18n/messages/<code>.json) from the English ones
 * (messages/en/*.json), by a chat LLM on OpenRouter. Only what a language lacks, or whose English changed since it was
 * translated (messages/sources/<code>.json keeps the English each message was made from), is asked for. A translation
 * that doesn't parse, doesn't take the same arguments as its English or has letters from another script (catalogue.ts)
 * is asked again once, then left
 * out: the site shows the English for it.
 *
 *   node --env-file=../.env --import tsx scripts/translate-catalogue.ts [code ...]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import registry from '../../learnsubs/langs/languages.json' with { type: 'json' };
import { checkTranslation, stale, wrongScript } from './catalogue';

type Catalogue = Record<string, string>;
const URL = 'https://openrouter.ai/api/v1/chat/completions', MODEL = 'deepseek/deepseek-v4-flash';
const BATCH = 60, PARALLEL = 16;
const dir = new globalThis.URL('../src/lib/i18n/messages/', import.meta.url).pathname;
const read = (path: string): Catalogue => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
const english: Catalogue = Object.assign({}, ...readdirSync(join(dir, 'en')).sort().map((name) => read(join(dir, 'en', name))));
const names: Record<string, { name: string }> = registry.languages;
let spent = 0;

const prompt = (language: string, messages: Catalogue) => `You translate the interface of The Learnsubs Archive, a website for learning languages by watching films with animated bilingual subtitles, into ${language}. Translate each message for a ${language}-speaking visitor, naturally and concisely, as on a well-made website, keeping its meaning and tone.

Messages are in ICU MessageFormat:
- Keep every {argument} exactly as written; never translate argument names.
- In {x, plural, ...} give the plural categories ${language} uses (zero, one, two, few, many, other as it needs; always other), keep any =N options, and keep # where the number goes.
- In {x, select, ...} keep the option keys and translate only the texts in braces.
- Don't add braces or # anywhere else.
Keep "Learnsubs" as a name. A "learnsub" is one film's bilingual subtitles and a "gloss" is a very literal AI translation of each spoken line: translate these words or keep them, whichever reads naturally in ${language}. Keep symbols such as → and ·, and keyboard key names.

Reply with JSON only, an object with exactly these keys and their ${language} messages:
${JSON.stringify(messages, null, 1)}`;

async function ask(language: string, messages: Catalogue): Promise<Record<string, unknown>> {
	for (let attempt = 0; attempt < 4; attempt++) {
		if (attempt) await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
		const res = await fetch(URL, {
			method: 'POST', headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
			body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: prompt(language, messages) }], temperature: 0,
				response_format: { type: 'json_object' }, max_tokens: 16000, reasoning: { enabled: false }, ...(attempt > 1 && { seed: attempt }) })
		}).catch(() => null);
		if (!res || res.status === 429 || res.status >= 500) continue;
		if (!res.ok) throw new Error(`${language}: ${res.status} ${(await res.text()).slice(0, 300)}`);
		const body = await res.json();
		spent += body.usage?.cost ?? 0;
		try { return JSON.parse(/\{[\s\S]*\}/.exec(body.choices[0].message.content)![0]); } catch { continue; }
	}
	throw new Error(`${language}: no usable answer`);
}

async function translate(code: string) {
	const language = names[code].name, path = join(dir, `${code}.json`), sourcesPath = join(dir, 'sources', `${code}.json`);
	const translated = read(path), sources = read(sourcesPath);
	for (const key of Object.keys(translated)) if (!(key in english)) { delete translated[key]; delete sources[key]; }
	let todo = stale(english, translated, sources), failed: string[] = [];
	for (const retry of [false, true]) {
		for (let k = 0; k < todo.length; k += retry ? 10 : BATCH) {
			const keys = todo.slice(k, k + (retry ? 10 : BATCH));
			// A batch with no usable answer counts as failed messages: asked again in small batches, then left in English.
			const answer = await ask(language, Object.fromEntries(keys.map((key) => [key, english[key]]))).catch(() => ({} as Record<string, unknown>));
			for (const key of keys) {
				if (checkTranslation(english[key], answer[key]) === null && !wrongScript(code, answer[key] as string)) { translated[key] = answer[key] as string; sources[key] = english[key]; }
				else { failed.push(key); delete translated[key]; delete sources[key]; }
			}
		}
		[todo, failed] = [failed, []];
	}
	const order = (c: Catalogue) => Object.fromEntries(Object.keys(english).filter((key) => key in c).map((key) => [key, c[key]]));
	writeFileSync(path, JSON.stringify(order(translated), null, '\t') + '\n');
	writeFileSync(sourcesPath, JSON.stringify(order(sources), null, '\t') + '\n');
	console.log(`${code}: ${Object.keys(translated).length}/${Object.keys(english).length}${todo.length ? `, left in English: ${todo.join(', ')}` : ''}`);
}

if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is not set (node --env-file=../.env …)');
mkdirSync(join(dir, 'sources'), { recursive: true });
const codes = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(names).filter((code) => code !== 'en');
const queue = [...codes];
await Promise.all(Array.from({ length: PARALLEL }, async () => {
	for (let code; (code = queue.shift());) await translate(code).catch((e) => console.error(`${code}: ${(e as Error).message}`));
}));
console.log(`spent $${spent.toFixed(4)}`);
