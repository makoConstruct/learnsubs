import { describe, it, expect } from 'vitest';
import { BudgetRefusal } from '../../../scripts/admin-budget';
import { seal } from '../sealed';
import { findUnopenable, requireOpenable, retirable, retireArgs, safeError, type ArchiveBackend, type InventoryEntry, type Unopenable } from './unopenable';

const key = '12'.repeat(32);
describe('finding unopenable entries', () => {
	const entries = (...list: (Partial<InventoryEntry> & { no: number })[]): InventoryEntry[] =>
		list.map(e => ({ id: `e${e.no}`, layers: true, retainedKey: true, ...e }));
	/** A backend over sealed payloads by entry number; reads nothing but `inventory`, `layers` and the objects. */
	function archive(pages: InventoryEntry[][], objects: Record<string, Blob>, wrong: number[] = []) {
		const all = pages.flat();
		const backend: ArchiveBackend = {
			inventory: async ({ cursor }) => { const i = Number(cursor ?? 0); return { entries: pages[i], cursor: i + 1 < pages.length ? String(i + 1) : null }; },
			layers: async ({ entryId }) => {
				const e = all.find(e => e.id === entryId)!;
				// Two sources, when `<no>b` is given.
				return { key: wrong.includes(e.no) ? '34'.repeat(32) : key, sources: [`${e.no}`, ...(objects[`${e.no}b`] ? [`${e.no}b`] : [])].map(s => ({ source: `https://objects/${s}`, translations: [`https://objects/${s}-t`] })) };
			}
		};
		const transport: typeof fetch = async input => {
			const object = objects[String(input).split('/').at(-1)!];
			return object ? new Response(object) : new Response('', { status: 404 });
		};
		return { backend, transport };
	}
	const sourceLayer = (more: object = {}) => ({ format: 'learnsub-source', version: 5, lang: 'fr', cues: [[0, 1000, 's']], shifts: [0], texts: ['Bonjour'], words: [{ cue: 0, runs: [0, 7], start: 0, end: 1 }], ...more });
	const translationLayer = (more: object = {}) => ({ format: 'learnsub-translation', version: 5, kind: 'gloss', language: 'en', cues: [[0, 1000, 'e']], texts: ['Hello'], units: [{ start: 0, end: 1, src: [0], tr: [[0, [0, 5]]], influence: [[1]] }], ...more });
	const layered = async (name: number | string, source: object = sourceLayer(), translation: object = translationLayer()) => ({ [name]: await seal(source, key), [`${name}-t`]: await seal(translation, key) });


	it('opens every entry from its layers, with the retained key', async () => {
		const a = archive([entries({ no: 1 }, { no: 2 }, { no: 3 }, { no: 4 }, { no: 5 }, { no: 6 }, { no: 7 }, { no: 8 })], {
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
	});
	it('says noKey for a layered entry with no retained key, and unreadable for a layer past the limit', async () => {
		const a = archive([entries({ no: 1, retainedKey: false }, { no: 2 })], {
			...await layered(1), 2: new Blob([new Uint8Array(64 * 1024 * 1024 + 1)]), '2-t': await seal(translationLayer(), key)
		});
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'noKey' }, { no: 2, reason: 'unreadable' }]);
	});
	it('names an entry with no layers, whatever else it has', async () => {
		const a = archive([entries({ no: 1, layers: false }, { no: 2, layers: false, retainedKey: false }, { no: 3 })], await layered(3));
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'noLayers' }, { no: 2, reason: 'noLayers' }]);
	});
	it('calls what it cannot read or decode, or the wrong key, unreadable', async () => {
		const a = archive([entries({ no: 1 }, { no: 2 }, { no: 3 }, { no: 4 })],
			{ 2: new Blob(['LSE1bad']), '2-t': await seal(translationLayer(), key), 3: await seal({ format: 'nonsense' }, key), '3-t': await seal(translationLayer(), key), ...await layered(4) }, [4]);
		expect(await findUnopenable(a.backend, a.transport)).toEqual([1, 2, 3, 4].map(no => ({ no, reason: 'unreadable' })));
	});
	it('calls a failure to sign the layers unreadable', async () => {
		const a = archive([entries({ no: 1 })], await layered(1));
		a.backend.layers = async () => { throw new Error('Library key secret is not configured.'); };
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'unreadable' }]);
	});
	it('rethrows a budget refusal instead of naming the entry, and stops reading', async () => {
		const a = archive([entries({ no: 1 }, { no: 2 }, { no: 3 }, { no: 4 })], { ...await layered(1), ...await layered(2), ...await layered(3), ...await layered(4) });
		const asked: string[] = [];
		a.backend.layers = async ({ entryId }) => { asked.push(entryId); throw new BudgetRefusal('upgrades.layers has no budget in scripts/admin-budget.ts.'); };
		await expect(findUnopenable(a.backend, a.transport)).rejects.toBeInstanceOf(BudgetRefusal);
		const release = requireOpenable(a.backend, a.transport);
		await expect(release).rejects.toThrow('upgrades.layers has no budget');
		await expect(release).rejects.not.toThrow(/can't be opened/);
		// Each of the two readers asked once, in each run.
		expect(asked).toEqual(['e1', 'e2', 'e1', 'e2']);
	});
	it('calls a layer of any format but the current one oldFormat, whatever else is wrong with the entry', async () => {
		const a = archive([entries({ no: 1 }, { no: 2 }, { no: 3 }, { no: 4 }, { no: 5 })], {
			...await layered(1, sourceLayer({ version: 4, shifts: undefined })),
			...await layered(2, sourceLayer(), translationLayer({ version: 4, provenance: 'generated' })),
			...await layered(3, sourceLayer({ version: 6 })),
			...await layered(4, sourceLayer({ version: 4, texts: [null] })),
			...await layered(5)
		});
		expect(await findUnopenable(a.backend, a.transport)).toEqual([1, 2, 3, 4].map(no => ({ no, reason: 'oldFormat' })));
		await expect(requireOpenable(a.backend, a.transport)).rejects.toThrow(/can't be opened: 4/);
	});
	it('pages through the whole inventory, in number order', async () => {
		const a = archive([entries({ no: 2, layers: false }), entries({ no: 1, layers: false }), entries({ no: 3 })], await layered(3));
		expect(await findUnopenable(a.backend, a.transport)).toEqual([{ no: 1, reason: 'noLayers' }, { no: 2, reason: 'noLayers' }]);
	});
	it('opens only two at a time', async () => {
		const list = entries(...[1, 2, 3, 4, 5, 6].map(no => ({ no })));
		const objects = Object.assign({}, ...await Promise.all(list.map(e => layered(e.no)))), a = archive([list], objects);
		let open = 0, most = 0;
		const transport: typeof fetch = async (...args) => { most = Math.max(most, ++open); await new Promise(r => setTimeout(r, 1)); open--; return a.transport(...args); };
		expect(await findUnopenable(a.backend, transport)).toEqual([]);
		expect(most).toBe(2);
	});
});
describe('the release\'s check', () => {
	it('passes an archive that opens, and blocks one that doesn\'t, pointing at library:retire', async () => {
		const backend = (layers: boolean): ArchiveBackend => ({ inventory: async () => ({ entries: [{ id: 'e', no: 1, layers, retainedKey: true }], cursor: null }), layers: async () => ({ key, sources: [] }) });
		await expect(requireOpenable(backend(true), fetch)).resolves.toBeUndefined();
		await expect(requireOpenable(backend(false), fetch)).rejects.toThrow(/can't be opened: 1.*library:retire/);
	});
	it('keeps URLs and keys out of what it says', () => {
		expect(safeError(new Error(`https://secret.test/x ${'ab'.repeat(32)}`))).toBe('[URL] [key or digest]');
	});
});

describe('choosing what to retire', () => {
	const list: Unopenable[] = [{ no: 12, reason: 'noLayers' }, { no: 13, reason: 'noKey' }, { no: 26, reason: 'noText' }, { no: 30, reason: 'unreadable' }];
	it('retires exactly the named numbers, and leaves the rest', () => {
		expect(retirable(list, [12, 26])).toEqual({ numbers: [12, 26] });
		expect(retirable(list, [13])).toEqual({ numbers: [13] });
	});
	it('refuses an unreadable entry, naming it and its state, and retires nothing', () => {
		const decision = retirable(list, [12, 30]);
		expect(decision).toEqual({ refused: expect.stringMatching(/\b30\b.*unreadable/) });
		expect(decision).not.toHaveProperty('numbers');
	});
	it('refuses an entry in another format, which is whole and only waits to be rewritten, and retires nothing', () => {
		const decision = retirable([...list, { no: 31, reason: 'oldFormat' }], [12, 31]);
		expect(decision).toEqual({ refused: expect.stringMatching(/\b31\b.*format/) });
		expect(decision).not.toHaveProperty('numbers');
	});
	it('refuses a number not on the list, naming it, and retires nothing', () => {
		const decision = retirable(list, [12, 99]);
		expect(decision).toEqual({ refused: expect.stringMatching(/\b99\b.*not on the list/) });
		expect(decision).not.toHaveProperty('numbers');
	});
	it('refuses an entry unreadable from a read failure in the freshly computed list', async () => {
		const entry: InventoryEntry = { id: 'e', no: 30, layers: true, retainedKey: true };
		const backend: ArchiveBackend = { inventory: async () => ({ entries: [entry], cursor: null }),
			layers: async () => ({ key, sources: [{ source: 'https://objects/k', translations: [] }] }) };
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
