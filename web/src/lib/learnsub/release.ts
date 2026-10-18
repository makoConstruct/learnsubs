/** Deployment ordering, shared by local and CI releases. No paid migration steps. */
export type ReleaseTarget = 'web' | 'pipeline' | 'all';
export interface ReleaseSteps {
	backend(): Promise<void>;
	current(): Promise<boolean>;
	credentials(target: ReleaseTarget): Promise<void>;
	preflight(): Promise<void>;
	pause(): Promise<void>;
	drain(): Promise<void>;
	upgrade(): Promise<void>;
	pipeline(): Promise<void>;
	web(): Promise<void>;
	verify(): Promise<void>;
	resume(activate: boolean): Promise<void>;
}
export async function release(steps: ReleaseSteps, requested: ReleaseTarget, signal?: AbortSignal) {
	signal?.throwIfAborted();
	// Additive backend goes first: old clients keep reading preserved v1 revisions.
	await steps.backend();
	const target = await steps.current() ? requested : 'all';
	await steps.credentials(target);
	await steps.preflight();
	signal?.throwIfAborted();
	await steps.pause(); // A failure here must never release somebody else's lock.
	let activate = false;
	try {
		signal?.throwIfAborted();
		await steps.drain();
		signal?.throwIfAborted();
		await steps.upgrade();
		signal?.throwIfAborted();
		if (target !== 'web') await steps.pipeline();
		signal?.throwIfAborted();
		if (target !== 'pipeline') {
			await steps.web();
			await steps.verify();
			signal?.throwIfAborted();
			activate = true;
		}
	} finally {
		await steps.resume(activate);
	}
}
