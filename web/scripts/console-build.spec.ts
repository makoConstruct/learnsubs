import { describe, expect, it } from 'vitest';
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
	it('the markers are the console’s own text', () => {
		const source = ['src/lib/admin.svelte.ts', 'src/lib/console/Console.svelte'].map((f) => readFileSync(join(web, f), 'utf8')).join('\n');
		for (const m of MARKERS) expect(source).toContain(m);
	});
	it('contains no console code', () => {
		// As `npm run build` (vitest's NODE_ENV=test would compile Svelte in dev mode), into a temporary folder, not build/.
		const out = mkdtempSync(join(tmpdir(), 'learnsubs-build-'));
		try {
			execFileSync(join(web, 'node_modules/.bin/vite'), ['build', '--logLevel', 'error'], { cwd: web, stdio: 'pipe',
				env: { ...process.env, NODE_ENV: 'production', LEARNSUBS_BUILD_DIR: out } });
			const all = files(out);
			expect(all).toContain(join(out, 'index.html'));
			const hits = all.filter((f) => { const text = readFileSync(f, 'latin1'); return MARKERS.some((m) => text.includes(m)); });
			expect(hits.map((f) => f.slice(out.length + 1))).toEqual([]);
		} finally { rmSync(out, { recursive: true, force: true }); }
	});
}, 120_000);
