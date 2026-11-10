/** Deployment ordering, shared by local and CI releases. */
export type ReleaseTarget = 'web' | 'pipeline' | 'all';
export interface ReleaseSteps {
	credentials(target: ReleaseTarget): Promise<void>;
	functions(): Promise<void>;
	migrate(): Promise<void>;
	preflight(): Promise<void>;
	cleanup(): Promise<void>;
	pipeline(): Promise<void>;
	web(): Promise<void>;
	verify(): Promise<void>;
	prune(): Promise<void>;
}
/** `migrate` moves the archive to the format the new `functions` and site read, which needs those functions live.
 * `preflight` then opens every entry's layers as viewers will, and `cleanup` tidies the database after it. `prune`
 * deletes the stored objects the archive no longer names. It is the one step that can't be undone and the least urgent,
 * so it is the last: until the new site is verified live, what a failed release would need to go back is still stored,
 * and nothing that fails in between leaves the live site waiting on a deletion. A pipeline release leaves Convex, and
 * the archive, as they are. */
export async function release(steps: ReleaseSteps, target: ReleaseTarget, signal?: AbortSignal) {
	signal?.throwIfAborted();
	await steps.credentials(target);
	if (target !== 'pipeline') {
		await steps.functions();
		signal?.throwIfAborted();
		await steps.migrate();
		signal?.throwIfAborted();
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
		signal?.throwIfAborted();
		await steps.prune();
	}
}
