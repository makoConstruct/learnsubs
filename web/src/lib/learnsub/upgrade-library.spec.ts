import { describe, it, expect } from 'vitest';
import { seal, unseal } from '../sealed';
import { runLibraryUpgrade, type UpgradeBackend, type InventoryEntry } from './upgrade-library';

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
