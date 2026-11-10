import { describe, expect, it } from 'vitest';
import { release, type ReleaseSteps } from './release';
import { requireOpenable } from './unopenable';

function setup(fail?: string) {
	const calls: string[] = [];
	const step = (name: string) => async () => { calls.push(name); if (fail === name) throw new Error(name); };
	const steps: ReleaseSteps = {
		credentials: async target => { calls.push(`credentials:${target}`); },
		functions: step('functions'), migrate: step('migrate'), preflight: step('preflight'), cleanup: step('cleanup'),
		pipeline: step('pipeline'), web: step('web'), verify: step('verify'), prune: step('prune')
	};
	return { calls, steps };
}
describe('ordered deployment', () => {
	it.each(['web', 'pipeline', 'all'] as const)('deploys only the requested %s target, in order', async requested => {
		const { calls, steps } = setup();
		await release(steps, requested);
		const expected = {
			web: ['credentials:web', 'functions', 'migrate', 'preflight', 'cleanup', 'web', 'verify', 'prune'],
			pipeline: ['credentials:pipeline', 'pipeline'],
			all: ['credentials:all', 'functions', 'migrate', 'preflight', 'cleanup', 'pipeline', 'web', 'verify', 'prune']
		};
		expect(calls).toEqual(expected[requested]);
	});
	it('migrates after the functions and before any entry is opened', async () => {
		const { calls, steps } = setup();
		await release(steps, 'all');
		expect(calls.indexOf('migrate')).toBe(calls.indexOf('functions') + 1);
		expect(calls.indexOf('preflight')).toBe(calls.indexOf('migrate') + 1);
	});
	it('deletes what the archive no longer names last of all, once the new site is verified live', async () => {
		for (const target of ['web', 'all'] as const) {
			const { calls, steps } = setup();
			await release(steps, target);
			expect(calls.at(-1)).toBe('prune');
			expect(calls.at(-2)).toBe('verify');
			expect(calls.indexOf('prune')).toBeGreaterThan(calls.indexOf('preflight'));
		}
	});
	it.each(['preflight', 'cleanup', 'pipeline', 'web', 'verify'])('deletes nothing when %s fails: the old objects are the way back until the new site is live', async failed => {
		const { calls, steps } = setup(failed);
		await expect(release(steps, 'all')).rejects.toThrow(failed);
		expect(calls).not.toContain('prune');
	});
	it('deletes nothing when it is cancelled as the site is verified, and a failed deletion fails the release', async () => {
		const cancelled = setup(), controller = new AbortController();
		cancelled.steps.verify = async () => { cancelled.calls.push('verify'); controller.abort(new Error('Terminated')); };
		await expect(release(cancelled.steps, 'all', controller.signal)).rejects.toThrow('Terminated');
		expect(cancelled.calls).not.toContain('prune');
		const failing = setup('prune');
		await expect(release(failing.steps, 'web')).rejects.toThrow('prune');
		expect(failing.calls.slice(-2)).toEqual(['verify', 'prune']);
	});
	it('opens nothing, deletes nothing and publishes nothing if the archive can\'t be migrated', async () => {
		const { calls, steps } = setup('migrate');
		await expect(release(steps, 'all')).rejects.toThrow('migrate');
		expect(calls).toEqual(['credentials:all', 'functions', 'migrate']);
	});
	it('stops between migrating and opening the archive when it is cancelled', async () => {
		const { calls, steps } = setup();
		const controller = new AbortController();
		steps.migrate = async () => { calls.push('migrate'); controller.abort(new Error('Terminated')); };
		await expect(release(steps, 'all', controller.signal)).rejects.toThrow('Terminated');
		expect(calls).toEqual(['credentials:all', 'functions', 'migrate']);
	});
	it('deletes nothing and publishes nothing if the archive can\'t be opened', async () => {
		const { calls, steps } = setup('preflight');
		await expect(release(steps, 'all')).rejects.toThrow('preflight');
		expect(calls).toEqual(['credentials:all', 'functions', 'migrate', 'preflight']);
	});
	it('never starts cleanup when an entry really can\'t be opened', async () => {
		const { calls, steps } = setup();
		steps.preflight = () => requireOpenable({
			inventory: async () => ({ entries: [{ id: 'e', no: 1, layers: true, retainedKey: true }], cursor: null }),
			layers: async () => ({ key: '12'.repeat(32), sources: [{ source: 'https://objects/gone', translations: [] }] })
		}, async () => new Response('', { status: 404 }));
		await expect(release(steps, 'web')).rejects.toThrow(/can't be opened: 1/);
		expect(calls).not.toContain('cleanup');
		expect(calls).not.toContain('web');
		expect(calls).not.toContain('prune');
	});
	it('can\'t open anything before the functions are deployed, so a failed deploy stops there', async () => {
		const { calls, steps } = setup('functions');
		await expect(release(steps, 'all')).rejects.toThrow('functions');
		expect(calls).toEqual(['credentials:all', 'functions']);
	});
	it('touches nothing if credentials are missing', async () => {
		const { calls, steps } = setup();
		steps.credentials = async () => { calls.push('credentials'); throw new Error('Missing'); };
		await expect(release(steps, 'all')).rejects.toThrow('Missing');
		expect(calls).toEqual(['credentials']);
	});
	it('stops at a failed publication', async () => {
		const { calls, steps } = setup('pipeline');
		await expect(release(steps, 'all')).rejects.toThrow('pipeline');
		expect(calls).not.toContain('web');
	});
	it('honors cancellation before cleanup and publication', async () => {
		const { calls, steps } = setup();
		const controller = new AbortController();
		steps.preflight = async () => { calls.push('preflight'); controller.abort(new Error('Terminated')); };
		await expect(release(steps, 'all', controller.signal)).rejects.toThrow('Terminated');
		expect(calls).not.toContain('cleanup');
		expect(calls).not.toContain('pipeline');
		expect(calls).not.toContain('web');
	});
});
