/** Deployment ordering, shared by local and CI releases. No paid migration steps. */
export type ReleaseTarget = 'web' | 'pipeline' | 'all';
export interface ReleaseSteps {
	guard(): Promise<void>;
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
/** With upgrades off nothing migrates the archive, and the code being deployed reads and advertises `version`: a site on
 * an unmigrated archive opens no entry, though its release looks green. So it needs the archive already there, known for
 * certain: a failed query refuses too. */
export async function requireMigrated(automaticUpgrades: boolean, minimumClientVersion: () => Promise<number>, version: number) {
	if (automaticUpgrades) return;
	let minimum: number;
	try { minimum = await minimumClientVersion(); }
	catch { throw new Error(`Could not read the archive's version with LEARNSUBS_AUTO_UPGRADE off; release blocked.`); }
	if (minimum < version) throw new Error(`The archive is not migrated to version ${version}; release blocked. Deploy with LEARNSUBS_AUTO_UPGRADE=true.`);
}
export async function release(steps: ReleaseSteps, requested: ReleaseTarget, signal?: AbortSignal, automaticUpgrades = true) {
	signal?.throwIfAborted();
	await steps.guard();
	// Additive backend goes first: old clients keep reading preserved v1 revisions.
	await steps.backend();
	// Only an explicitly enabled migration needs a coordinated first versioned release.
	const target = automaticUpgrades && !await steps.current() ? 'all' : requested;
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
