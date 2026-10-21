import { httpRouter } from 'convex/server';
import { httpAction } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { sameSecret } from './settings';
import { auth } from './auth';

const http = httpRouter();
auth.addHttpRoutes(http);
const fromPipeline = (req: Request) =>
	!!process.env.PIPELINE_SECRET && sameSecret(req.headers.get('authorization') ?? '', `Bearer ${process.env.PIPELINE_SECRET}`);

// Progress from the pipeline: {job_id, run, seq, events: [...]} (see jobs.event), authorized by PIPELINE_SECRET. `run`
// is random per worker invocation and `seq` counts its batches from 1, so a retried batch applies once. Bodies without
// them (older pipelines) apply as they come.
http.route({
	path: '/pipeline',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		if (!fromPipeline(req)) return new Response('unauthorized', { status: 401 });
		const { job_id, run, seq, events } = await req.json().catch(() => ({}));
		const batch = run === undefined && seq === undefined ? {}
			: typeof run === 'string' && /^[0-9a-f]{1,64}$/.test(run) && Number.isSafeInteger(seq) && seq > 0 ? { run, seq: seq as number } : null;
		if (!batch || typeof job_id !== 'string' || !Array.isArray(events)) return new Response('bad batch', { status: 400 });
		await ctx.runMutation(internal.jobs.report, { jobId: job_id as Id<'jobs'>, ...batch, events });
		return new Response(null, { status: 204 });
	})
});

// Signed upload URLs for the pipeline's results: {job_id, roles: ["learnsub"]} -> {role: {key, url}}.
http.route({
	path: '/pipeline/upload',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		if (!fromPipeline(req)) return new Response('unauthorized', { status: 401 });
		const { job_id, roles } = await req.json();
		const urls = await ctx.runMutation(internal.jobs.outputUploadUrls, { jobId: job_id as Id<'jobs'>, roles });
		return Response.json(urls);
	})
});

// A cowatching peer closing its tab: navigator.sendBeacon('/cowatch/leave', JSON {peer, secret}).
http.route({
	path: '/cowatch/leave',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		const { peer, secret } = JSON.parse(await req.text());
		if (typeof peer === 'string' && typeof secret === 'string')
			await ctx.runMutation(internal.cowatch.leaveBeacon, { peer: peer as Id<'cowatchPeers'>, secret }).catch(() => {});
		return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
	})
});

export default http;
