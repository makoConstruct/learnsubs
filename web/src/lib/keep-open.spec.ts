import { describe, expect, it, vi } from 'vitest';
import { keepOpen } from './keep-open';

/** A page as keepOpen sees it: listeners by event, whether it is visible, and (with `locks`) a screen wake lock. */
function page(locks: boolean | 'refuses' = true) {
	const listeners = new Map<string, Set<(e: Event) => void>>();
	const held: { released: boolean; release: () => Promise<void> }[] = [];
	const target = (name: string) => listeners.get(name) ?? listeners.set(name, new Set()).get(name)!;
	const env = {
		addEventListener: (name: string, f: (e: Event) => void) => { target(name).add(f); },
		removeEventListener: (name: string, f: (e: Event) => void) => { target(name).delete(f); },
		document: { visibilityState: 'visible' as 'visible' | 'hidden', addEventListener: (name: string, f: (e: Event) => void) => { target(name).add(f); }, removeEventListener: (name: string, f: (e: Event) => void) => { target(name).delete(f); } },
		navigator: locks ? { wakeLock: { request: vi.fn(async (kind: string) => {
			if (locks === 'refuses') throw new DOMException('not allowed', 'NotAllowedError');
			expect(kind).toBe('screen');
			const lock = { released: false, release: async () => { lock.released = true; } };
			held.push(lock);
			return lock;
		}) } } : {}
	};
	const fire = (name: string) => { const e = { preventDefault: vi.fn(), returnValue: undefined as unknown }; for (const f of [...target(name)]) f(e as unknown as Event); return e; };
	return { env, held, fire, listening: (name: string) => target(name).size };
}
const settle = () => new Promise((r) => setTimeout(r));

describe('keeping the page open during an upload', () => {
	it('asks before the tab is closed or reloaded, and stops asking once released', () => {
		const p = page();
		const release = keepOpen(p.env);
		const e = p.fire('beforeunload');
		expect(e.preventDefault).toHaveBeenCalled();
		expect(e.returnValue).toBe(''); // what older browsers go by
		release();
		expect(p.listening('beforeunload')).toBe(0);
		expect(p.fire('beforeunload').preventDefault).not.toHaveBeenCalled();
	});

	it('holds a screen wake lock until released', async () => {
		const p = page();
		const release = keepOpen(p.env);
		await settle();
		expect(p.held.map((l) => l.released)).toEqual([false]);
		release();
		await settle();
		expect(p.held.map((l) => l.released)).toEqual([true]);
	});

	it('takes the lock again when the tab is shown again: the browser drops it when the tab is hidden', async () => {
		const p = page();
		const release = keepOpen(p.env);
		await settle();
		p.env.document.visibilityState = 'hidden'; p.held[0].released = true; p.fire('visibilitychange');
		await settle();
		expect(p.held.length).toBe(1); // none is asked for while hidden
		p.env.document.visibilityState = 'visible'; p.fire('visibilitychange');
		await settle();
		expect(p.held.map((l) => l.released)).toEqual([true, false]);
		release();
		await settle();
		expect(p.held[1].released).toBe(true);
		expect(p.listening('visibilitychange')).toBe(0);
	});

	it('lets go of a lock that arrives after the release', async () => {
		const p = page();
		keepOpen(p.env)();
		await settle();
		expect(p.held.map((l) => l.released)).toEqual([true]);
	});

	it.each([['a browser without wake locks', false as const], ['a refused lock', 'refuses' as const]])('still asks before leaving with %s', async (_, locks) => {
		const p = page(locks);
		const release = keepOpen(p.env);
		await settle();
		expect(p.fire('beforeunload').preventDefault).toHaveBeenCalled();
		release();
	});
});
