import { getAuthUserId } from '@convex-dev/auth/server';
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import { userError } from './errors';
import type { Doc, Id } from './_generated/dataModel';
import { KEEP_MS, KEY_TAKEN } from './cowatchRules';
import { MAX_RELAYS, type IceServer } from './cowatchIce';
import { isPair, signingKeyOf, type SigningKey } from './cowatchKey';
import { caller, proof, type Person } from './people';
import { isKey, Packer, roomHash, sign, type Key } from '../src/lib/cowatch/room/wire';

// Cowatching: see src/lib/cowatch/. Each peer's secret is made in its browser and never leaves these functions;
// the room's token, in its URL, is what lets someone join. Everything else about a session goes between its browsers
// (room/links.ts): here is only what it takes to get connected.

const secret = v.string();
const auth = { peer: v.id('cowatchPeers'), secret };

function checkSecret(s: string) {
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(s)) throw new ConvexError('bad secret');
}
/** A peer's secret, compared in constant time. */
export function sameSecret(a: string, b: string) {
	let d = a.length ^ b.length;
	for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
	return d === 0;
}
const MAX_PEERS = 500; // rows in a session, including people who left (rejoin takes theirs back)
// Signals waiting for a peer from one other, and how long each is kept: the recipient takes them as they come, and
// saying so would be a call. Each is deleted WAITING_MS after it came (expireSignal).
const MAX_WAITING = 32, WAITING_MS = 60_000;
const MAX_INBOX = 200; // signals a peer reads at once
const DOOR_MS = 12.5 * 60_000, DOOR_SIZE = 16; // the door list: rows seen this recently, and how many it gives

async function me(ctx: QueryCtx, peer: Id<'cowatchPeers'>, s: string) {
	const p = await ctx.db.get(peer);
	if (!p || !sameSecret(p.secret, s)) throw userError('cowatch.notInSession');
	const room = await ctx.db.get(p.room);
	if (!room) throw userError('cowatch.sessionGone');
	return { p, room };
}

const byToken = (ctx: QueryCtx, token: string) =>
	ctx.db.query('cowatchRooms').withIndex('by_token', (q) => q.eq('token', token)).unique();

function checkKey(k: string) {
	if (!isKey(k)) throw new ConvexError('bad key');
}
let checked: { raw?: string; jwk: SigningKey; pair?: boolean } | null = null;
/** The deployment's signing key (cowatchKey.ts), its shape checked once; `pair`: that its halves match too, where it
 * can sign (an action). */
async function signingKey(pair = false) {
	const raw = process.env.COWATCH_SIGNING_JWK;
	if (!checked || checked.raw !== raw) {
		try { checked = { raw, jwk: signingKeyOf(raw) }; }
		catch (e) { throw new ConvexError((e as Error).message); }
	}
	if (pair && (checked.pair ??= await isPair(checked.jwk)) === false) throw new ConvexError('COWATCH_SIGNING_JWK: x is not the public key of d');
	return checked.jwk;
}
const rowWithKey = (ctx: QueryCtx, room: Id<'cowatchRooms'>, key: Key) =>
	ctx.db.query('cowatchPeers').withIndex('by_room_key', (q) => q.eq('room', room).eq('key', key)).first();
/** Rows in `room` seen since `since`, newest first. */
const seenSince = (ctx: QueryCtx, room: Id<'cowatchRooms'>, since: number) =>
	ctx.db.query('cowatchPeers').withIndex('by_room_seen', (q) => q.eq('room', room).gt('seen', since)).order('desc');
/** Who to try, for the peer with key `me`: those seen recently, newest first. */
async function doorList(ctx: QueryCtx, room: Id<'cowatchRooms'>, me: Key, now: number) {
	const rows = await seenSince(ctx, room, now - DOOR_MS).take(DOOR_SIZE + 1);
	return rows.flatMap((p) => (p.key !== me ? [p.key] : [])).slice(0, DOOR_SIZE);
}

/** What the starter `by` gave `of` control with, before, and hasn't taken back. */
const trust = (ctx: QueryCtx, by: Person, of: Person) => ctx.db.query('cowatchTrusted').withIndex('by_pair', (q) => q.eq('by', by).eq('of', of)).unique();
/** The room's starter gave `user` control before and didn't take it back (or is them, in another browser). */
async function trusted(ctx: QueryCtx, room: Doc<'cowatchRooms'>, user: Person | null) {
	if (!user || !room.starter) return false;
	return user === room.starter || !!(await trust(ctx, room.starter, user));
}

/** Whether Convex vouches for this row as a controller: `attest` signs for it. */
const vouched = async (ctx: QueryCtx, room: Doc<'cowatchRooms'>, p: Doc<'cowatchPeers'>, user: Person | null) => !!p.started || (await trusted(ctx, room, user));

/** Start a session; its starter is its first controller, and says whether everyone controls (`everyone`, from their
 * account). */
export const create = mutation({
	args: { token: secret, key: v.string(), peerSecret: secret, as: proof },
	handler: async (ctx, a) => {
		const { x: root } = await signingKey();
		checkSecret(a.token);
		checkSecret(a.peerSecret);
		checkKey(a.key);
		// Someone with a room's link could otherwise make its token ambiguous, and break it for everyone.
		if (await byToken(ctx, a.token)) throw userError('cowatch.sessionExists');
		const now = Date.now();
		const user = await caller(ctx, a.token, a.as), account = user && ctx.db.normalizeId('users', user);
		const everyone = !!account && !!(await ctx.db.get(account))?.cowatchEveryone;
		const room = await ctx.db.insert('cowatchRooms', { token: a.token, used: now, ...(user && { starter: user }) });
		const peer = await ctx.db.insert('cowatchPeers', { room, key: a.key, secret: a.peerSecret, seen: now, joined: now, started: true, ...(user && { user }) });
		return { peer, joined: now, root, control: true, everyone, starter: !!user, door: [] as Key[] };
	}
});

export const join = mutation({
	args: { token: v.string(), key: v.string(), peerSecret: secret, as: proof },
	handler: async (ctx, a) => {
		const { x: root } = await signingKey();
		checkSecret(a.peerSecret);
		checkKey(a.key);
		const room = await byToken(ctx, a.token);
		if (!room) throw userError('cowatch.noSession');
		if ((await ctx.db.query('cowatchPeers').withIndex('by_room_key', (q) => q.eq('room', room._id)).take(MAX_PEERS)).length >= MAX_PEERS)
			throw userError('cowatch.sessionFull');
		// Keys are no secret here: taking a row by its key would take its place. Even one that left comes back with its secret.
		if (await rowWithKey(ctx, room._id, a.key)) throw new ConvexError(KEY_TAKEN);
		const now = Date.now(), user = await caller(ctx, a.token, a.as);
		const peer = await ctx.db.insert('cowatchPeers', { room: room._id, key: a.key, secret: a.peerSecret, seen: now, joined: now, ...(user && { user }) });
		await ctx.db.patch(room._id, { used: now });
		return { peer, joined: now, root, control: await trusted(ctx, room, user), starter: !!user && user === room.starter, door: await doorList(ctx, room._id, a.key, now) };
	}
});

/** Back after a reload, as the same person, on `key` (a browser that lost its old one has a new one), and still bringing
 * a relay if they were (`relay`). False if this browser's row is gone or another row has the key. Whether another of
 * the browser's tabs is using the row is for the browser to tell (room/store.ts holdTab). */
export const rejoin = mutation({
	args: { ...auth, key: v.string(), token: v.string(), as: proof },
	handler: async (ctx, { peer, secret, key, token, as }) => {
		const { x: root } = await signingKey();
		checkKey(key);
		const p = await ctx.db.get(peer);
		const room = await byToken(ctx, token);
		if (!p || !sameSecret(p.secret, secret) || p.room !== room?._id) return false;
		const holder = await rowWithKey(ctx, room._id, key);
		if (holder && holder._id !== peer) return false;
		const now = Date.now(), user = await caller(ctx, token, as);
		await ctx.db.patch(peer, { key, seen: now, joined: now, user: user ?? undefined });
		await ctx.db.patch(room._id, { used: now });
		return { peer, joined: now, root, control: await vouched(ctx, room, p, user), starter: !!user && user === room.starter, relay: !!p.relay,
			door: await doorList(ctx, room._id, key, now) };
	}
});

/** A door holder keeps its place on the door list, and hears who else is on it. */
export const door = mutation({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p } = await me(ctx, peer, secret);
		const now = Date.now();
		await ctx.db.patch(peer, { seen: now });
		return doorList(ctx, p.room, p.key, now);
	}
});

/** The row's key, if it's in the room `token` names and Convex vouches for it. */
export const vouchedKey = internalQuery({
	args: { ...auth, token: v.string(), as: proof },
	handler: async (ctx, { peer, secret, token, as }): Promise<Key | null> => {
		const { p, room } = await me(ctx, peer, secret);
		if (room.token !== token) return null;
		return (await vouched(ctx, room, p, await caller(ctx, token, as))) ? p.key : null;
	}
});

/** A grant of control for this peer's key in this room, signed with the deployment's key, packed and in base64; null if
 * Convex doesn't vouch for them. An action, since mutations can't sign. */
export const attest = action({
	args: { ...auth, token: v.string(), as: proof },
	handler: async (ctx, { peer, secret, token, as }): Promise<string | null> => {
		const subject = await ctx.runQuery(internal.cowatch.vouchedKey, { peer, secret, token, as });
		if (!subject) return null;
		const jwk = await signingKey(true), at = Date.now();
		const signer = await crypto.subtle.importKey('jwk', jwk, 'Ed25519', false, ['sign']);
		const grant = await sign(await roomHash(token), signer, { author: jwk.x, seq: at, at, body: { kind: 'grant', subject, on: true } });
		return btoa(String.fromCharCode(...new Packer().pack(grant)));
	}
});

/** Whether there's a session at this link. */
export const exists = query({
	args: { token: v.string() },
	handler: async (ctx, { token }) => !!(await byToken(ctx, token))
});

/** The server's clock, for the browser to estimate its offset from it. */
export const clock = mutation({ args: {}, handler: () => Date.now() });

/** A peer's tab closed: it's off the door list, and its row stays, so it's the same person if it comes back. `joined`:
 * from the page that joined then, as a beacon may arrive after the reloaded page's rejoin. */
async function leave(ctx: MutationCtx, peer: Id<'cowatchPeers'>, secret: string, joined?: number) {
	const p = await ctx.db.get(peer);
	if (!p || !sameSecret(p.secret, secret) || (joined !== undefined && joined !== p.joined)) return;
	await ctx.db.patch(peer, { seen: 0 });
	for (const s of await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', peer)).take(MAX_INBOX)) await ctx.db.delete(s._id);
	if (await ctx.db.get(p.room)) await ctx.db.patch(p.room, { used: Date.now() });
}
export const leaveNow = mutation({ args: auth, handler: (ctx, { peer, secret }) => leave(ctx, peer, secret) });
/** From navigator.sendBeacon as the page closes (http.ts). */
export const leaveBeacon = internalMutation({ args: { ...auth, joined: v.number() }, handler: (ctx, { peer, secret, joined }) => leave(ctx, peer, secret, joined) });

/** The room's starter keeps whom they gave control to, or took it from, for their later sessions (`trusted`). Anyone
 * else's say isn't kept. Control itself is the room's state (src/lib/cowatch/room/state.ts). */
export const saveTrust = mutation({
	args: { ...auth, target: v.string(), control: v.boolean(), as: proof },
	handler: async (ctx, { peer, secret, target, control, as }) => {
		const { p, room } = await me(ctx, peer, secret);
		const by = room.starter, of = (await rowWithKey(ctx, p.room, target))?.user;
		if (!by || !of || of === by || (await caller(ctx, room.token, as)) !== by) return;
		const had = await trust(ctx, by, of);
		if (control && !had) await ctx.db.insert('cowatchTrusted', { by, of });
		if (!control && had) await ctx.db.delete(had._id);
	}
});

/** The room's starter, signed in, starts their later sessions with everyone in control, or not, as they last left it. */
export const saveEveryone = mutation({
	args: { ...auth, on: v.boolean() },
	handler: async (ctx, { peer, secret, on }) => {
		const { room } = await me(ctx, peer, secret);
		const user = await getAuthUserId(ctx);
		if (user && user === room.starter) await ctx.db.patch(user, { cowatchEveryone: on || undefined });
	}
});

/** Someone signed in with a relay saved on their account brings it to the session, or stops. Convex doesn't know who has
 * control: the page offers it only to controllers, and stops when they lose it. Nobody can bring another's relay. */
export const bring = mutation({
	args: { ...auth, on: v.boolean() },
	handler: async (ctx, { peer, secret, on }) => {
		await me(ctx, peer, secret);
		if (!on) return await ctx.db.patch(peer, { relay: undefined });
		const userId = await getAuthUserId(ctx);
		const user = userId && (await ctx.db.get(userId));
		if (!user) throw userError('relay.signedOut');
		if (!user.relay) throw userError('relay.none');
		await ctx.db.patch(peer, { relay: user._id });
	}
});

/** For someone in the session: the relays brought by those seen within DOOR_MS (bringers keep their rows that fresh),
 * read from their accounts now, identical ones once, at most MAX_RELAYS, in the order their bringers joined. */
export const relays = query({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p } = await me(ctx, peer, secret);
		if (!p.seen) throw userError('cowatch.notInSession');
		const recent = await seenSince(ctx, p.room, Date.now() - DOOR_MS).take(MAX_PEERS);
		const out: IceServer[] = [], seen = new Set<string>();
		for (const q of recent.sort((a, b) => a._creationTime - b._creationTime)) {
			const r = q.relay && (await ctx.db.get(q.relay))?.relay;
			const key = r && JSON.stringify([r.urls, r.username, r.credential]);
			if (!r || !key || seen.has(key)) continue;
			seen.add(key);
			out.push({ urls: r.urls, username: r.username, credential: r.credential });
			if (out.length === MAX_RELAYS) break;
		}
		return out;
	}
});

/** Whether it's waiting for them now: not for someone who left (a reloading page, until it rejoins) or with too many
 * from this peer waiting. Only this pair's are read, so signals to one peer from others don't conflict. */
export const signal = mutation({
	args: { ...auth, to: v.string(), data: v.string() },
	handler: async (ctx, { peer, secret, to, data }) => {
		const { p } = await me(ctx, peer, secret);
		const t = await rowWithKey(ctx, p.room, to);
		if (!t?.seen) return false;
		if (data.length > 64_000) throw new ConvexError('signal too large');
		if ((await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', t._id).eq('from', p.key)).take(MAX_WAITING)).length >= MAX_WAITING) return false;
		const id = await ctx.db.insert('cowatchSignals', { to: t._id, from: p.key, data });
		await ctx.scheduler.runAfter(WAITING_MS, internal.cowatch.expireSignal, { id });
		return true;
	}
});

/** A signal's minute is up: it's gone, whether or not it was taken. */
export const expireSignal = internalMutation({
	args: { id: v.id('cowatchSignals') },
	handler: async (ctx, { id }) => { if (await ctx.db.get(id)) await ctx.db.delete(id); }
});

/** The signals waiting for the peer with `key`, each sender's in order, the ones it has handled too; null once its row
 * isn't theirs: taken by another of its browser's tabs, or deleted with the room. It reads no other row, so others'
 * changes don't run it again. */
export const signals = query({
	args: { ...auth, key: v.string() },
	handler: async (ctx, { peer, secret, key }) => {
		const p = await ctx.db.get(peer);
		if (!p || !sameSecret(p.secret, secret) || p.key !== key) return null;
		const waiting = await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', peer)).take(MAX_INBOX);
		return waiting.map((s) => ({ _id: s._id, from: s.from, data: s.data }));
	}
});

const PAGE = 25, DROP_ROWS = 1000; // per transaction, so no one room (or many) can exceed its limits

/** Daily: delete sessions nobody has come to, left or been seen in for KEEP_MS. A page of sessions at a time, each page
 * scheduling the next. */
export const tidy = internalMutation({
	args: { now: v.optional(v.number()), cursor: v.optional(v.string()) },
	handler: async (ctx, { now = Date.now(), cursor }) => {
		const page = await ctx.db.query('cowatchRooms').withIndex('by_used', (q) => q.lt('used', now - KEEP_MS)).paginate({ numItems: PAGE, cursor: cursor ?? null });
		for (const room of page.page)
			if (!(await seenSince(ctx, room._id, now - KEEP_MS).first())) await ctx.scheduler.runAfter(0, internal.cowatch.dropRoom, { room: room._id });
		if (!page.isDone) await ctx.scheduler.runAfter(0, internal.cowatch.tidy, { now, cursor: page.continueCursor });
	}
});

/** Delete every session, DROP_ROWS rows at a time, each batch scheduling the next: for a deploy that reshapes them. Whom
 * starters trusted (cowatchTrusted) stays. */
export const wipe = internalMutation({
	args: {},
	handler: async (ctx) => {
		for (const table of ['cowatchSignals', 'cowatchPeers', 'cowatchRooms'] as const) {
			const rows = await ctx.db.query(table).take(DROP_ROWS);
			for (const r of rows) await ctx.db.delete(r._id);
			if (rows.length) return void (await ctx.scheduler.runAfter(0, internal.cowatch.wipe, {}));
		}
	}
});

/** Delete a session: its signals and peers DROP_ROWS at a time, then the room. */
export const dropRoom = internalMutation({
	args: { room: v.id('cowatchRooms') },
	handler: async (ctx, { room }) => {
		if (!(await ctx.db.get(room))) return; // dropped already
		let budget = DROP_ROWS;
		for (const p of await ctx.db.query('cowatchPeers').withIndex('by_room_key', (q) => q.eq('room', room)).take(budget)) {
			const signals = await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', p._id)).take(budget);
			for (const s of signals) await ctx.db.delete(s._id);
			budget -= signals.length;
			if (budget <= 0) break;
			await ctx.db.delete(p._id);
			budget--;
		}
		if (budget > 0) await ctx.db.delete(room);
		else await ctx.scheduler.runAfter(0, internal.cowatch.dropRoom, { room });
	}
});
