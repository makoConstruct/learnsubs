/** Deployment ordering, shared by local and CI releases. */
export type ReleaseTarget = 'web' | 'pipeline' | 'all';
export interface ReleaseSteps {
	credentials(target: ReleaseTarget): Promise<void>;
	functions(): Promise<void>;
	preflight(): Promise<void>;
	cleanup(): Promise<void>;
	pipeline(): Promise<void>;
	web(): Promise<void>;
	verify(): Promise<void>;
}
/** `cleanup` deletes old files for good, so it comes only after `preflight` has opened every entry's layers, which needs the
 * new `functions` live. A pipeline release leaves Convex, and the archive, as they are. */
export async function release(steps: ReleaseSteps, target: ReleaseTarget, signal?: AbortSignal) {
	signal?.throwIfAborted();
	await steps.credentials(target);
	if (target !== 'pipeline') {
		await steps.functions();
		await steps.preflight();
		signal?.throwIfAborted();
		await steps.cleanup();
	}
	signal?.throwIfAborted();
	if (target !== 'web') await steps.pipeline();
	signal?.throwIfAborted();
	if (target !== 'pipeline') {
		await steps.web();
		await steps.verify();
	}
}
