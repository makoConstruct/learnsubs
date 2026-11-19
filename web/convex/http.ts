import { httpRouter } from 'convex/server';
import { httpAction } from './_generated/server';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { sameSecret } from './settings';
import { auth, normal } from './auth';
import { credit, signedByStripe } from './stripe';

const http = httpRouter();
auth.addHttpRoutes(http);
const fromPipeline = (req: Request) =>
	!!process.env.PIPELINE_SECRET && sameSecret(req.headers.get('authorization') ?? '', `Bearer ${process.env.PIPELINE_SECRET}`);

// A sign-in link for {email, ip, locale, wait?}, from the site's Worker (src/worker.ts), which knows the caller's IP;
// authorized by EMAIL_LINK_SECRET. `wait` is the asking browser's secret (signins.ts). 204 when the link is on its way,
// 429 when that IP has asked too many today.
http.route({
	path: '/auth/email-link',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		const secret = process.env.EMAIL_LINK_SECRET;
		if (!secret || !sameSecret(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return new Response('unauthorized', { status: 401 });
		const { email: given, ip, locale, wait } = await req.json().catch(() => ({}));
		const email = normal(given);
		if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof ip !== 'string' || !ip || typeof locale !== 'string' || locale.length > 35
			|| (wait !== undefined && !(typeof wait === 'string' && /^[0-9a-f]{64}$/.test(wait))))
			return new Response('bad request', { status: 400 });
		if (!(await ctx.runMutation(internal.signins.ask, { email, ip, locale, wait }))) return new Response('too many', { status: 429 });
		await ctx.runAction(api.auth.signIn, { provider: 'email', params: { email, redirectTo: '/you' } });
		return new Response(null, { status: 204 });
	})
});

// Stripe's events, signed with STRIPE_WEBHOOK_SECRET: a PaymentIntent of ours that succeeded is credited (stripe.ts),
// once, however else it's seen. Other events, and other payments on the account, are acknowledged and ignored.
http.route({
	path: '/stripe',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		const secret = process.env.STRIPE_WEBHOOK_SECRET, body = await req.text();
		if (!secret || !(await signedByStripe(body, req.headers.get('stripe-signature') ?? '', secret))) return new Response('unauthorized', { status: 401 });
		const event = JSON.parse(body);
		if (event.type === 'payment_intent.succeeded') await credit(ctx, event.data.object);
		return new Response(null, { status: 204 });
	})
});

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

// Signed upload URLs for the pipeline's results: {job_id, roles: ["source", "gloss"]} -> {role: {key, url}}.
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

// What a job has published, which a rerun builds on: {job_id} -> {source: signed URL or null, translations: [kinds]}
// (jobs.published). 409 for a job that isn't queued or running: the pipeline (report.py) takes it as no answer and
// stops, before any paid work.
http.route({
	path: '/pipeline/resume',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		if (!fromPipeline(req)) return new Response('unauthorized', { status: 401 });
		const { job_id } = await req.json().catch(() => ({}));
		if (typeof job_id !== 'string') return new Response('bad request', { status: 400 });
		const published = await ctx.runQuery(internal.jobs.published, { jobId: job_id as Id<'jobs'> });
		return published ? Response.json(published) : new Response('the job is not running', { status: 409 });
	})
});

// The relay's report of a debugging run's spend: {grant: the grant's id, kind, usd, lock?} -> debug.spend's {go, usd, capUsd}.
// A check (usd 0, no lock) is debug.allowed's answer, which writes nothing.
http.route({
	path: '/pipeline/debug',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		if (!fromPipeline(req)) return new Response('unauthorized', { status: 401 });
		const { grant, kind, usd, lock } = await req.json().catch(() => ({}));
		if (typeof grant !== 'string' || typeof kind !== 'string' || typeof usd !== 'number' || !(Number.isFinite(usd) && usd >= 0)
			|| (lock !== undefined && typeof lock !== 'boolean') || (lock && usd > 0))
			return new Response('bad request', { status: 400 });
		if (usd === 0 && !lock) return Response.json(await ctx.runQuery(internal.debug.allowed, { grantId: grant, kind }));
		return Response.json(await ctx.runMutation(internal.debug.spend, { grantId: grant, kind, usd, ...(lock === undefined ? {} : { lock }) }));
	})
});

// A cowatching peer closing its tab: navigator.sendBeacon('/cowatch/leave', JSON {peer, secret, joined}).
http.route({
	path: '/cowatch/leave',
	method: 'POST',
	handler: httpAction(async (ctx, req) => {
		const { peer, secret, joined } = JSON.parse(await req.text());
		if (typeof peer === 'string' && typeof secret === 'string' && typeof joined === 'number')
			await ctx.runMutation(internal.cowatch.leaveBeacon, { peer: peer as Id<'cowatchPeers'>, secret, joined }).catch(() => {});
		return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
	})
});

export default http;
