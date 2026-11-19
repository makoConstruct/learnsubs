import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { tokenFor } from './debug';

vi.mock('./r2', () => ({ r2: { getUrl: async (key: string) => `https://objects/${key}?get` } }));

// A local debugging run's grant to spend through the relay (debug.ts), against real validators and the spend cap.
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./debug.ts': () => import('./debug'), './settings.ts': () => import('./settings'),
	'./push.ts': () => import('./push'), './http.ts': () => import('./http')
};
const SECRET = 'pipeline-secret', SITE = 'https://deployment.convex.site', MINUTE = 60_000;

/** The token for one fixed payload, as debug.ts makes it and the relay (learnsubs/serve.py) checks it with hmac and
 * hashlib: `body` is the payload's UTF-8 in base64url without padding, `signature` HMAC-SHA256(secret, body) in hex. */
const TOKEN_VECTOR = {
	secret: 'relay-test-secret',
	payload: '{"g":"k57a3bq8m2xw9d4fh1c6t0vrys5n2e8p","e":1763200800000,"u":"https://deployment.convex.site"}',
	body: 'eyJnIjoiazU3YTNicThtMnh3OWQ0ZmgxYzZ0MHZyeXM1bjJlOHAiLCJlIjoxNzYzMjAwODAwMDAwLCJ1IjoiaHR0cHM6Ly9kZXBsb3ltZW50LmNvbnZleC5zaXRlIn0',
	signature: 'ca2986c59f9961bf37dc966705000b1badcf3d87d2c06062af55b67b4d488a23',
	token: 'eyJnIjoiazU3YTNicThtMnh3OWQ0ZmgxYzZ0MHZyeXM1bjJlOHAiLCJlIjoxNzYzMjAwODAwMDAwLCJ1IjoiaHR0cHM6Ly9kZXBsb3ltZW50LmNvbnZleC5zaXRlIn0.ca2986c59f9961bf37dc966705000b1badcf3d87d2c06062af55b67b4d488a23'
};

beforeEach(() => {
	vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-15T10:00:00Z'));
	vi.stubEnv('PIPELINE_SECRET', SECRET); vi.stubEnv('CONVEX_SITE_URL', SITE);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type T = TestConvex<typeof schema>;
const fromB64url = (s: string) => Buffer.from(s, 'base64url').toString('utf8');
const hmac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('hex');
const rows = <N extends 'spend' | 'spendMinutes' | 'spendDays' | 'debugGrants'>(t: T, table: N) => t.run((ctx) => ctx.db.query(table).collect());
const grantRow = async (t: T, id: string) => (await t.run((ctx) => ctx.db.get(id as Id<'debugGrants'>))) as Doc<'debugGrants'>;
const lockAll = (t: T) => t.run(async (ctx) => (await ctx.db.query('settings').first())?.lockAll ?? false);
/** A grant, and its id as the token carries it. */
async function granted(t: T, args: { capUsd?: number; minutes?: number } = {}) {
	const made = await t.action(internal.debug.grant, args);
	const [body] = made.token.split('.');
	return { ...made, id: JSON.parse(fromB64url(body)).g as string };
}

describe('the token', () => {
	it('matches the fixed vector the relay tests against', async () => {
		expect(Buffer.from(TOKEN_VECTOR.payload).toString('base64url')).toBe(TOKEN_VECTOR.body);
		expect(hmac(TOKEN_VECTOR.secret, TOKEN_VECTOR.body)).toBe(TOKEN_VECTOR.signature);
		expect(TOKEN_VECTOR.token).toBe(`${TOKEN_VECTOR.body}.${TOKEN_VECTOR.signature}`);
		const { g, e, u } = JSON.parse(TOKEN_VECTOR.payload);
		expect(await tokenFor(TOKEN_VECTOR.secret, { g, e, u })).toBe(TOKEN_VECTOR.token);
	});
});

describe('debug.grant', () => {
	it("makes a grant whose token verifies with the pipeline's secret and carries the site's URL", async () => {
		const t = convexTest(schema, modules);
		const { token, expires, capUsd, id } = await granted(t);
		expect(capUsd).toBe(5);
		expect(expires).toBe(Date.now() + 60 * MINUTE);
		const [body, signature] = token.split('.');
		expect(signature).toBe(hmac(SECRET, body));
		expect(fromB64url(body)).toBe(JSON.stringify({ g: id, e: expires, u: SITE }));
		expect(await grantRow(t, id)).toMatchObject({ capUsd: 5, usd: 0, expires });
	});

	it('takes a cap and a length up to their maxima', async () => {
		const t = convexTest(schema, modules);
		const { expires, capUsd } = await granted(t, { capUsd: 50, minutes: 240 });
		expect({ capUsd, expires }).toEqual({ capUsd: 50, expires: Date.now() + 240 * MINUTE });
		for (const args of [{ capUsd: 50.01 }, { capUsd: 0 }, { minutes: 241 }, { minutes: 0 }, { capUsd: Number.NaN }])
			await expect(t.action(internal.debug.grant, args)).rejects.toThrow();
		expect(await rows(t, 'debugGrants')).toHaveLength(1);
	});

	it("refuses without the pipeline's secret or the site's URL", async () => {
		const t = convexTest(schema, modules);
		vi.stubEnv('PIPELINE_SECRET', '');
		await expect(t.action(internal.debug.grant, {})).rejects.toThrow();
		vi.stubEnv('PIPELINE_SECRET', SECRET); vi.stubEnv('CONVEX_SITE_URL', '');
		await expect(t.action(internal.debug.grant, {})).rejects.toThrow();
	});
});

describe('debug.spend', () => {
	it('records spend with no job, counts it towards the hourly cap and adds it to the grant', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.25 })).toEqual({ go: true, usd: 0.25, capUsd: 5 });
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'transcribe', usd: 0.5 })).toEqual({ go: true, usd: 0.75, capUsd: 5 });
		expect((await rows(t, 'spend')).map(({ jobId, kind, usd, generated }) => ({ jobId, kind, usd, generated }))).toEqual([
			{ jobId: undefined, kind: 'gloss', usd: 0.25, generated: false },
			{ jobId: undefined, kind: 'transcribe', usd: 0.5, generated: false }
		]);
		expect((await rows(t, 'spendMinutes')).map((r) => r.usd)).toEqual([0.75]);
		expect((await grantRow(t, id)).usd).toBe(0.75);
	});

	it('with no spend only checks', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'check', usd: 0 })).toEqual({ go: true, usd: 0, capUsd: 5 });
		expect(await rows(t, 'spend')).toEqual([]);
		expect(await rows(t, 'spendMinutes')).toEqual([]);
	});

	it('stops at the cap', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t, { capUsd: 1 });
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.6 })).go).toBe(true);
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.4 })).toEqual({ go: false, usd: 1, capUsd: 1 });
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'check', usd: 0 })).go).toBe(false);
	});

	it('stops once the grant has expired, still recording what was spent', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t, { minutes: 10 });
		vi.advanceTimersByTime(10 * MINUTE);
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.1 })).toEqual({ go: false, usd: 0.1, capUsd: 5 });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.1]);
	});

	it('stops while everything is locked, and its spend can lock it', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], spendCapUsd: 1 }));
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.5 })).go).toBe(true);
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.5 })).go).toBe(false);
		expect(await lockAll(t)).toBe(true);
		await t.run(async (ctx) => ctx.db.patch((await ctx.db.query('settings').first())!._id, { lockAll: false }));
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'check', usd: 0 })).go).toBe(true);
		await t.run(async (ctx) => ctx.db.patch((await ctx.db.query('settings').first())!._id, { lockAll: true }));
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'check', usd: 0 })).go).toBe(false);
	});

	it('locks a grant without recording spend: no spend row, no minute, no checkSpend', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], spendCapUsd: 1 }));
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.25 })).toEqual({ go: true, usd: 0.25, capUsd: 5 });
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'influence', usd: 0, lock: true })).toEqual({ go: false, usd: 0.25, capUsd: 5 });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.25]);
		expect((await rows(t, 'spendMinutes')).map((r) => r.usd)).toEqual([0.25]);
		expect(await grantRow(t, id)).toMatchObject({ usd: 0.25, locked: true });
		expect(await lockAll(t)).toBe(false);
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'check', usd: 0 })).go).toBe(false);
		await expect(t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.1, lock: true })).rejects.toThrow();
		const other = await granted(t);
		await t.mutation(internal.debug.spend, { grantId: other.id, kind: 'gloss', usd: 0, lock: true });
		expect(await rows(t, 'spend')).toHaveLength(1);
		expect(await rows(t, 'spendMinutes')).toHaveLength(1);
	});

	it("refuses a transcription while transcription is locked, as jobs are refused", async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: true, notifyOnUse: false, milestoneAt: [] }));
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'transcribe', usd: 0 })).go).toBe(false);
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0 })).go).toBe(true);
		await t.run(async (ctx) => ctx.db.patch((await ctx.db.query('settings').first())!._id, { lockTranscribe: false }));
		expect((await t.mutation(internal.debug.spend, { grantId: id, kind: 'transcribe', usd: 0 })).go).toBe(true);
	});

	it("stops for a grant that isn't there, still recording what was spent", async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		await t.run((ctx) => ctx.db.delete(id as Id<'debugGrants'>));
		expect(await t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd: 0.1 })).toEqual({ go: false, usd: 0, capUsd: 0 });
		expect(await t.mutation(internal.debug.spend, { grantId: 'not-an-id', kind: 'check', usd: 0 })).toEqual({ go: false, usd: 0, capUsd: 0 });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.1]);
	});

	it('refuses an amount that is negative or not a number', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		for (const usd of [-0.1, Number.NaN, Number.POSITIVE_INFINITY])
			await expect(t.mutation(internal.debug.spend, { grantId: id, kind: 'gloss', usd })).rejects.toThrow();
		expect(await rows(t, 'spend')).toEqual([]);
	});
});

describe('debug.allowed', () => {
	it('answers as a check does', async () => {
		const t = convexTest(schema, modules);
		const both = async (grantId: string) => {
			const asked = await t.query(internal.debug.allowed, { grantId, kind: 'gloss' });
			expect(asked).toEqual(await t.mutation(internal.debug.spend, { grantId, kind: 'gloss', usd: 0 }));
			return asked;
		};
		const fresh = await granted(t);
		expect(await both(fresh.id)).toEqual({ go: true, usd: 0, capUsd: 5 });
		const spentOut = await granted(t, { capUsd: 1 });
		await t.mutation(internal.debug.spend, { grantId: spentOut.id, kind: 'gloss', usd: 1 });
		expect(await both(spentOut.id)).toEqual({ go: false, usd: 1, capUsd: 1 });
		expect(await both('not-an-id')).toEqual({ go: false, usd: 0, capUsd: 0 });
		const expiring = await granted(t, { minutes: 10 });
		vi.advanceTimersByTime(10 * MINUTE);
		expect(await both(expiring.id)).toEqual({ go: false, usd: 0, capUsd: 5 });
		const live = await granted(t);
		await t.run(async (ctx) => {
			const s = await ctx.db.query('settings').first();
			if (s) await ctx.db.patch(s._id, { lockAll: true });
			else await ctx.db.insert('settings', { lockAll: true, lockTranscribe: false, notifyOnUse: false, milestoneAt: [] });
		});
		expect(await lockAll(t)).toBe(true);
		expect(await both(live.id)).toEqual({ go: false, usd: 0, capUsd: 5 });
	});
});

describe('the /pipeline/debug endpoint', () => {
	const post = (t: T, body: unknown, secret = SECRET) =>
		t.fetch('/pipeline/debug', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
	it("answers spend's result to the pipeline's secret only", async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		expect((await post(t, { grant: id, kind: 'gloss', usd: 0.2 }, 'pipeline-secreT')).status).toBe(401);
		expect(await rows(t, 'spend')).toEqual([]);
		for (const bad of [{ kind: 'gloss', usd: 0.2 }, { grant: id, usd: 0.2 }, { grant: id, kind: 'gloss', usd: -1 }, { grant: id, kind: 'gloss', usd: '0.2' }])
			expect((await post(t, bad)).status).toBe(400);
		const answer = await post(t, { grant: id, kind: 'gloss', usd: 0.2 });
		expect(answer.status).toBe(200);
		expect(await answer.json()).toEqual({ go: true, usd: 0.2, capUsd: 5 });
	});

	it('a check through the route writes nothing', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		const before = await grantRow(t, id);
		const answer = await post(t, { grant: id, kind: 'gloss', usd: 0 });
		expect(answer.status).toBe(200);
		expect(await answer.json()).toEqual({ go: true, usd: 0, capUsd: 5 });
		expect(await rows(t, 'spend')).toEqual([]);
		expect(await rows(t, 'spendMinutes')).toEqual([]);
		expect(await rows(t, 'spendDays')).toEqual([]);
		expect(await grantRow(t, id)).toEqual(before);
	});

	it('passes a lock through, with no spend only', async () => {
		const t = convexTest(schema, modules);
		const { id } = await granted(t);
		for (const bad of [{ grant: id, kind: 'gloss', usd: 0, lock: 'yes' }, { grant: id, kind: 'gloss', usd: 0.2, lock: true }])
			expect((await post(t, bad)).status).toBe(400);
		const locked = await post(t, { grant: id, kind: 'gloss', usd: 0, lock: true });
		expect(await locked.json()).toEqual({ go: false, usd: 0, capUsd: 5 });
		expect((await grantRow(t, id)).locked).toBe(true);
		expect(await rows(t, 'spend')).toEqual([]);
	});
});

describe('debug.relayUrl', () => {
	it("is DEBUG_RELAY_URL, else the pipeline's URL with -relay for -web, else null", async () => {
		const t = convexTest(schema, modules);
		const url = () => t.query(internal.debug.relayUrl, {});
		vi.stubEnv('DEBUG_RELAY_URL', ''); vi.stubEnv('PIPELINE_URL', '');
		expect(await url()).toBeNull();
		vi.stubEnv('PIPELINE_URL', 'https://ws--learnsubs-pipeline-web.modal.run');
		expect(await url()).toBe('https://ws--learnsubs-pipeline-relay.modal.run');
		vi.stubEnv('PIPELINE_URL', 'https://ws--learnsubs-pipeline-web.modal.run/');
		expect(await url()).toBe('https://ws--learnsubs-pipeline-relay.modal.run');
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid');
		expect(await url()).toBeNull();
		vi.stubEnv('DEBUG_RELAY_URL', 'https://relay.invalid');
		expect(await url()).toBe('https://relay.invalid');
	});
});

describe('a job\'s debug artefact', () => {
	it('is signed for reading by the job\'s ID, with what the job was', async () => {
		const t = convexTest(schema, modules);
		const { jobId, other } = await t.run(async (ctx) => {
			const entryId = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', minutes: 9 });
			const jobId = await ctx.db.insert('jobs', { fp: 'fp1-a', size: 1, lang: 'ja', target: 'en', title: 'Film', minutes: 9, status: 'done', kind: 'entry',
				stages: [], inputs: [], audioTrack: 1, entryId, finishedAt: 5 });
			await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'o', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 1, jobId });
			const other = await ctx.db.insert('jobs', { fp: 'fp1-b', size: 1, lang: 'ko', title: 'Other', minutes: 9, status: 'failed', kind: 'entry', stages: [], inputs: [], error: 'no speech' });
			return { jobId, other };
		});
		const got = await t.query(internal.debug.artefact, { jobId });
		expect(got.url).toContain(`learnsubs/jobs/${jobId}/debug.lse`);
		expect(got.job).toMatchObject({ id: jobId, status: 'done', kind: 'entry', lang: 'ja', target: 'en', audioTrack: 1, title: 'Film', sourceKind: 'transcript' });
		expect((await t.query(internal.debug.artefact, { jobId: other })).job).toMatchObject({ status: 'failed', error: 'no speech' });
		await expect(t.query(internal.debug.artefact, { jobId: 'nothing' })).rejects.toThrow(/no such job/);
		expect((await t.query(internal.debug.jobs, {})).map((j) => j.id)).toEqual([other, jobId]);
		expect((await t.query(internal.debug.jobs, { limit: 1 })).map((j) => j.id)).toEqual([other]);
	});
});
