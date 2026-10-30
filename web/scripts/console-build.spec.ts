import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The console runs only under `npm run console` (vite --mode admin): a production build must carry none of it.
const web = join(import.meta.dirname, '..');
const MARKERS = ['__admin', 'Refit now'];
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
	.flatMap((d) => d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]);

describe('production build', () => {
	// As `npm run build` (vitest's NODE_ENV=test would compile Svelte in dev mode), into a temporary folder, not build/.
	let out: string, all: string[];
	beforeAll(() => {
		out = mkdtempSync(join(tmpdir(), 'learnsubs-build-'));
		execFileSync(join(web, 'node_modules/.bin/vite'), ['build', '--logLevel', 'error'], { cwd: web, stdio: 'pipe',
			env: { ...process.env, NODE_ENV: 'production', LEARNSUBS_BUILD_DIR: out } });
		all = files(out);
	}, 120_000);
	afterAll(() => { if (out) rmSync(out, { recursive: true, force: true }); });

	it('the markers are the console’s own text', () => {
		const source = ['src/lib/admin.svelte.ts', 'src/lib/console/Console.svelte'].map((f) => readFileSync(join(web, f), 'utf8')).join('\n');
		for (const m of MARKERS) expect(source).toContain(m);
	});
	it('contains no console code', () => {
		expect(all).toContain(join(out, 'index.html'));
		const hits = all.filter((f) => { const text = readFileSync(f, 'latin1'); return MARKERS.some((m) => text.includes(m)); });
		expect(hits.map((f) => f.slice(out.length + 1))).toEqual([]);
	});
	// Workers are bundled without the Svelte plugin: a rune in a module one imports (i18n/index.svelte.ts) stays
	// uncompiled and the worker dies as it loads, though it runs under `vite dev`.
	it('has workers free of Svelte runes', () => {
		const workers = all.filter((f) => f.includes('/workers/') && f.endsWith('.js'));
		expect(workers.length).toBeGreaterThan(0);
		expect(workers.filter((f) => /\$(state|derived|effect|props)\b/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(out.length + 1))).toEqual([]);
	});
});
