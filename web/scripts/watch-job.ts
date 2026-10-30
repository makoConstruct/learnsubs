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
import { changes, type Watched } from './watch-job-lib';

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
let last: Watched | null = null;
console.log(`watching ${jobId ?? 'the newest job'} on ${url}`);
client.onUpdate(internal.jobs.watch as unknown as FunctionReference<'query'>, jobId ? { jobId } : {}, (now: Watched | null) => {
	if (!now) return void console.log('no such job yet');
	const at = `+${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`;
	for (const line of changes(last, now)) console.log(at, line);
	last = now;
	if (jobId && (now.job.status === 'done' || now.job.status === 'failed')) void client.close().then(() => process.exit(0));
}, (err: Error) => { console.error(err.message); process.exit(1); });
