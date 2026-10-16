import { httpRouter } from 'convex/server';
import { httpAction } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';

const http = httpRouter();

// Progress from the pipeline: {job_id, events: [...]} (see jobs.event), authorized by PIPELINE_SECRET.
http.route({
	path: '/pipeline',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		if (req.headers.get('authorization') !== `Bearer ${process.env.PIPELINE_SECRET}` || !process.env.PIPELINE_SECRET)
			return new Response('unauthorized', { status: 401 });
		const { job_id, events } = await req.json();
		await ctx.runMutation(internal.jobs.report, { jobId: job_id as Id<'jobs'>, events });
		return new Response(null, { status: 204 });
	})
});

// Signed upload URLs for the pipeline's results: {job_id, roles: ["learnsub"]} -> {role: {key, url}}.
http.route({
	path: '/pipeline/upload',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		if (req.headers.get('authorization') !== `Bearer ${process.env.PIPELINE_SECRET}` || !process.env.PIPELINE_SECRET)
			return new Response('unauthorized', { status: 401 });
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
