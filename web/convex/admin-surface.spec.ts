import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The console's functions are reachable only with the deploy key (internal), never with a shared secret argument.
const ADMIN = {
	console: ['spend', 'films'],
	spend: ['rebuild'],
	debug: ['grant', 'newGrant', 'spend', 'allowed', 'relayUrl'],
	entries: ['remove', 'removeTranslation', 'removeSource'],
	jobs: ['watch'],
	settings: ['get', 'set', 'subscribe', 'unsubscribe', 'test'],
	economy: ['grant', 'refitNow', 'consoleEconomy', 'calibrationRows'],
	library: ['unresolved', 'linkEntry', 'entryIdentity', 'setRomanization', 'applyIdentity', 'rebuild', 'releaseRebuild'],
	reports: ['list', 'get', 'resolve', 'remove']
};
const decl = (module: string, name: string) =>
	readFileSync(new URL(`./${module}.ts`, import.meta.url), 'utf8').match(new RegExp(`export const ${name} = (\\w+)\\(`))?.[1];

describe('admin surface', () => {
	it.each(Object.entries(ADMIN).flatMap(([m, names]) => names.map((n) => [m, n])))('%s.%s is internal', (m, n) => {
		expect(decl(m, n)).toMatch(/^internal(Query|Mutation|Action)$/);
	});

	it("the console's functions take no key argument", () => {
		for (const f of readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))) {
			const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
			expect(src, f).not.toMatch(/isConsoleKey|consoleOnly|CONSOLE_KEY/);
		}
		for (const [m, names] of Object.entries(ADMIN)) {
			const src = readFileSync(new URL(`./${m}.ts`, import.meta.url), 'utf8');
			for (const n of names) {
				const body = src.slice(src.indexOf(`export const ${n} =`)).split(/\nexport /)[0];
				expect(body, `${m}.${n}`).not.toMatch(/\bkey: v\.string\(\)/);
			}
		}
	});
});
