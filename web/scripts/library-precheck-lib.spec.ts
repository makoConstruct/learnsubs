import { describe, expect, it, vi } from 'vitest';
import { seal } from '../src/lib/sealed';
import type { Timings } from '../src/lib/learnsub/versions';
import fixtureTimings from '../src/lib/render/fixtures/B_kaworu.texts.timings.json';
import { precheck } from './library-precheck-lib';

const key = '12'.repeat(32);
const good = () => structuredClone(fixtureTimings) as unknown as Timings;
type Stored = { body?: Blob; no?: number; sealed?: boolean; audioTrack?: number; blocked?: string; version?: number };

/** The functions live before this release (db56eae's upgrades.ts): only version 3, entries at 3 `ready`, the old `inspect`
 * shape, and every other method throwing, so a call to any of them fails the test. */
function live(pages: Stored[][]) {
	const all = pages.flat(), calls: string[] = [];
	const target = (version: number) => { if (version !== 3) throw new Error('Unsupported target learnsub version.'); };
	const write = (name: string) => vi.fn(async (): Promise<never> => { throw new Error(`The precheck called ${name}.`); });
	const backend = {
		inventory: vi.fn(async ({ version, cursor }: { version: number; cursor?: string }) => {
			target(version); calls.push('inventory');
			const i = Number(cursor ?? 0);
			return { entries: pages[i].map(e => ({ id: `e${e.no}`, no: e.no!, version: e.version ?? 3, timingsKey: `old-${e.no}`, sealed: e.sealed ?? true, ready: (e.version ?? 3) === 3, generated: ['src'], audioTrack: e.audioTrack, blocked: e.blocked })),
				cursor: i + 1 < pages.length ? String(i + 1) : null };
		}),
		inspect: vi.fn(async ({ entryId, version }: { entryId: string; version: number }) => {
			target(version); calls.push('inspect');
			const e = all.find(e => `e${e.no}` === entryId)!, sealed = e.sealed ?? true;
			return { sourceKey: `old-${e.no}`, sourceVersion: e.version ?? 3, sourceUrl: `https://objects/${e.no}`, sealed, key: sealed ? key : undefined, generated: ['src'], audioTrack: e.audioTrack };
		}),
		layers: write('layers'), prepare: write('prepare'), commit: write('commit')
	};
	const transport = vi.fn<typeof fetch>(async (input, options) => {
		if (options?.method && options.method !== 'GET') throw new Error('The precheck wrote an object.');
		const body = all.find(e => String(e.no) === String(input).split('/').at(-1))?.body;
		return body ? new Response(body) : new Response('', { status: 404 });
	});
	return { backend, transport, calls };
}
const expectNoWrites = ({ backend, transport }: ReturnType<typeof live>) => {
	for (const m of [backend.layers, backend.prepare, backend.commit]) expect(m).not.toHaveBeenCalled();
	for (const [, options] of transport.mock.calls) expect(options?.method).toBeUndefined();
};

describe('checking the archive against the functions live today', () => {
	it('splits entries the live inventory calls ready, reading and writing nothing else', async () => {
		const a = live([[{ no: 1, body: await seal(good(), key) }, { no: 2, body: await seal(good(), key) }]]);
		expect(await precheck(a.backend, a.transport)).toEqual({ ok: true, lines: ['2 entries: 2 can migrate, 0 blocked.'] });
		expect(new Set(a.calls)).toEqual(new Set(['inventory', 'inspect']));
		expect(a.transport).toHaveBeenCalledTimes(2);
		expectNoWrites(a);
	});
	it('reports each blocked entry by number and reason, and is not ok', async () => {
		const a = live([[
			{ no: 1, body: await seal(good(), key) },
			{ no: 2, body: await seal({ ...good(), audioTrack: 2 }, key), audioTrack: 1 },
			{ no: 3, body: await seal({ ...good(), subtitleOffsetSeconds: 1.5 }, key) },
			{ no: 4, body: await seal({ ...good(), futureField: 1 }, key) },
			{ no: 5 }, // gone from R2
			{ no: 6, body: await seal(good(), key), sealed: false },
			{ no: 7, blocked: 'Missing retained original file key.' },
			{ no: 8, body: new Blob(['LSE1bad']) }
		]]);
		const { ok, lines } = await precheck(a.backend, a.transport);
		expect(ok).toBe(false);
		expect(lines[0]).toBe('8 entries: 1 can migrate, 7 blocked.');
		expect(lines.slice(1)).toEqual([
			expect.stringMatching(/^2 .*audio track.*file 2.*entry 1/),
			expect.stringMatching(/^3 .*subtitle offset/),
			expect.stringMatching(/^4 .*fit layers/),
			expect.stringMatching(/^5 .*read.*404/),
			expect.stringMatching(/^6 .*sealed/),
			expect.stringMatching(/^7 .*key/),
			expect.stringMatching(/^8 .*retained key/)
		]);
		expect(lines.join('\n')).not.toMatch(/https?:|old-|12121212/);
		expectNoWrites(a);
	});
	it('upgrades an older file in memory as a release would, and pages through the archive', async () => {
		const legacy = { format: 'learnsub-timings', version: 1, lang: 'fr', tracks: { src: { cues: [[0, 1000, 's']] }, en: { cues: [[0, 1000, 'e']] } },
			texts: { src: ['Bonjour'], en: ['Hello'] }, units: [{ start: 0, end: 1, src: [[0, [0, 7], 0, 1]], en: [[0, [0, 5]]], influence: [[1]] }] };
		const a = live([[{ no: 1, version: 1, body: await seal(legacy, key) }], [{ no: 2, body: await seal(good(), key) }]]);
		expect(await precheck(a.backend, a.transport)).toEqual({ ok: true, lines: ['2 entries: 2 can migrate, 0 blocked.'] });
		expectNoWrites(a);
	});
	it('throws when the live functions refuse, so nothing reads as clean', async () => {
		const a = live([[]]);
		a.backend.inventory.mockRejectedValueOnce(new Error('Unsupported target learnsub version.'));
		await expect(precheck(a.backend, a.transport)).rejects.toThrow(/Unsupported/);
	});
});
