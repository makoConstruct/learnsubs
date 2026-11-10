/** The English catalogue against the code: every message used exists and parses, none is unused, none is defined
 * twice across messages/en/*.json. A dynamic key (t(`stage.${id}`)) counts every key it could be. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { format } from './format';

const web = new URL('../../../', import.meta.url).pathname;
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
	const path = join(dir, name);
	return statSync(path).isDirectory() ? (name === '_generated' ? [] : files(path)) : /\.(svelte|ts)$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
});
const sources = [...files(join(web, 'src')), ...files(join(web, 'convex'))].map((path) => readFileSync(path, 'utf8'));
const used = new Set<string>(), prefixes = new Set<string>(), faults = new Set<string>();
for (const text of sources) {
	for (const m of text.matchAll(/\bt(?:Around)?\(\s*(['"`])([\w.-]+)\1/g)) used.add(m[2]);
	for (const m of text.matchAll(/\bt\(\s*`([\w.-]*)\$\{/g)) prefixes.add(m[1]);
	for (const m of text.matchAll(/\buserError\(\s*(['"])([\w.-]+)\1/g)) used.add(`error.${m[2]}`);
	for (const m of text.matchAll(/\bfault\(\s*(['"])([\w.-]+)\1/g)) faults.add(`error.${m[2]}`);
}
const dir = join(web, 'src/lib/i18n/messages/en');
const catalogues = readdirSync(dir).map((name) => [name, JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, string>] as const);
const english: Record<string, string> = Object.assign({}, ...catalogues.map(([, c]) => c));

describe('the English catalogue', () => {
	it('has every message the code uses', () => {
		expect([...used].filter((key) => !(key in english))).toEqual([]);
	});
	it('has no message for a fault: what the viewer can\'t act on is a code, and nobody translates it', () => {
		expect(faults.size).toBeGreaterThan(0);
		expect([...faults].filter((key) => key in english)).toEqual([]);
		expect(Object.keys(english).filter((key) => key.startsWith('cowatch.failure.'))).toEqual([]);
	});
	it('has no message the code doesn\'t use', () => {
		// A key passed on to something that calls t() (a snippet, messagesIn) counts where it is written as a string.
		const quoted = (key: string) => sources.some((text) => text.includes(`'${key}'`) || text.includes(`"${key}"`));
		expect(Object.keys(english).filter((key) => !used.has(key) && !quoted(key) && ![...prefixes].some((p) => key.startsWith(p)))).toEqual([]);
	});
	it('defines each message once', () => {
		const seen = new Map<string, string>();
		const twice = catalogues.flatMap(([name, c]) => Object.keys(c).flatMap((key) => {
			const other = seen.get(key);
			seen.set(key, name);
			return other ? [`${key} in ${other} and ${name}`] : [];
		}));
		expect(twice).toEqual([]);
	});
	it('writes every message in the format t() reads', () => {
		for (const [key, message] of Object.entries(english)) expect(() => format(message, {}, 'en'), key).not.toThrow();
	});
});
