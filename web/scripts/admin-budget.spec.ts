import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFunctionReference } from 'convex/server';
import { internal } from '../convex/_generated/api';
import { BUDGETS, BudgetRefusal, take, worstPerHourKb, type Bucket } from './admin-budget';
import { fileStore, guard, type AdminClient, type BudgetStore } from './admin';
import { ADMIN_FUNCTIONS } from './console-proxy';

const memStore = (): BudgetStore & { s: Record<string, Bucket> } => ({ s: {}, read() { return structuredClone(this.s); }, write(s) { this.s = structuredClone(s); } });
const fakeRaw = () => ({ query: vi.fn(async () => 'q'), mutation: vi.fn(async () => 'm'), action: vi.fn(async () => 'a') });
// The fake client takes any args; the guard keys answers on them.
const anyArgs = (a: object) => a as never;

describe('BUDGETS', () => {
	it('the debug claim', () => {
		const debug = Object.entries(BUDGETS).filter(([, b]) => b.use === 'debug');
		for (const [name, b] of debug) expect(worstPerHourKb(b), name).toBeLessThanOrEqual(10_000);
		expect(debug.reduce((n, [, b]) => n + worstPerHourKb(b), 0)).toBeLessThanOrEqual(80_000);
	});
	it('action budgets are bounded by their bucket: at most 30 banked, refilled no faster than every 30 s', () => {
		const actions = Object.entries(BUDGETS).filter(([, b]) => b.use === 'action');
		expect(actions.length).toBeGreaterThan(0);
		for (const [name, b] of actions) {
			expect(b.burst, name).toBeLessThanOrEqual(30);
			expect(b.everyMs, name).toBeGreaterThanOrEqual(30_000);
		}
	});
	it('every function the console and scripts call has a budget', () => {
		const dir = join(import.meta.dirname);
		const named = new Set(Object.keys(ADMIN_FUNCTIONS));
		// watch-job.ts subscribes with its own client, not through admin().
		for (const f of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== 'watch-job.ts'))
			for (const [, m, n] of readFileSync(join(dir, f), 'utf8').matchAll(/internal\.(\w+)\.(\w+)/g)) named.add(`${m}.${n}`);
		expect(named.size).toBeGreaterThan(20);
		expect([...named].filter((n) => !Object.hasOwn(BUDGETS, n))).toEqual([]);
	});
});

describe('take', () => {
	const b = { use: 'debug' as const, everyMs: 1000, burst: 2, maxReadKb: 1 };
	it('take refills one per interval up to the burst', () => {
		let r = take(b, undefined, 0);
		expect(r.ok).toBe(true);
		r = take(b, r.state, 0);
		expect(r.ok).toBe(true);
		const refused = take(b, r.state, 0);
		expect(refused).toMatchObject({ ok: false, waitMs: 1000 });
		r = take(b, refused.state, 1000);
		expect(r.ok).toBe(true);
		r = take(b, r.state, 10_000);
		expect(r).toMatchObject({ ok: true, state: { tokens: 1, at: 10_000 } });
		r = take(b, r.state, 10_000);
		expect(r.ok).toBe(true);
		expect(take(b, r.state, 10_000).ok).toBe(false);
	});
	it('a bucket that is not numbers, or from the future, is full or refills from now', () => {
		expect(take(b, { tokens: NaN, at: 0 }, 0)).toMatchObject({ ok: true, state: { tokens: 1 } });
		expect(take(b, { tokens: 'x', at: null } as unknown as Bucket, 0)).toMatchObject({ ok: true, state: { tokens: 1 } });
		expect(take(b, { tokens: -1e12, at: 0 }, 0)).toMatchObject({ ok: false, waitMs: 1000 });
		expect(take(b, { tokens: 0, at: 1e15 }, 0)).toMatchObject({ ok: false, waitMs: 1000, state: { at: 0 } });
	});
});

describe('guard', () => {
	it('guard reuses an answer and spends nothing', async () => {
		const raw = fakeRaw(), store = memStore();
		let t = 0;
		const client = guard(raw as unknown as AdminClient, store, () => t);
		expect(await client.query(internal.settings.get, {})).toBe('q');
		const spent = store.s['settings.get'].tokens;
		t = 10_000;
		expect(await client.query(internal.settings.get, {})).toBe('q');
		expect(raw.query).toHaveBeenCalledTimes(1);
		expect(store.s['settings.get'].tokens).toBe(spent);
		t = 15_000;
		await client.query(internal.settings.get, {});
		expect(raw.query).toHaveBeenCalledTimes(2);
		t = 16_000;
		await client.mutation(internal.settings.set, { lockAll: false });
		expect(raw.mutation).toHaveBeenCalledTimes(1);
		await client.query(internal.settings.get, {});
		expect(raw.query).toHaveBeenCalledTimes(3);
	});
	it('a rejected answer is not kept', async () => {
		const raw = fakeRaw();
		raw.query.mockRejectedValueOnce(new Error('down'));
		const client = guard(raw as unknown as AdminClient, memStore(), () => 0);
		await expect(client.query(internal.settings.get, {})).rejects.toThrow('down');
		expect(await client.query(internal.settings.get, {})).toBe('q');
		expect(raw.query).toHaveBeenCalledTimes(2);
	});
	it('guard refuses past the burst and unknown functions', async () => {
		const raw = fakeRaw(), b = BUDGETS['settings.get'];
		const client = guard(raw as unknown as AdminClient, memStore(), () => 0);
		for (let i = 0; i < b.burst; i++) await client.query(internal.settings.get, anyArgs({ i }));
		const refused = client.query(internal.settings.get, anyArgs({ i: -1 }));
		await expect(refused).rejects.toThrow(`settings.get is over its budget for the database: try again in ${Math.ceil(b.everyMs / 1000)} s.`);
		await expect(refused).rejects.toBeInstanceOf(BudgetRefusal);
		expect(raw.query).toHaveBeenCalledTimes(b.burst);
		const unknown = client.query(makeFunctionReference<'query'>('nowhere:fn') as unknown as typeof internal.settings.get, {});
		await expect(unknown).rejects.toThrow('nowhere.fn has no budget in scripts/admin-budget.ts.');
		await expect(unknown).rejects.toBeInstanceOf(BudgetRefusal);
		expect(raw.query).toHaveBeenCalledTimes(b.burst);
	});
	it('an action budget refuses past its burst, and never waits', async () => {
		const raw = fakeRaw(), b = BUDGETS['settings.set'], wait = vi.fn(async () => {});
		expect(b.use).toBe('action');
		const client = guard(raw as unknown as AdminClient, memStore(), () => 0, wait);
		for (let i = 0; i < b.burst; i++) await client.mutation(internal.settings.set, { lockAll: false });
		await expect(client.mutation(internal.settings.set, { lockAll: false })).rejects.toBeInstanceOf(BudgetRefusal);
		expect(raw.mutation).toHaveBeenCalledTimes(b.burst);
		expect(wait).not.toHaveBeenCalled();
	});
	it('a release call past its burst waits for its next token, then runs', async () => {
		const raw = fakeRaw(), store = memStore(), b = BUDGETS['upgrades.releaseStatus'], waits: number[] = [];
		expect(b.use).toBe('release');
		let t = 0;
		const client = guard(raw as unknown as AdminClient, store, () => t, async (ms) => { waits.push(ms); t += ms; });
		for (let i = 0; i < b.burst; i++) await client.query(internal.upgrades.releaseStatus, anyArgs({ i }));
		expect(waits).toEqual([]);
		expect(await client.query(internal.upgrades.releaseStatus, anyArgs({ i: -1 }))).toBe('q');
		expect(waits).toEqual([b.everyMs]);
		expect(raw.query).toHaveBeenCalledTimes(b.burst + 1);
		expect(store.s['upgrades.releaseStatus']).toEqual({ tokens: 0, at: b.everyMs });
		// Still no faster than the refill: the next one waits a whole interval again.
		await client.query(internal.upgrades.releaseStatus, anyArgs({ i: -2 }));
		expect(waits).toEqual([b.everyMs, b.everyMs]);
	});
	it('a call whose spend cannot be recorded is refused and never runs', async () => {
		const raw = fakeRaw();
		const store: BudgetStore = { read: () => ({}), write: () => { throw new Error('Could not write the admin budget file /x/budget.json (EACCES).'); } };
		const client = guard(raw as unknown as AdminClient, store, () => 0);
		for (const call of [client.query(internal.settings.get, {}), client.mutation(internal.settings.set, { lockAll: false }), client.query(internal.upgrades.releaseStatus, {})]) {
			await expect(call).rejects.toBeInstanceOf(BudgetRefusal);
			await expect(call).rejects.toThrow('Could not write the admin budget file /x/budget.json (EACCES).');
		}
		expect(raw.query).not.toHaveBeenCalled();
		expect(raw.mutation).not.toHaveBeenCalled();
	});
	it('a bucket dated in the future refuses once, for one interval, and then refills from then', async () => {
		const raw = fakeRaw(), store = memStore(), b = BUDGETS['settings.get'];
		store.s = { 'settings.get': { tokens: 0, at: 1e15 } };
		let t = 0;
		const client = guard(raw as unknown as AdminClient, store, () => t);
		await expect(client.query(internal.settings.get, {})).rejects.toThrow(`try again in ${b.everyMs / 1000} s.`);
		expect(store.s['settings.get']).toEqual({ tokens: 0, at: 0 });
		t = b.everyMs;
		expect(await client.query(internal.settings.get, {})).toBe('q');
		expect(raw.query).toHaveBeenCalledTimes(1);
	});
	it('the budget is shared through the store, as by another process', async () => {
		const raw = fakeRaw(), store = memStore(), b = BUDGETS['settings.get'];
		const first = guard(raw as unknown as AdminClient, store, () => 0);
		for (let i = 0; i < b.burst; i++) await first.query(internal.settings.get, anyArgs({ i }));
		const second = guard(raw as unknown as AdminClient, store, () => 0);
		await expect(second.query(internal.settings.get, {})).rejects.toThrow('over its budget');
	});
});

describe('fileStore', () => {
	it('a corrupt or missing budget file means full buckets', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'admin-budget-'));
		try {
			const path = join(dir, 'nested', 'budget.json');
			expect(fileStore(path).read()).toEqual({});
			const flat = join(dir, 'budget.json');
			for (const junk of ['not json', '', '[1,2]', 'null', '7']) {
				writeFileSync(flat, junk);
				expect(fileStore(flat).read(), junk).toEqual({});
			}
			const client = guard(fakeRaw() as unknown as AdminClient, fileStore(path), () => 0);
			expect(await client.query(internal.settings.get, {})).toBe('q');
			const kept = JSON.parse(readFileSync(path, 'utf8'));
			expect(kept['settings.get']).toEqual({ tokens: BUDGETS['settings.get'].burst - 1, at: 0 });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it('a budget file that cannot be written names its path, and the call does not run', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'admin-budget-'));
		try {
			// Its directory would have to be inside a plain file.
			const blocker = join(dir, 'file'), path = join(blocker, 'budget.json');
			writeFileSync(blocker, '');
			const message = (() => { try { fileStore(path).write({}); } catch (e) { return (e as Error).message; } })();
			expect(message?.startsWith(`Could not write the admin budget file ${path} (`), message).toBe(true);
			expect(message).toMatch(/ \(E[A-Z]+\)\.$/);
			const raw = fakeRaw();
			const client = guard(raw as unknown as AdminClient, fileStore(path), () => 0);
			await expect(client.query(internal.settings.get, {})).rejects.toThrow(`Could not write the admin budget file ${path}`);
			expect(raw.query).not.toHaveBeenCalled();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
