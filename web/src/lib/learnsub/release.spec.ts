import { describe, expect, it } from 'vitest';
import { release, requireMigrated, type ReleaseSteps } from './release';

function setup(fail?: string, current = true) {
	const calls: string[] = [];
	const step = (name: string) => async () => { calls.push(name); if (fail === name) throw new Error(name); };
	const steps: ReleaseSteps = {
		guard: step('guard'), backend: step('backend'), preflight: step('preflight'),
		current: async () => current, credentials: async target => { calls.push(`credentials:${target}`); },
		pause: step('pause'), drain: step('drain'), upgrade: step('upgrade'),
		pipeline: step('pipeline'), web: step('web'), verify: step('verify'),
		resume: async activate => { calls.push(`resume:${activate}`); }
	};
	return { calls, steps };
}
describe('deploying with upgrades off', () => {
	const unused = async () => { throw new Error('must not be asked'); };
	it('asks nothing when upgrades are on: the release migrates', async () => {
		await expect(requireMigrated(true, unused, 4)).resolves.toBeUndefined();
	});
	it.each([4, 5])('goes ahead when the archive is current (minimum %i)', async minimum => {
		await expect(requireMigrated(false, async () => minimum, 4)).resolves.toBeUndefined();
	});
	it('refuses when the archive is behind, naming the switch', async () => {
		await expect(requireMigrated(false, async () => 3, 4)).rejects.toThrow(/LEARNSUBS_AUTO_UPGRADE/);
	});
	it('refuses when it can\'t find out, naming the switch and not the failure', async () => {
		const refused = requireMigrated(false, async () => { throw new Error('https://secret.test/x'); }, 4);
		await expect(refused).rejects.toThrow(/LEARNSUBS_AUTO_UPGRADE/);
		await expect(refused).rejects.not.toThrow(/secret/);
	});
	it.each(['web', 'pipeline', 'all'] as const)('a refusal stops a %s deploy before anything changes', async requested => {
		const { calls, steps } = setup('guard');
		await expect(release(steps, requested, undefined, false)).rejects.toThrow('guard');
		expect(calls).toEqual(['guard']);
	});
});
describe('ordered deployment', () => {
	it.each(['web', 'pipeline', 'all'] as const)('deploys only requested %s targets without pausing or upgrading while upgrades are disabled', async requested => {
		const { calls, steps } = setup();
		for (const name of ['current', 'preflight', 'pause', 'drain', 'upgrade', 'resume'] as const)
			steps[name] = async () => { throw new Error(`Unexpected privileged call: ${name}`); };
		await release(steps, requested, undefined, false);
		const expected = {
			web: ['guard', 'backend', 'credentials:web', 'web', 'verify'],
			pipeline: ['guard', 'backend', 'credentials:pipeline', 'pipeline'],
			all: ['guard', 'backend', 'credentials:all', 'pipeline', 'web', 'verify']
		};
		expect(calls).toEqual(expected[requested]);
	});
	it('does not attempt privileged cleanup when publication fails with upgrades disabled', async () => {
		const { calls, steps } = setup('pipeline');
		await expect(release(steps, 'all', undefined, false)).rejects.toThrow('pipeline');
		expect(calls).toEqual(['guard', 'backend', 'credentials:all', 'pipeline']);
	});
	it('honors cancellation before publication with upgrades disabled', async () => {
		const { calls, steps } = setup();
		const controller = new AbortController();
		steps.backend = async () => { calls.push('backend'); controller.abort(new Error('Terminated')); };
		await expect(release(steps, 'web', controller.signal, false)).rejects.toThrow('Terminated');
		expect(calls).not.toContain('pipeline');
		expect(calls).not.toContain('web');
	});
	it('blocks publication until free upgrades finish and activates only after verification', async () => {
		const { calls, steps } = setup();
		await release(steps, 'all');
		expect(calls).toEqual(['guard', 'backend', 'credentials:all', 'preflight', 'pause', 'drain', 'upgrade', 'pipeline', 'web', 'verify', 'resume:true']);
	});
	it.each(['drain', 'upgrade', 'pipeline', 'web', 'verify'])('restores availability without activating on %s failure', async fail => {
		const { calls, steps } = setup(fail);
		await expect(release(steps, 'all')).rejects.toThrow(fail);
		expect(calls.at(-1)).toBe('resume:false');
		expect(calls).not.toContain('resume:true');
		if (fail === 'upgrade') expect(calls).not.toContain('pipeline');
	});
	it('does not release another deployment pause or pause after failed preflight', async () => {
		for (const fail of ['preflight', 'pause']) {
			const { calls, steps } = setup(fail);
			await expect(release(steps, 'all')).rejects.toThrow(fail);
			expect(calls.some(c => c.startsWith('resume:'))).toBe(false);
		}
	});
	it('forces both targets for the first versioned release', async () => {
		const { calls, steps } = setup(undefined, false);
		await release(steps, 'web');
		expect(calls).toContain('credentials:all');
		expect(calls.indexOf('pipeline')).toBeLessThan(calls.indexOf('web'));
	});
	it('does not activate a new client requirement for an ordinary pipeline-only release', async () => {
		const { calls, steps } = setup();
		await release(steps, 'pipeline');
		expect(calls).not.toContain('web');
		expect(calls).not.toContain('verify');
		expect(calls.at(-1)).toBe('resume:false');
	});
	it('resumes without publishing when termination is requested while work drains', async () => {
		const { calls, steps } = setup();
		const controller = new AbortController();
		steps.drain = async () => { calls.push('drain'); controller.abort(new Error('Terminated')); };
		await expect(release(steps, 'all', controller.signal)).rejects.toThrow('Terminated');
		expect(calls).not.toContain('upgrade');
		expect(calls.at(-1)).toBe('resume:false');
	});

});
