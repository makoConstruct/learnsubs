import { afterEach, describe, it, expect, vi } from 'vitest';
import { seal, unseal } from '../sealed';
import { assembleTimings, type Layers, type SourceLayer, type TranslationLayer } from './layers';
import { findUnopenable, migrateForRelease, retirable, retireArgs, runLibraryUpgrade, type UpgradeBackend, type InventoryEntry, type Unopenable } from './upgrade-library';
import { upgradeTimings, type Timings } from './versions';
import fixtureTimings from '../render/fixtures/B_kaworu.texts.timings.json';

// What the upgrade seals or splits, altered by a test: the real functions otherwise.
const alter = vi.hoisted(() => ({ split: undefined as undefined | ((l: any) => any), seal: undefined as undefined | ((o: any) => any) }));
vi.mock('./layers', async original => {
	const m = await original<typeof import('./layers')>();
	return { ...m, splitTimings: (t: Timings) => alter.split ? alter.split(m.splitTimings(t)) : m.splitTimings(t) };
});
vi.mock('../sealed', async original => {
	const m = await original<typeof import('../sealed')>();
	return { ...m, seal: (o: unknown, k: string) => m.seal(alter.seal ? alter.seal(o) : o, k) };
});
afterEach(() => { alter.split = alter.seal = undefined; });

const key = '12'.repeat(32);
const legacy = { format: 'learnsub-timings', version: 1, lang: 'fr',
	tracks: { src: { cues: [[0, 1000, 's']] }, en: { cues: [[0, 1000, 'e']] } },
	texts: { src: ['Bonjour'], en: ['Hello'] },
	units: [{ start: 0, end: 1, src: [[0, [0, 7], 0, 1]], en: [[0, [0, 5]]], influence: [[1]] }] };
/** A real v3 learnsub, with a gloss added to it: two translations, in an order that isn't alphabetical. */
function current(): Timings {
	const t = structuredClone(fixtureTimings) as unknown as Timings, [first] = t.translations;
	first.kind = 'subtitles'; first.language = 'fr';
	t.translations = [first, { ...structuredClone(first), kind: 'gloss', language: 'de', provenance: 'generated' }];
	return t;
}
async function fixture(raw: unknown = legacy, sourceVersion = 1) {
	const objects = new Map<string, Blob>([['source', raw instanceof Blob ? raw : await seal(raw, key)]]);
	const entry: InventoryEntry = { id: 'one', no: 1, version: sourceVersion, timingsKey: 'source', sealed: true, ready: false };
	const commits: Parameters<UpgradeBackend['commit']>[0][] = [], prepares: Parameters<UpgradeBackend['prepare']>[0][] = [];
	const inspected = { generated: ['en'] as string[], audioTrack: undefined as number | undefined };
	const source = () => ({ sourceKey: entry.timingsKey!, sourceVersion: entry.version, sourceUrl: `https://objects/${entry.timingsKey}`, sealed: entry.sealed, ...(entry.sealed && { key }), ...inspected });
	let failUpload = false, failCommit = false;
	const backend: UpgradeBackend = {
		inventory: async () => ({ entries: [entry], cursor: null }),
		inspect: async () => source(),
		layers: async () => { throw new Error('not used here'); },
		prepare: async args => {
			prepares.push(args);
			const n = prepares.length, roles = ['source', ...Array.from({ length: args.translations }, (_, i) => `translation-${i}`)];
			return { uploads: roles.map(role => ({ role, key: `${n}.${role}`, url: `https://objects/${n}.${role}` })) };
		},
		commit: async args => { if (failCommit) throw new Error('commit failed'); if (args.sourceKey !== entry.timingsKey) throw new Error('stale'); commits.push(args); entry.ready = true; }
	};
	const transport: typeof fetch = async (input, options) => {
		const name = String(input).split('/').at(-1)!;
		if (options?.method === 'PUT') { if (failUpload) return new Response('', { status: 503 }); objects.set(name, options.body as Blob); return new Response(''); }
		return objects.has(name) ? new Response(objects.get(name)) : new Response('', { status: 404 });
	};
	return { backend, entry, objects, commits, prepares, inspected, transport, fail: () => { failUpload = true; }, failCommit: (on = true) => { failCommit = on; }, recover: () => { failUpload = false; } };
}
const uploadedNames = (f: { objects: Map<string, Blob> }) => [...f.objects.keys()].filter(k => k !== 'source');
const open = async (blob: Blob) => await unseal(await blob.arrayBuffer(), key);
/** The file's own JSON, sealed as the pipeline does, keeping what JSON.stringify would normalise (`-0.0`, key order). */
async function sealText(json: string) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const plain = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
	const k = await crypto.subtle.importKey('raw', Uint8Array.from(key.match(/../g)!, b => parseInt(b, 16)), 'AES-GCM', false, ['encrypt']);
	return new Blob(['LSE1', iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, plain)]);
}

describe('free bulk library migration', () => {
	it('previews without writes, then splits with the original key and resumes as a no-op', async () => {
		const f = await fixture();
		expect(await runLibraryUpgrade(f.backend, {}, f.transport)).toMatchObject({ pending: 1, blocked: 0, upgraded: 0 });
		expect([...f.objects.keys()]).toEqual(['source']);
		expect(f.prepares).toEqual([]);
		expect(f.commits).toEqual([]);
		expect(await runLibraryUpgrade(f.backend, { apply: true, requireCurrent: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
		const [c] = f.commits;
		const source = await open(f.objects.get(c.source.object)!) as SourceLayer;
		const translations = await Promise.all(c.translations.map(async t => await open(f.objects.get(t.object)!) as TranslationLayer));
		expect(source).toMatchObject({ format: 'learnsub-source', version: 4, lang: 'fr', texts: ['Bonjour'] });
		expect(translations).toMatchObject([{ format: 'learnsub-translation', kind: 'gloss', language: 'en', texts: ['Hello'] }]);
		expect(assembleTimings({ lang: source.lang, source, translations })).toEqual(upgradeTimings(legacy, { generated: ['en'] }));
		expect(f.objects.has('source')).toBe(true);
		expect(f.entry.timingsKey).toBe('source');
		expect(await runLibraryUpgrade(f.backend, { apply: true, requireCurrent: true }, f.transport)).toMatchObject({ current: 1, upgraded: 0, ok: true });
		expect(f.commits).toHaveLength(1);
	});
	it('splits an entry into layers and checks the result before committing', async () => {
		const f = await fixture(current(), 3), t = current();
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
		expect(f.prepares).toEqual([{ entryId: 'one', version: 4, sourceKey: 'source', translations: 2 }]);
		expect(uploadedNames(f).sort()).toEqual(['1.source', '1.translation-0', '1.translation-1']);
		const [c] = f.commits, source = await open(f.objects.get('1.source')!) as SourceLayer;
		expect(c).toEqual({ entryId: 'one', sourceKey: 'source',
			source: { object: '1.source', cues: t.source.cues.length, words: source.words.length },
			translations: t.translations.map((x, i) => ({ object: `1.translation-${i}`, kind: x.kind, language: x.language, cues: x.cues.length, units: x.units.length })) });
		expect(source.words.length).toBeGreaterThan(0);
		// In file order: subtitles in French, then a gloss in German.
		expect(c.translations.map(x => x.language)).toEqual(['fr', 'de']);

		for (const damage of [
			(l: Layers) => ({ ...l, source: { ...l.source, words: l.source.words.map((w, i) => i ? w : { ...w, start: (w.start ?? 0) + 0.25 }) } }),
			(l: Layers) => ({ ...l, translations: l.translations.slice(0, 1) }),
			(l: Layers) => ({ ...l, translations: [l.translations[1], l.translations[0]] })
		]) {
			const g = await fixture(current(), 3);
			alter.split = damage;
			for (const apply of [false, true]) {
				expect(await runLibraryUpgrade(g.backend, { apply }, g.transport)).toMatchObject({ blocked: 1, upgraded: 0, pending: 0, ok: false });
			}
			expect(g.prepares).toEqual([]); // nothing reserved, nothing uploaded, nothing committed
			expect(g.commits).toEqual([]);
			expect(uploadedNames(g)).toEqual([]);
			alter.split = undefined;
		}
	});
	it('compares the sealed bytes it would upload, not what it meant to seal', async () => {
		const f = await fixture(current(), 3);
		alter.seal = o => o.format === 'learnsub-translation' && o.language === 'de' ? { ...o, texts: o.texts.map(() => 'wrong') } : o;
		const result = await runLibraryUpgrade(f.backend, { apply: true }, f.transport);
		expect(result).toMatchObject({ blocked: 1, ok: false });
		expect(result.entries[0].reason).toMatch(/differ/);
		expect(f.prepares).toEqual([]);
		expect(f.commits).toEqual([]);
	});
	it('takes a -0 or another key order as no difference', async () => {
		const t = upgradeTimings(legacy);
		const reordered = { translations: t.translations.map(({ units, texts, ...rest }) => ({ units, texts, ...rest })), source: t.source, lang: t.lang, version: t.version, format: t.format };
		const json = JSON.stringify(reordered), withMinusZero = json.replace('[0,[0,7],0,1]', '[0,[0,7],-0.0,1]');
		expect(withMinusZero).not.toBe(json);
		const f = await fixture(await sealText(withMinusZero), 3);
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ upgraded: 1, blocked: 0 });
	});
	it('shows an entry that cannot split as blocked in the dry run, writing nothing', async () => {
		const f = await fixture({ ...current(), futureField: 1 }, 3);
		const result = await runLibraryUpgrade(f.backend, {}, f.transport);
		expect(result).toMatchObject({ blocked: 1, pending: 0, ok: false });
		expect(result.entries[0].reason).toMatch(/fit layers/);
		expect(f.prepares).toEqual([]);
		expect([...f.objects.keys()]).toEqual(['source']);
	});
	it('leaves a file whose audio track the entry disagrees with blocked: viewers would read the entry\'s', async () => {
		const f = await fixture({ ...current(), audioTrack: 2 }, 3);
		f.inspected.audioTrack = 1;
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ blocked: 1, ok: false });
		expect(f.prepares).toEqual([]);
		f.inspected.audioTrack = 2;
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
	});
	it('blocks a non-zero subtitle offset, which no layer keeps', async () => {
		for (const [subtitleOffsetSeconds, status] of [[1.5, { blocked: 1 }], [-0.5, { blocked: 1 }], [0, { upgraded: 1 }]] as const) {
			const f = await fixture({ ...current(), subtitleOffsetSeconds }, 3);
			expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject(status);
			expect(f.commits).toHaveLength('upgraded' in status ? 1 : 0);
		}
	});
	it('writes only sealed objects: an entry unsealed or without a key is blocked', async () => {
		const f = await fixture();
		f.entry.sealed = false;
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ blocked: 1, ok: false });
		expect(f.prepares).toEqual([]);
		const g = await fixture();
		g.backend.inspect = async () => ({ sourceKey: 'source', sourceVersion: 1, sourceUrl: 'https://objects/source', sealed: true });
		expect(await runLibraryUpgrade(g.backend, { apply: true }, g.transport)).toMatchObject({ blocked: 1, ok: false });
		expect(g.prepares).toEqual([]);
	});
	it('does not read past the migration limit', async () => {
		const f = await fixture();
		f.objects.set('source', new Blob([new Uint8Array(64 * 1024 * 1024 + 1)]));
		const result = await runLibraryUpgrade(f.backend, { apply: true }, f.transport);
		expect(result).toMatchObject({ blocked: 1 });
		expect(result.entries[0].reason).toMatch(/64 MiB/);
	});
	it('does not publish failed uploads and can retry', async () => {
		const f = await fixture(); f.fail();
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ blocked: 1, ok: false });
		expect(f.entry.timingsKey).toBe('source');
		expect(f.commits).toEqual([]);
		f.recover();
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
		expect(f.prepares).toHaveLength(2);
	});
	it('prepares again after a failed commit, and commits the second attempt\'s objects', async () => {
		const f = await fixture(); f.failCommit();
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ blocked: 1, ok: false });
		f.failCommit(false);
		expect(await runLibraryUpgrade(f.backend, { apply: true }, f.transport)).toMatchObject({ upgraded: 1, ok: true });
		expect(f.commits).toHaveLength(1);
		expect(f.commits[0].source.object).toBe('2.source');
	});
	it.each(['missing key', 'corrupt ciphertext', 'missing texts'])('reports %s without overwriting the archive', async problem => {
		const { texts, ...withoutTexts } = legacy;
		const f = await fixture(problem === 'missing texts' ? withoutTexts : legacy);
		if (problem === 'missing key') f.entry.blocked = 'Missing retained original file key.';
		if (problem === 'corrupt ciphertext') f.objects.set('source', new Blob(['LSE1bad']));
		const result = await runLibraryUpgrade(f.backend, { apply: true, requireCurrent: true }, f.transport);
		expect(result).toMatchObject({ blocked: 1, ok: false });
		expect(f.commits).toEqual([]);
		expect(JSON.stringify(result)).not.toContain(key);
		expect(JSON.stringify(result)).not.toContain('https://objects');
	});
	it('require-current fails a preview with upgradeable entries', async () => {
		const f = await fixture();
		expect(await runLibraryUpgrade(f.backend, { requireCurrent: true }, f.transport)).toMatchObject({ pending: 1, ok: false });
	});
});

describe('the release\'s migration passes', () => {
	/** The fixture, with `layers` serving what commit recorded, and counting how often anything is opened again. */
	async function released(raw: unknown = current(), version = 3) {
		const f = await fixture(raw, version);
		let opened = 0;
		f.backend.layers = async () => {
			opened++;
			const [c] = f.commits;
			return { key, sources: [{ source: `https://objects/${c.source.object}`, translations: c.translations.map(t => `https://objects/${t.object}`) }] };
		};
		return { ...f, opened: () => opened };
	}
	const log = () => {};
	it('opens the uploaded layers after a pass that upgraded something', async () => {
		const f = await released();
		await migrateForRelease(f.backend, true, log, f.transport);
		expect(f.commits).toHaveLength(1);
		expect(f.opened()).toBe(1);
	});
	it('stops the release if an uploaded layer can\'t be opened', async () => {
		const f = await released();
		const put = f.transport;
		// R2 stores something other than what was sent.
		const damaging: typeof fetch = (input, options) => put(input, options?.method === 'PUT' ? { ...options, body: new Blob(['LSE1bad']) } : options);
		await expect(migrateForRelease(f.backend, true, log, damaging)).rejects.toThrow(/can't be opened after upgrading: 1/);
	});
	it('reads nothing again when the pass upgraded nothing', async () => {
		const f = await released();
		await migrateForRelease(f.backend, true, log, f.transport);
		const reads = vi.fn(f.transport);
		await migrateForRelease(f.backend, true, log, reads);
		expect(f.opened()).toBe(1);
		expect(reads).not.toHaveBeenCalled();
	});
	it('blocks on an incomplete pass, before opening anything', async () => {
		const f = await released(); f.fail();
		await expect(migrateForRelease(f.backend, true, log, f.transport)).rejects.toThrow(/incomplete/);
		expect(f.opened()).toBe(0);
	});
	it('reports the pass', async () => {
		const f = await released(), lines: string[] = [];
		await migrateForRelease(f.backend, true, l => lines.push(l), f.transport);
		expect(JSON.parse(lines[0])).toMatchObject({ upgraded: 1, ok: true });
	});
	it('in the preview, refuses unopenable entries first and writes nothing', async () => {
		const f = await released();
		f.objects.set('source', new Blob(['LSE1bad']));
		await expect(migrateForRelease(f.backend, false, log, f.transport)).rejects.toThrow(/can't be opened: 1.*library:retire/);
		expect(f.prepares).toEqual([]);
	});
	it('in the preview, passes pending entries without writing or reopening', async () => {
		const f = await released();
		await migrateForRelease(f.backend, false, log, f.transport);
		expect(f.prepares).toEqual([]);
		expect(f.opened()).toBe(0);
	});
});

describe('finding unopenable entries', () => {
	const entries = (...list: (Partial<InventoryEntry> & { no: number })[]): InventoryEntry[] =>
		list.map(e => ({ id: `e${e.no}`, version: 1, timingsKey: `${e.no}`, sealed: true, ready: false, ...e }));
	/** A backend over sealed payloads by entry number; reads nothing but `inventory`, `inspect` and the objects. */
	function archive(pages: InventoryEntry[][], objects: Record<string, Blob>, wrong: number[] = []) {
		const inspected: string[] = [], write = () => { throw new Error('findUnopenable must not write.'); };
		const all = pages.flat();
		const backend: UpgradeBackend = {
			inventory: async ({ cursor }) => { const i = Number(cursor ?? 0); return { entries: pages[i], cursor: i + 1 < pages.length ? String(i + 1) : null }; },
			inspect: async ({ entryId }) => {
				inspected.push(entryId);
				const e = all.find(e => e.id === entryId)!;
				return { sourceKey: e.timingsKey!, sourceVersion: e.version, sourceUrl: `https://objects/${e.no}`, sealed: true, key: wrong.includes(e.no) ? '34'.repeat(32) : key };
			},
				layers: async ({ entryId }) => {
				const e = all.find(e => e.id === entryId)!;
				// Two sources, when `<no>b` is given.
				return { key: wrong.includes(e.no) ? '34'.repeat(32) : key, sources: [`${e.no}`, ...(objects[`${e.no}b`] ? [`${e.no}b`] : [])].map(s => ({ source: `https://objects/${s}`, translations: [`https://objects/${s}-t`] })) };
			},
			prepare: write, commit: write
		};
		const transport: typeof fetch = async input => {
			const object = objects[String(input).split('/').at(-1)!];
			return object ? new Response(object) : new Response('', { status: 404 });
		};
		return { backend, transport, inspected };
	}
	const sealedV3 = (edit: (t: any) => void = () => {}) => { const t: any = upgradeTimings(legacy); edit(t); return seal(t, key); };
	const sourceLayer = (more: object = {}) => ({ format: 'learnsub-source', version: 4, lang: 'fr', cues: [[0, 1000, 's']], texts: ['Bonjour'], words: [{ cue: 0, runs: [0, 7], start: 0, end: 1 }], ...more });
	const translationLayer = (more: object = {}) => ({ format: 'learnsub-translation', version: 4, kind: 'gloss', language: 'en', provenance: 'generated', cues: [[0, 1000, 'e']], texts: ['Hello'], units: [{ start: 0, end: 1, src: [0], tr: [[0, [0, 5]]], influence: [[1]] }], ...more });
	const layered = async (name: number | string, source: object = sourceLayer(), translation: object = translationLayer()) => ({ [name]: await seal(source, key), [`${name}-t`]: await seal(translation, key) });

	it('names the unsealed, keyless and textless, and passes the good', async () => {
		const a = archive([entries({ no: 1 }, { no: 2, sealed: false }, { no: 3, blocked: 'Missing retained original file key.' }, { no: 4 })],
			{ 1: await seal(legacy, key), 4: await seal({ ...legacy, texts: null }, key) });
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 2, reason: 'unsealed' }, { no: 3, reason: 'noKey' }, { no: 4, reason: 'noText' }]);
		expect(a.inspected).toEqual(['e1', 'e4']);
	});
	it('opens the old file of an entry at the current version with no layers, and finds its texts missing', async () => {
		const a = archive([entries({ no: 1, version: 3 }, { no: 2, version: 3 }, { no: 3, version: 3 }, { no: 4, version: 3 })], {
			1: await sealedV3(),
			2: await sealedV3(t => { t.source.texts = null; }),
			3: await sealedV3(t => { delete t.translations[0].texts; }),
			4: await sealedV3(t => { t.source.texts = [null]; })
		});
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 2, reason: 'noText' }, { no: 3, reason: 'noText' }, { no: 4, reason: 'noText' }]);
		expect(a.inspected).toHaveLength(4);
	});
	it('opens an entry with a source from its layers, with the retained key, not its old file', async () => {
		const ready = { version: 3, ready: true };
		const a = archive([entries({ no: 1, ...ready }, { no: 2, ...ready }, { no: 3, ...ready }, { no: 4, ...ready }, { no: 5, ...ready }, { no: 6, ...ready }, { no: 7, ...ready }, { no: 8, ...ready })], {
			...await layered(1),
			...await layered(2, sourceLayer({ texts: [null] })),
			...await layered(3, sourceLayer(), translationLayer({ texts: undefined })),
			...await layered(4), // the wrong key
			5: await seal(sourceLayer(), key), // its translation can't be read
			...await layered(6, sourceLayer({ format: 'nonsense', texts: [null] })),
			...await layered(7, sourceLayer(), translationLayer({ units: 'nonsense' })),
			...await layered(8), ...await layered('8b', sourceLayer({ texts: [null] }))
		}, [4]);
		expect(await findUnopenable(a.backend, a.transport)).toEqual([
			{ no: 2, reason: 'noText' }, { no: 3, reason: 'noText' }, { no: 4, reason: 'unreadable' }, { no: 5, reason: 'unreadable' },
			{ no: 6, reason: 'unreadable' }, { no: 7, reason: 'unreadable' }, { no: 8, reason: 'noText' }
		]);
		expect(a.inspected).toEqual([]);
	});
	it('says noKey for a layered entry with no retained key, and unreadable for a layer past the limit', async () => {
		const a = archive([entries({ no: 1, ready: true, blocked: 'Missing retained original file key.' }, { no: 2, ready: true })], {
			...await layered(1), 2: new Blob([new Uint8Array(64 * 1024 * 1024 + 1)]), '2-t': await seal(translationLayer(), key)
		});
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'noKey' }, { no: 2, reason: 'unreadable' }]);
	});
	it('calls what it cannot read, decrypt or decode, or the wrong key, unreadable', async () => {
		const a = archive([entries({ no: 1 }, { no: 2 }, { no: 3 }, { no: 4 })],
			{ 2: new Blob(['LSE1bad']), 3: await seal({ format: 'nonsense' }, key), 4: await seal(legacy, key) }, [4]);
		expect(await findUnopenable(a.backend, a.transport)).toEqual([1, 2, 3, 4].map(no => ({ no, reason: 'unreadable' })));
	});
	it('calls another format or a newer version unreadable, even with null texts', async () => {
		const a = archive([entries({ no: 1, version: 3 }, { no: 2, version: 4 })], {
			1: await sealedV3(t => { t.format = 'something-else'; t.source.texts = null; }),
			2: await sealedV3(t => { t.version = 4; t.source.texts = null; })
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
			inspect: async () => ({ sourceKey: 'k', sourceVersion: 1, sourceUrl: 'https://objects/k', sealed: true, key }), layers: write, prepare: write, commit: write };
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
