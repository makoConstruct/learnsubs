import { setTimeout as sleep } from 'node:timers/promises';
import { ConvexHttpClient } from 'convex/browser';
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server';

// Convex hides admin auth from its public client typings. Keep the privileged adapter here.
export type AdminClient = {
	[K in 'query' | 'mutation' | 'action']: <F extends FunctionReference<K, 'internal'>>(fn: F, args: FunctionArgs<F>) => Promise<FunctionReturnType<F>>;
};
import { internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import type { UpgradeBackend } from '../src/lib/learnsub/upgrade-library';

export function admin() {
	const url = process.env.PUBLIC_CONVEX_URL, key = process.env.CONVEX_DEPLOY_KEY;
	if (!url || !key) throw new Error('Set PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY for the deployment to maintain.');
	const http = new ConvexHttpClient(url, { logger: false });
	// Internal functions are accessible only with deployment admin credentials.
	(http as unknown as { setAdminAuth(key: string): void }).setAdminAuth(key);
	const client = http as unknown as AdminClient;
	const backend: UpgradeBackend = {
		inventory: args => client.query(internal.upgrades.inventory, args),
		inspect: args => client.action(internal.upgrades.inspect, { ...args, entryId: args.entryId as Id<'entries'> }),
		layers: args => client.action(internal.upgrades.layers, { ...args, entryId: args.entryId as Id<'entries'> }),
		prepare: args => client.action(internal.upgrades.prepare, { ...args, entryId: args.entryId as Id<'entries'> }),
		commit: args => client.mutation(internal.upgrades.commit, { ...args, entryId: args.entryId as Id<'entries'> })
	};
	return { client, backend };
}
export async function waitIdle(client: AdminClient, timeoutSeconds = 900, signal?: AbortSignal) {
	const deadline = Date.now() + timeoutSeconds * 1000;
	for (;;) {
		signal?.throwIfAborted();
		const { active } = await client.query(internal.upgrades.releaseStatus, {});
		if (!active) { console.log('Generation jobs drained.'); return; }
		if (Date.now() >= deadline) throw new Error(`${active} generation job(s) still active; release blocked.`);
		console.log(`Waiting for ${active} generation job(s).`);
		await sleep(10_000, undefined, { signal });
	}
}
