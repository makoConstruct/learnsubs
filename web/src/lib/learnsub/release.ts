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
export async function release(steps: ReleaseSteps, requested: ReleaseTarget, signal?: AbortSignal, automaticUpgrades = true) {
	signal?.throwIfAborted();
	// Additive backend goes first: old clients keep reading preserved v1 revisions.
	await steps.backend();
	// Without admin queries we cannot determine whether the versioned pipeline is
	// deployed yet. Publish both compatible writers/readers without activating a new minimum.
	const target = !automaticUpgrades || !await steps.current() ? 'all' : requested;
	await steps.credentials(target);
	if (automaticUpgrades) await steps.preflight();
	signal?.throwIfAborted();
	if (automaticUpgrades) await steps.pause(); // A failure here must never release somebody else's lock.
	let activate = false;
	try {
		signal?.throwIfAborted();
		if (automaticUpgrades) await steps.drain();
		signal?.throwIfAborted();
		if (automaticUpgrades) await steps.upgrade();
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
		if (automaticUpgrades) await steps.resume(activate);
	}
}
