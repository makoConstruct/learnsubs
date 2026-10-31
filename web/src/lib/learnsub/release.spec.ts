import { describe, expect, it } from 'vitest';
import { release, type ReleaseSteps } from './release';
import { requireOpenable } from './unopenable';

function setup(fail?: string) {
	const calls: string[] = [];
	const step = (name: string) => async () => { calls.push(name); if (fail === name) throw new Error(name); };
	const steps: ReleaseSteps = {
		credentials: async target => { calls.push(`credentials:${target}`); },
		functions: step('functions'), preflight: step('preflight'), cleanup: step('cleanup'),
		pipeline: step('pipeline'), web: step('web'), verify: step('verify')
	};
	return { calls, steps };
}
describe('ordered deployment', () => {
	it.each(['web', 'pipeline', 'all'] as const)('deploys only the requested %s target, in order', async requested => {
		const { calls, steps } = setup();
		await release(steps, requested);
		const expected = {
			web: ['credentials:web', 'functions', 'preflight', 'cleanup', 'web', 'verify'],
			pipeline: ['credentials:pipeline', 'pipeline'],
			all: ['credentials:all', 'functions', 'preflight', 'cleanup', 'pipeline', 'web', 'verify']
		};
		expect(calls).toEqual(expected[requested]);
	});
	it('deletes nothing and publishes nothing if the archive can\'t be opened', async () => {
		const { calls, steps } = setup('preflight');
		await expect(release(steps, 'all')).rejects.toThrow('preflight');
		expect(calls).toEqual(['credentials:all', 'functions', 'preflight']);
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
