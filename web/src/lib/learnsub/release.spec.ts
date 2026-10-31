import { describe, expect, it } from 'vitest';
import { release, type ReleaseSteps } from './release';

function setup(fail?: string) {
	const calls: string[] = [];
	const step = (name: string) => async () => { calls.push(name); if (fail === name) throw new Error(name); };
	const steps: ReleaseSteps = {
		backend: step('backend'), preflight: step('preflight'),
		credentials: async target => { calls.push(`credentials:${target}`); },
		pipeline: step('pipeline'), web: step('web'), verify: step('verify')
	};
	return { calls, steps };
}
describe('ordered deployment', () => {
	it.each(['web', 'pipeline', 'all'] as const)('deploys only the requested %s target, with the backend first', async requested => {
		const { calls, steps } = setup();
		await release(steps, requested);
		const expected = {
			web: ['backend', 'credentials:web', 'preflight', 'web', 'verify'],
			pipeline: ['backend', 'credentials:pipeline', 'pipeline'],
			all: ['backend', 'credentials:all', 'preflight', 'pipeline', 'web', 'verify']
		};
		expect(calls).toEqual(expected[requested]);
	});
	it('publishes nothing if the archive can\'t be opened', async () => {
		const { calls, steps } = setup('preflight');
		await expect(release(steps, 'all')).rejects.toThrow('preflight');
		expect(calls).toEqual(['backend', 'credentials:all', 'preflight']);
	});
	it('stops at a failed publication', async () => {
		const { calls, steps } = setup('pipeline');
		await expect(release(steps, 'all')).rejects.toThrow('pipeline');
		expect(calls).not.toContain('web');
	});
	it('honors cancellation before publication', async () => {
		const { calls, steps } = setup();
		const controller = new AbortController();
		steps.backend = async () => { calls.push('backend'); controller.abort(new Error('Terminated')); };
		await expect(release(steps, 'all', controller.signal)).rejects.toThrow('Terminated');
		expect(calls).not.toContain('pipeline');
		expect(calls).not.toContain('web');
	});
});
