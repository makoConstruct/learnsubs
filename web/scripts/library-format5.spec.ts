import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from '../convex/schema';
import { internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { wrapKey } from '../src/lib/media/key-envelope';
import { seal, unseal } from '../src/lib/sealed';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
import { requireOpenable, type ArchiveBackend } from '../src/lib/learnsub/unopenable';
import type { AdminClient } from './admin';
import { deleteFormat4, format5Backend, migrateToFormat5, type Format5Backend } from './library-format5';

// The Convex functions are the real ones (convex-test); only R2 is replaced, by a map of objects that the signed URLs
// read and write. So these tests run the release's steps as a release does, on an archive stored as format 4.
const store = vi.hoisted(() => ({ objects: new Map<string, Uint8Array>(), puts: [] as string[], deleted: [] as string[] }));
vi.mock('../convex/r2', () => ({ r2: {
	getUrl: async (key: string) => `https://objects.test/get/${key}?signature=signed`,
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects.test/put/${key}?signature=signed` }),
	deleteObject: async (_: unknown, key: string) => { store.deleted.push(key); store.objects.delete(key); }
} }));
const modules = { '../convex/_generated/server.js': () => import('../convex/_generated/server'), '../convex/upgrades.ts': () => import('../convex/upgrades') };
type T = TestConvex<typeof schema>;

const secret = 'c'.repeat(64);
const SPOKEN = '猫です。犬', GLOSSED = 'Oiseau, chat';
beforeEach(() => { store.objects.clear(); store.puts.length = 0; store.deleted.length = 0; vi.stubEnv('LIBRARY_KEY_SECRET', secret); });
afterEach(() => { vi.unstubAllEnvs(); });

/** The object store behind the signed URLs. A URL signed for reading doesn't write, and the other way round. */
const transport: typeof fetch = async (input, init) => {
	const [, verb, key] = /^https:\/\/objects\.test\/(get|put)\/(.*)\?signature=signed$/.exec(String(input))!;
	if ((init?.method ?? 'GET') !== (verb === 'put' ? 'PUT' : 'GET')) return new Response('', { status: 403 });
	if (verb === 'put') {
		store.objects.set(key, new Uint8Array(await new Response(init!.body).arrayBuffer()));
		store.puts.push(key);
		return new Response('', { status: 200 });
	}
	const object = store.objects.get(key);
	return object ? new Response(object.slice()) : new Response('', { status: 404 });
};

// The shared fixture's layers as format 4 stored them: no shifts, and each translation's provenance.
const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-mixed.json', import.meta.url), 'utf8')).layers;
const { shifts: _, ...sourceFields } = fixture.source;
const source4 = { ...sourceFields, version: 4 };
const [subtitles4, gloss4] = (fixture.translations as Record<string, unknown>[]).map((t) => ({ ...t, version: 4, provenance: t.kind === 'gloss' ? 'generated' : 'provided' }));
const replaced4 = { ...gloss4, texts: ['Oiseau; chat'] };

type Entry = { entryId: Id<'entries'>; no: number; key: string; rows: Record<'subtitled' | 'transcript' | 'replaced' | 'gloss' | 'subtitles' | 'onTranscript', { table: 'sources' | 'translations'; id: string; object: string }> };
/** An entry as the archive holds one before the cutover: a source of supplied subtitles with its subtitles, its gloss and
 * the gloss that one replaced, and a transcript source with a gloss, each layer sealed with the entry's key under the
 * names the layers migration and jobs gave them; and the key, kept under the library secret. */
async function entry4(t: T, no: number, change: { key?: 'none' | 'other'; layers?: Record<string, unknown> } = {}): Promise<Entry> {
	const key = String(no).repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, 'a');
	const entryId = await t.run((ctx) => ctx.db.insert('entries', { no, title: `Film ${no}`, lang: 'ja', minutes: 1 }));
	const context = `entry:${entryId}`;
	if (change.key !== 'none') {
		const wrappedKey = await wrapKey(change.key === 'other' ? 'f'.repeat(64) : key, secret, context);
		await t.run((ctx) => ctx.db.insert('entryKeys', { entryId, wrappedKey, context }));
	}
	const at = { subtitled: `learnsubs/layers/${entryId}/u/source.lse`, replaced: `learnsubs/jobs/old${no}/gloss.lse`, gloss: `learnsubs/jobs/new${no}/gloss.lse`,
		subtitles: `learnsubs/layers/${entryId}/u/translation-0.lse`, transcript: `learnsubs/jobs/family${no}/source.lse`, onTranscript: `learnsubs/jobs/family${no}/gloss.lse` };
	const layers: Record<keyof typeof at, unknown> = { subtitled: source4, transcript: source4, replaced: replaced4, gloss: gloss4, subtitles: subtitles4, onTranscript: gloss4, ...change.layers };
	for (const [name, object] of Object.entries(at)) {
		const layer = layers[name as keyof typeof at];
		if (layer !== undefined) store.objects.set(object, new Uint8Array(await (await seal(layer, key)).arrayBuffer()));
	}
	const ids = await t.run(async (ctx) => {
		const source = (kind: 'subtitles' | 'transcript', object: string) => ctx.db.insert('sources', { entryId, kind, object, engine: {}, anchorOffsetSeconds: 0, cues: 2, words: 8 });
		const translation = (sourceId: Id<'sources'>, kind: 'gloss' | 'subtitles', language: string, object: string, current = true) =>
			ctx.db.insert('translations', { sourceId, entryId, kind, language, object, engine: {}, cues: 1, units: 1, current });
		const subtitled = await source('subtitles', at.subtitled), transcript = await source('transcript', at.transcript);
		return { subtitled, transcript, replaced: await translation(subtitled, 'gloss', 'fr', at.replaced, false), gloss: await translation(subtitled, 'gloss', 'fr', at.gloss),
			subtitles: await translation(subtitled, 'subtitles', 'en', at.subtitles), onTranscript: await translation(transcript, 'gloss', 'fr', at.onTranscript) };
	});
	const rows = Object.fromEntries(Object.entries(at).map(([name, object]) => [name, { table: name === 'subtitled' || name === 'transcript' ? 'sources' : 'translations', id: ids[name as keyof typeof at], object }]));
	return { entryId, no, key, rows: rows as unknown as Entry['rows'] };
}
const pause = (t: T) => t.mutation(internal.upgrades.beginRelease, { version: LAYERS_VERSION, owner: 'me' });
const backendOf = (t: T) => format5Backend(t as unknown as AdminClient);
/** What the release's check reads, as scripts/admin.ts gives it. */
const archiveOf = (t: T): ArchiveBackend => ({
	inventory: (args) => t.query(internal.upgrades.inventory, args),
	layers: (args) => t.action(internal.upgrades.layers, { entryId: args.entryId as Id<'entries'> })
});
const quiet = { transport, log: () => {} };
/** Every layer row's object, by row id. */
const named = (t: T) => t.run(async (ctx) => Object.fromEntries([...await ctx.db.query('sources').collect(), ...await ctx.db.query('translations').collect()].map((r) => [r._id as string, r.object])));
const opened = async (object: string, key: string) => unseal(store.objects.get(object)!.slice().buffer, key) as Promise<Record<string, unknown>>;
const successor = (object: string) => object.replace(/\.lse$/, '.5.lse');
const stored = () => [...store.objects.keys()].sort();

/** Every row names an object that is stored and that the entry's key opens, and an entry's rows are all at format 4
 * names or all at format 5 ones, each layer being the format its name says. */
async function sound(t: T, entries: Entry[]) {
	const now = await named(t);
	for (const entry of entries) {
		const objects = Object.values(entry.rows).map((row) => now[row.id]);
		expect(new Set(objects.map((o) => o.endsWith('.5.lse'))).size).toBe(1);
		for (const object of objects) {
			expect(store.objects.has(object)).toBe(true);
			expect((await opened(object, entry.key)).version).toBe(object.endsWith('.5.lse') ? 5 : 4);
		}
	}
}
/** The archive after the cutover: every row at its format 5 layer, which is the format 4 one but for its version, a
 * source's shifts and a translation's provenance. */
async function rewritten(t: T, entries: Entry[]) {
	const now = await named(t);
	for (const entry of entries) {
		for (const [name, row] of Object.entries(entry.rows)) {
			expect(now[row.id]).toBe(successor(row.object));
			const layer = await opened(now[row.id], entry.key);
			if (row.table === 'sources') {
				// The words of the fixture's first line end half a second before it does: a quarter of a second early at the
				// middle, and the second line's are on it. The median over both lines is between the two.
				expect(layer).toEqual({ ...source4, version: 5, shifts: name === 'subtitled' ? [-0.125, -0.125] : [0, 0] });
				expect(Object.keys(layer)).toEqual(['format', 'version', 'lang', 'cues', 'shifts', 'texts', 'words']);
			} else {
				const { provenance, ...rest } = (name === 'subtitles' ? subtitles4 : name === 'replaced' ? replaced4 : gloss4) as Record<string, unknown>;
				expect(layer).toEqual({ ...rest, version: 5 });
				expect(layer).not.toHaveProperty('provenance');
			}
		}
	}
}

describe('the release\'s rewrite of the archive to format 5', () => {
	it('rewrites every layer, current or not, sealed with its entry\'s key under a new name; the check then opens every entry, and only then do the format 4 objects go', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1), await entry4(t, 2)], before = stored();
		const bytes = new Map([...store.objects].map(([k, v]) => [k, v.slice()]));
		await pause(t);
		const lines: string[] = [];
		expect(await migrateToFormat5(backendOf(t), { transport, log: (line) => lines.push(line) })).toEqual({ labelled: 0, entries: 2, layers: 12 });
		await rewritten(t, entries);
		// Nothing is deleted or changed by the rewrite: each format 4 object is still there, byte for byte.
		expect(store.deleted).toEqual([]);
		for (const object of before) expect(store.objects.get(object)).toEqual(bytes.get(object));
		expect(stored()).toEqual([...before, ...before.map(successor)].sort());
		expect([...store.puts].sort()).toEqual(before.map(successor).sort());
		// Nothing it says gives away a key, a signed URL or a line of the film.
		for (const line of lines) expect(line).not.toMatch(new RegExp(`${entries[0].key}|${entries[1].key}|${secret}|https?:|signature|${SPOKEN}|${GLOSSED}`));
		expect(lines.join('\n')).toMatch(/12 layers of 2 entries/);

		await requireOpenable(archiveOf(t), transport);
		expect(await deleteFormat4(backendOf(t), () => {})).toBe(12);
		expect([...store.deleted].sort()).toEqual(before);
		expect(stored()).toEqual(before.map(successor).sort());
		await rewritten(t, entries);
		await requireOpenable(archiveOf(t), transport);
	});
	it('does nothing the second time, and needs no pause for that', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)];
		await pause(t);
		await migrateToFormat5(backendOf(t), quiet);
		await t.mutation(internal.upgrades.endRelease, { owner: 'me' });
		const puts = store.puts.length, objects = stored(), rows = await named(t);
		const repoint = vi.fn();
		expect(await migrateToFormat5({ ...backendOf(t), repoint }, quiet)).toEqual({ labelled: 0, entries: 0, layers: 0 });
		expect(store.puts.length).toBe(puts);
		expect(repoint).not.toHaveBeenCalled();
		expect(stored()).toEqual(objects);
		expect(await named(t)).toEqual(rows);
		// Nor after the format 4 objects have gone.
		await deleteFormat4(backendOf(t), () => {});
		expect(await migrateToFormat5(backendOf(t), quiet)).toEqual({ labelled: 0, entries: 0, layers: 0 });
		expect(await deleteFormat4(backendOf(t), () => {})).toBe(6); // asked for again, and already gone
		await rewritten(t, entries);
	});
	it('leaves a layer a job made at format 5 where it is, with no pause, and labels the old jobs all the same', async () => {
		const t = convexTest(schema, modules), entry = await entry4(t, 1, { layers: {
			subtitled: fixture.source, transcript: fixture.source, replaced: fixture.translations[1], gloss: fixture.translations[1], subtitles: fixture.translations[0], onTranscript: fixture.translations[1] } });
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { fp: 'f', size: 1, lang: 'ja', title: 'F', minutes: 1, stages: [], inputs: [], status: 'done', generateGloss: true }));
		const rows = await named(t);
		expect(await migrateToFormat5(backendOf(t), quiet)).toEqual({ labelled: 1, entries: 0, layers: 0 });
		expect(store.puts).toEqual([]);
		expect(await named(t)).toEqual(rows);
		expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ kind: 'entry' });
		expect(await deleteFormat4(backendOf(t), () => {})).toBe(0);
		expect(Object.keys(entry.rows).length).toBe(stored().length);
	});
});

describe('a rewrite that was interrupted', () => {
	const interruptions: [string, (backend: Format5Backend, stop: AbortController) => { backend: Format5Backend; transport: typeof fetch }][] = [
		['after one upload of the first entry', (backend) => ({ backend, transport: async (input, init) => {
			if (init?.method === 'PUT' && store.puts.length === 1) throw new TypeError('socket hang up');
			return transport(input, init);
		} })],
		['after the last upload of the first entry, before its rows were repointed', (backend) => ({ transport, backend: { ...backend, repoint: async () => { throw new Error('the release was killed'); } } })],
		['when the first entry was repointed and the answer never came', (backend) => ({ transport, backend: { ...backend, repoint: async (args) => { await backend.repoint(args); throw new Error('timed out'); } } })],
		['between the first entry and the second', (backend, stop) => ({ transport, backend: { ...backend, repoint: async (args) => { await backend.repoint(args); stop.abort(new Error('Release interrupted by SIGTERM.')); } } })],
		['after an upload of the second entry', (backend) => ({ backend, transport: async (input, init) => {
			if (init?.method === 'PUT' && store.puts.length === 8) throw new TypeError('socket hang up');
			return transport(input, init);
		} })]
	];
	it.each(interruptions)('a second run after an interruption finishes the rest and rewrites nothing twice: %s', async (_, interrupt) => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1), await entry4(t, 2)], before = stored();
		await pause(t);
		const stop = new AbortController(), broken = interrupt(backendOf(t), stop);
		await expect(migrateToFormat5(broken.backend, { transport: broken.transport, log: () => {}, signal: stop.signal })).rejects.toThrow();
		// As it was left: no row names anything missing or unread, no entry is half rewritten, and nothing is gone.
		await sound(t, entries);
		expect(store.deleted).toEqual([]);
		for (const object of before) expect(store.objects.has(object)).toBe(true);
		const firstRun = [...store.puts];

		await migrateToFormat5(backendOf(t), quiet);
		await rewritten(t, entries);
		// Each format 5 object was uploaded once, over both runs.
		expect([...store.puts].sort()).toEqual(before.map(successor).sort());
		expect(store.puts.slice(0, firstRun.length)).toEqual(firstRun);
		await requireOpenable(archiveOf(t), transport);
		expect(await deleteFormat4(backendOf(t), () => {})).toBe(12);
		expect(stored()).toEqual(before.map(successor).sort());
	});
	it('uploads again over a leftover that is not the layer it means to write', async () => {
		const t = convexTest(schema, modules), entry = await entry4(t, 1);
		await pause(t);
		// Left under two of the new names by something else: half an object, and another entry's layer.
		store.objects.set(successor(entry.rows.subtitled.object), store.objects.get(entry.rows.subtitled.object)!.slice(0, 40));
		store.objects.set(successor(entry.rows.gloss.object), new Uint8Array(await (await seal({ ...gloss4, version: 5 }, 'e'.repeat(64))).arrayBuffer()));
		// And a format 5 gloss with another text, sealed with this entry's key.
		store.objects.set(successor(entry.rows.replaced.object), new Uint8Array(await (await seal({ ...gloss4, version: 5, provenance: undefined }, entry.key)).arrayBuffer()));
		await migrateToFormat5(backendOf(t), quiet);
		await rewritten(t, [entry]);
		expect(store.puts.length).toBe(6);
	});
	it('takes any answer but the layer itself to mean the new object isn\'t there yet, as a store that answers 403 for what it doesn\'t have', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)];
		await pause(t);
		const forbidding: typeof fetch = async (input, init) => {
			const response = await transport(input, init);
			return response.status === 404 ? new Response('<Error>AccessDenied</Error>', { status: 403 }) : response;
		};
		await migrateToFormat5(backendOf(t), { transport: forbidding, log: () => {} });
		await rewritten(t, entries);
		expect(store.puts.length).toBe(6);
	});
	it('stops before any upload when it is cancelled first', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)];
		await pause(t);
		await expect(migrateToFormat5(backendOf(t), { ...quiet, signal: AbortSignal.abort(new Error('Release interrupted by SIGINT.')) })).rejects.toThrow('SIGINT');
		expect(store.puts).toEqual([]);
		await sound(t, entries);
	});
});

describe('a rewrite that can\'t be trusted', () => {
	const stores: [string, typeof fetch][] = [
		['keeps only part of an upload', async (input, init) => {
			const response = await transport(input, init);
			if (init?.method === 'PUT') { const key = store.puts.at(-1)!; store.objects.set(key, store.objects.get(key)!.slice(0, 64)); }
			return response;
		}],
		['changes a byte of an upload', async (input, init) => {
			const response = await transport(input, init);
			if (init?.method === 'PUT') { const bytes = store.objects.get(store.puts.at(-1)!)!; bytes[bytes.length - 1] ^= 1; }
			return response;
		}],
		['says it stored an upload and didn\'t', async (input, init) => init?.method === 'PUT' ? new Response('', { status: 200 }) : transport(input, init)],
		['refuses an upload', async (input, init) => init?.method === 'PUT' ? new Response('<Error>SignatureDoesNotMatch</Error>', { status: 403 }) : transport(input, init)],
		['can\'t be read back from', async (input, init) => String(input).includes('.5.lse') && init?.method !== 'PUT' ? new Response('', { status: 503 }) : transport(input, init)]
	];
	it.each(stores)('never points a row at an object it could not read back as the layer it wrote: a store that %s', async (_, faulty) => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)], rows = await named(t);
		await pause(t);
		const error = await migrateToFormat5(backendOf(t), { transport: faulty, log: () => {} }).catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/^Entry 1: /);
		expect(await named(t)).toEqual(rows);
		await sound(t, entries);
		// And once the store behaves, the rest is done.
		await migrateToFormat5(backendOf(t), quiet);
		await rewritten(t, entries);
	});
	it('checks what is stored, not what it sent: a layer that changed on the way is not accepted', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)], rows = await named(t);
		await pause(t);
		// A whole, well sealed layer with this entry's key, but not the one that was sent.
		const swapped = new Uint8Array(await (await seal({ ...source4, version: 5, shifts: [0, 0], texts: ['x', 'y'] }, entries[0].key)).arrayBuffer());
		const faulty: typeof fetch = async (input, init) => {
			const response = await transport(input, init);
			if (init?.method === 'PUT' && store.puts.at(-1)!.endsWith('source.5.lse')) store.objects.set(store.puts.at(-1)!, swapped);
			return response;
		};
		await expect(migrateToFormat5(backendOf(t), { transport: faulty, log: () => {} })).rejects.toThrow(/^Entry 1: .*stored/);
		expect(await named(t)).toEqual(rows);
	});
});

describe('an archive the rewrite can\'t take', () => {
	const { units: _units, ...noUnits } = gloss4 as Record<string, unknown>;
	const cases: [string, Parameters<typeof entry4>[2], RegExp][] = [
		['has no retained key', { key: 'none' }, /retained key/],
		['has a retained key that opens none of its layers', { key: 'other' }, /key does not open/],
		['has a layer that isn\'t stored', { layers: { replaced: undefined } }, /could not be read \(404\)/],
		['has an object that is no sealed learnsub', { layers: {} }, /not a sealed learnsub/],
		['has a translation with no units', { layers: { replaced: noUnits } }, /units/],
		['has a source with no words', { layers: { transcript: { ...source4, words: undefined } } }, /words/],
		['has a layer of a format before layers', { layers: { gloss: { format: 'learnsub-timings', version: 3 } } }, /learnsub-translation/],
		['has a layer of a format not made yet', { layers: { subtitled: { ...source4, version: 6 } } }, /version/]
	];
	it.each(cases)('writes nothing at all when an entry %s, and names the entry and nothing secret', async (name, change, why) => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1), await entry4(t, 2, change), await entry4(t, 3)];
		if (name.includes('no sealed learnsub')) store.objects.set(entries[1].rows.gloss.object, new TextEncoder().encode(`<html>${SPOKEN}</html>`));
		const rows = await named(t), objects = stored();
		await pause(t);
		const error = await migrateToFormat5(backendOf(t), quiet).catch((e: Error) => e) as Error;
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toMatch(/^Entry 2: /);
		expect(error.message).toMatch(why);
		expect(error.message).toMatch(/release blocked/);
		for (const entry of entries) expect(error.message).not.toContain(entry.key);
		expect(error.message).not.toMatch(new RegExp(`${secret}|${'f'.repeat(64)}|https?:|signature|${SPOKEN}|${GLOSSED}|Oiseau`));
		// The first entry could have been rewritten, and wasn't: an archive is rewritten whole or not started.
		expect(store.puts).toEqual([]);
		expect(await named(t)).toEqual(rows);
		expect(stored()).toEqual(objects);
	});
	it('refuses to start without the pause on starting jobs, saying what to run, after labelling the old jobs', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)], rows = await named(t);
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { fp: 'f', size: 1, lang: 'ja', title: 'F', minutes: 1, stages: [], inputs: [], status: 'done', anchorOffsetSeconds: 0 }));
		await expect(migrateToFormat5(backendOf(t), quiet)).rejects.toThrow(/6 layers of 1 entry.*pause.*isn't held.*library:release -- --begin-release.*--wait-idle.*release blocked/s);
		expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ kind: 'source' });
		expect(store.puts).toEqual([]);
		expect(await named(t)).toEqual(rows);
		await sound(t, entries);
	});
	it.each(['queued', 'running'] as const)('refuses to start while a job is %s, though the pause is held', async (status) => {
		const t = convexTest(schema, modules), rows = (await entry4(t, 1), await named(t));
		await pause(t);
		await t.run((ctx) => ctx.db.insert('jobs', { fp: 'f', size: 1, lang: 'ja', title: 'F', minutes: 1, stages: [], inputs: [], status, kind: 'entry' }));
		await expect(migrateToFormat5(backendOf(t), quiet)).rejects.toThrow(/1 job is queued or running.*--wait-idle.*release blocked/s);
		expect(store.puts).toEqual([]);
		expect(await named(t)).toEqual(rows);
	});
	it('stops, with its uploads made and no row repointed, when a job starts under it', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1)], rows = await named(t), backend = backendOf(t);
		await pause(t);
		// The pause is taken off and a job started between the check and the first entry's repoint.
		const racing: Format5Backend = { ...backend, repoint: async (args) => {
			await t.run((ctx) => ctx.db.insert('jobs', { fp: 'f', size: 1, lang: 'ja', title: 'F', minutes: 1, stages: [], inputs: [], status: 'queued', kind: 'gloss' }));
			return backend.repoint(args);
		} };
		await expect(migrateToFormat5(racing, quiet)).rejects.toThrow(/^Entry 1: .*queued or running/);
		expect(await named(t)).toEqual(rows);
		await sound(t, entries);
	});
});

describe('deleting the format 4 objects', () => {
	it('deletes only the old objects of rows that were repointed, so a rewrite stopped halfway loses nothing', async () => {
		const t = convexTest(schema, modules), entries = [await entry4(t, 1), await entry4(t, 2)], backend = backendOf(t);
		await pause(t);
		let calls = 0;
		await expect(migrateToFormat5({ ...backend, repoint: async (args) => { if (calls++) throw new Error('killed'); return backend.repoint(args); } }, quiet)).rejects.toThrow(/^Entry 2: /);
		// A release never gets here with an entry still at format 4: its check refuses that entry. Were the objects deleted
		// all the same, only the first entry's would go.
		await expect(requireOpenable(archiveOf(t), transport)).rejects.toThrow(/can't be opened: 1/);
		expect(await deleteFormat4(backend, () => {})).toBe(6);
		expect([...store.deleted].sort()).toEqual(Object.values(entries[0].rows).map((row) => row.object).sort());
		await sound(t, entries);
		await migrateToFormat5(backend, quiet);
		await rewritten(t, entries);
	});
});
