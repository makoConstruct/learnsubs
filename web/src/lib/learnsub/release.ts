/** Deployment ordering, shared by local and CI releases. */
export type ReleaseTarget = 'web' | 'pipeline' | 'all';
export interface ReleaseSteps {
	backend(): Promise<void>;
	credentials(target: ReleaseTarget): Promise<void>;
	preflight(): Promise<void>;
	pipeline(): Promise<void>;
	web(): Promise<void>;
	verify(): Promise<void>;
}
export async function release(steps: ReleaseSteps, target: ReleaseTarget, signal?: AbortSignal) {
	signal?.throwIfAborted();
	await steps.backend();
	await steps.credentials(target);
	if (target !== 'pipeline') await steps.preflight();
	signal?.throwIfAborted();
	if (target !== 'web') await steps.pipeline();
	signal?.throwIfAborted();
	if (target !== 'pipeline') {
		await steps.web();
		await steps.verify();
	}
}
