import { describe, it, expect } from 'vitest';
import { seal, unseal } from '../sealed';
import { findUnopenable, retirable, retireArgs, runLibraryUpgrade, type UpgradeBackend, type InventoryEntry, type Unopenable } from './upgrade-library';
import { upgradeTimings } from './versions';

const key = '12'.repeat(32);
const legacy = { format: 'learnsub-timings', version: 1, lang: 'fr',
	tracks: { src: { cues: [[0, 1000, 's']] }, en: { cues: [[0, 1000, 'e']] } },
	texts: { src: ['Bonjour'], en: ['Hello'] },
	units: [{ start: 0, end: 1, src: [[0, [0, 7], 0, 1]], en: [[0, [0, 5]]], influence: [[1]] }] };
async function fixture(raw: unknown = legacy) {
	const objects = new Map<string, Blob>([['source', await seal(raw, key)]]);
	const entry: InventoryEntry = { id: 'one', no: 1, version: 1, timingsKey: 'source', sealed: true, ready: false };
	const revisions: { outputKey: string; sha256: string }[] = [];
	const source = () => ({ sourceKey: entry.timingsKey, sourceVersion: entry.version, sourceUrl: `https://objects/${entry.timingsKey}`, sealed: true, key, generated: ['en'] });
	let prepared = 0, failUpload = false;
	const backend: UpgradeBackend = {
		inventory: async () => ({ entries: [entry], cursor: null }),
		inspect: async () => source(),
		prepare: async () => ({ ...source(), uploadUrl: `https://objects/result-${++prepared}`, outputKey: `result-${prepared}` }),
		commit: async args => { if (args.sourceKey !== entry.timingsKey) throw new Error('stale'); revisions.push(args); entry.ready = true; entry.version = 2; entry.timingsKey = args.outputKey; }
	};
	const transport: typeof fetch = async (input, options) => {
		const name = String(input).split('/').at(-1)!;
		if (options?.method === 'PUT') { if (failUpload) return new Response('', { status: 503 }); objects.set(name, options.body as Blob); return new Response(''); }
		return objects.has(name) ? new Response(objects.get(name)) : new Response('', { status: 404 });
	};
	return { backend, entry, objects, revisions, transport, fail: () => { failUpload = true; }, recover: () => { failUpload = false; } };
}

describe('free bulk library migration', () => {
	it('previews without writes, then upgrades encrypted data with the original key and resumes as a no-op', async () => {
		const f = await fixture();
		expect(await runLibraryUpgrade(f.backend, {}, f.transport)).toMatchObject({ pending: 1, blocked: 0, upgraded: 0 });
		expect([...f.objects.keys()]).toEqual(['source']);
		expect(f.revisions).toEqual([]);
		expect(await runLibraryUpgrade(f.backend, { apply: true, requireCurrent: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
		const migrated = await unseal(await f.objects.get(f.entry.timingsKey)!.arrayBuffer(), key);
		expect(migrated).toMatchObject({ version: 3, translations: [{ kind: 'gloss', language: 'en', texts: ['Hello'], units: legacy.units.map(({ en, ...u }: any) => ({ ...u, tr: en })) }] });
		expect(f.objects.has('source')).toBe(true);
		expect(await runLibraryUpgrade(f.backend, { apply: true, requireCurrent: true }, f.transport)).toMatchObject({ current: 1, upgraded: 0, ok: true });
		expect(f.revisions).toHaveLength(1);
	});
	it('does not publish failed uploads and can retry', async () => {
		const f = await fixture(); f.fail();
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ blocked: 1, ok: false });
		expect(f.entry.timingsKey).toBe('source');
		expect(f.revisions).toEqual([]);
		f.recover();
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
	});
	it.each(['missing key', 'corrupt ciphertext', 'missing texts'])('reports %s without overwriting the archive', async problem => {
		const { texts, ...withoutTexts } = legacy;
		const f = await fixture(problem === 'missing texts' ? withoutTexts : legacy);
		if (problem === 'missing key') f.entry.blocked = 'Missing retained original file key.';
		if (problem === 'corrupt ciphertext') f.objects.set('source', new Blob(['LSE1bad']));
		const result = await runLibraryUpgrade(f.backend, { apply: true, requireCurrent: true }, f.transport);
		expect(result).toMatchObject({ blocked: 1, ok: false });
		expect(f.revisions).toEqual([]);
		expect(JSON.stringify(result)).not.toContain(key);
		expect(JSON.stringify(result)).not.toContain('https://objects');
	});
	it('require-current fails a preview with upgradeable entries', async () => {
		const f = await fixture();
		expect(await runLibraryUpgrade(f.backend, { requireCurrent: true }, f.transport)).toMatchObject({ pending: 1, ok: false });
	});
});

describe('finding unopenable entries', () => {
	const entries = (...list: (Partial<InventoryEntry> & { no: number })[]): InventoryEntry[] =>
		list.map(e => ({ id: `e${e.no}`, version: 1, timingsKey: `${e.no}`, sealed: true, ready: false, ...e }));
	/** A backend over sealed payloads by entry number; reads nothing but `inventory`, `inspect` and the objects. */
	function archive(pages: InventoryEntry[][], objects: Record<number, Blob>, wrong: number[] = []) {
		const inspected: string[] = [], write = () => { throw new Error('findUnopenable must not write.'); };
		const all = pages.flat();
		const backend: UpgradeBackend = {
			inventory: async ({ cursor }) => { const i = Number(cursor ?? 0); return { entries: pages[i], cursor: i + 1 < pages.length ? String(i + 1) : null }; },
			inspect: async ({ entryId }) => {
				inspected.push(entryId);
				const e = all.find(e => e.id === entryId)!;
				return { sourceKey: e.timingsKey, sourceVersion: e.version, sourceUrl: `https://objects/${e.no}`, sealed: true, key: wrong.includes(e.no) ? '34'.repeat(32) : key };
			},
			prepare: write, commit: write
		};
		const transport: typeof fetch = async input => {
			const object = objects[Number(String(input).split('/').at(-1))];
			return object ? new Response(object) : new Response('', { status: 404 });
		};
		return { backend, transport, inspected };
	}
	const current = (edit: (t: any) => void = () => {}) => { const t: any = upgradeTimings(legacy); edit(t); return seal(t, key); };

	it('names the unsealed, keyless and textless, and passes the good', async () => {
		const a = archive([entries({ no: 1 }, { no: 2, sealed: false }, { no: 3, blocked: 'Missing retained original file key.' }, { no: 4 })],
			{ 1: await seal(legacy, key), 4: await seal({ ...legacy, texts: null }, key) });
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 2, reason: 'unsealed' }, { no: 3, reason: 'noKey' }, { no: 4, reason: 'noText' }]);
		expect(a.inspected).toEqual(['e1', 'e4']);
	});
	it('opens entries that are ready at the current version too', async () => {
		const ready = { version: 3, ready: true };
		const a = archive([entries({ no: 1, ...ready }, { no: 2, ...ready }, { no: 3, ...ready }, { no: 4, ...ready })], {
			1: await current(),
			2: await current(t => { t.source.texts = null; }),
			3: await current(t => { delete t.translations[0].texts; }),
			4: await current(t => { t.source.texts = [null]; })
		});
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 2, reason: 'noText' }, { no: 3, reason: 'noText' }, { no: 4, reason: 'noText' }]);
	});
	it('calls what it cannot read, decrypt or decode, or the wrong key, unreadable', async () => {
		const a = archive([entries({ no: 1 }, { no: 2 }, { no: 3 }, { no: 4 })],
			{ 2: new Blob(['LSE1bad']), 3: await seal({ format: 'nonsense' }, key), 4: await seal(legacy, key) }, [4]);
		expect(await findUnopenable(a.backend, a.transport)).toEqual([1, 2, 3, 4].map(no => ({ no, reason: 'unreadable' })));
	});
	it('calls another format or a newer version unreadable, even with null texts', async () => {
		const a = archive([entries({ no: 1, version: 3 }, { no: 2, version: 4 })], {
			1: await current(t => { t.format = 'something-else'; t.source.texts = null; }),
			2: await current(t => { t.version = 4; t.source.texts = null; })
		});
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'unreadable' }, { no: 2, reason: 'unreadable' }]);
	});
	it('calls an inspect failure unreadable', async () => {
		const a = archive([entries({ no: 1 })], { 1: await seal(legacy, key) });
		a.backend.inspect = async () => { throw new Error('Library key secret is not configured.'); };
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'unreadable' }]);
	});
	it('pages through the whole inventory, in number order', async () => {
		const a = archive([entries({ no: 2, sealed: false }), entries({ no: 1, sealed: false }), entries({ no: 3 })], { 3: await seal(legacy, key) });
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'unsealed' }, { no: 2, reason: 'unsealed' }]);
	});
	it('opens only two at a time', async () => {
		const list = entries(...[1, 2, 3, 4, 5, 6].map(no => ({ no })));
		const blob = await seal(legacy, key), a = archive([list], Object.fromEntries(list.map(e => [e.no, blob])));
		let open = 0, most = 0;
		const transport: typeof fetch = async (...args) => { most = Math.max(most, ++open); await new Promise(r => setTimeout(r, 1)); open--; return a.transport(...args); };
		expect(await findUnopenable(a.backend, transport)).toEqual([]);
		expect(most).toBe(2);
	});
});

describe('choosing what to retire', () => {
	const list: Unopenable[] = [{ no: 12, reason: 'unsealed' }, { no: 13, reason: 'noKey' }, { no: 26, reason: 'noText' }, { no: 30, reason: 'unreadable' }];
	it('retires exactly the named numbers, and leaves the rest', () => {
		expect(retirable(list, [12, 26])).toEqual({ numbers: [12, 26] });
		expect(retirable(list, [13])).toEqual({ numbers: [13] });
	});
	it('refuses an unreadable entry, naming it and its state, and retires nothing', () => {
		const decision = retirable(list, [12, 30]);
		expect(decision).toEqual({ refused: expect.stringMatching(/\b30\b.*unreadable/) });
		expect(decision).not.toHaveProperty('numbers');
	});
	it('refuses a number not on the list, naming it, and retires nothing', () => {
		const decision = retirable(list, [12, 99]);
		expect(decision).toEqual({ refused: expect.stringMatching(/\b99\b.*not on the list/) });
		expect(decision).not.toHaveProperty('numbers');
	});
	it('refuses an entry unreadable from a read failure in the freshly computed list', async () => {
		const entry: InventoryEntry = { id: 'e', no: 30, version: 1, timingsKey: 'k', sealed: true, ready: false };
		const write = () => { throw new Error('no writes'); };
		const backend: UpgradeBackend = { inventory: async () => ({ entries: [entry], cursor: null }),
			inspect: async () => ({ sourceKey: 'k', sourceVersion: 1, sourceUrl: 'https://objects/k', sealed: true, key }), prepare: write, commit: write };
		const found = await findUnopenable(backend, async () => new Response('', { status: 503 }));
		expect(retirable(found, [30])).toEqual({ refused: expect.stringMatching(/\b30\b.*unreadable/) });
	});
});
describe('library:retire options', () => {
	it('lists by default', () => { expect(retireArgs([])).toBeUndefined(); });
	it('takes the numbers the operator read', () => {
		expect(retireArgs(['--apply', '--entries', '12,26'])).toEqual([12, 26]);
		expect(retireArgs(['--entries', '26,26', '--apply'])).toEqual([26]);
	});
	it('errors on --apply with no --entries', () => { expect(() => retireArgs(['--apply'])).toThrow('--apply needs --entries'); });
	it('errors on --entries with no --apply', () => { expect(() => retireArgs(['--entries', '12'])).toThrow('--entries needs --apply'); });
	it.each([['--apply', '--entries'], ['--apply', '--entries', '--apply'], ['--apply', '--entries', '12,x'], ['--apply', '--entries', '0'], ['--apply', '--entries', '12,'], ['--apply', '--apply', '--entries', '1'], ['--nope']])('errors on %j', (...args) => {
		expect(() => retireArgs(args)).toThrow();
	});
});
