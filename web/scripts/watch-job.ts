// Follows what a generation job writes, live: its row's fields, stages, log, spend, runs, and the entry it makes. Every
// change is a line. It works on the local backend, or on the deployment named by PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY.
//   npm run watch-job                  the newest job, and each newer one as it's made
//   npm run watch-job -- <jobId>       that job, until it's done or failed
//   npm run watch-job:prod [-- jobId]  on prod, with ../env's deploy key
import { readFileSync } from 'node:fs';
import { ConvexClient } from 'convex/browser';
import type { FunctionReference } from 'convex/server';
import { internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { changes, merge, stale, type Watched } from './watch-job-lib';

function deployment() {
	const url = process.env.PUBLIC_CONVEX_URL, key = process.env.CONVEX_DEPLOY_KEY;
	if (url && key) return { url, key };
	const { ports, adminKey } = JSON.parse(readFileSync('.convex/local/default/config.json', 'utf8'));
	return { url: `http://127.0.0.1:${ports.cloud}`, key: adminKey as string };
}

const { url, key } = deployment(), jobId = process.argv[2] as Id<'jobs'> | undefined;
const client = new ConvexClient(url);
// Internal functions are accessible only with deployment admin credentials; Convex hides this from its typings.
(client.client as unknown as { setAdminAuth(key: string): void }).setAdminAuth(key);
const started = Date.now();
const watch = internal.jobs.watch as unknown as FunctionReference<'query'>;
// The job as shown so far. The subscription reads only the log and spend rows created after its cursors, so each time
// they move it starts again from the new ones, and a newer job read past the last job's cursors is read again whole.
let last: Watched | null = null, stop = () => {};
console.log(`watching ${jobId ?? 'the newest job'} on ${url}`);
function follow() {
	stop();
	const after = { logAfter: last?.logAfter ?? 0, spendAfter: last?.spendAfter ?? 0 };
	let live = true;
	const unsubscribe = client.onUpdate(watch, { ...(jobId && { jobId }), ...after }, (now: Watched | null) => {
		if (!live) return;
		if (!now) return void console.log('no such job yet');
		if (stale(last, now)) { last = null; return follow(); }
		const merged = merge(last, now), at = `+${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`;
		for (const line of changes(last, merged)) console.log(at, line);
		last = merged;
		if (jobId && (merged.job.status === 'done' || merged.job.status === 'failed')) return void client.close().then(() => process.exit(0));
		if (merged.logAfter !== after.logAfter || merged.spendAfter !== after.spendAfter) follow();
	}, (err: Error) => { console.error(err.message); process.exit(1); });
	stop = () => { live = false; unsubscribe(); };
}
follow();
