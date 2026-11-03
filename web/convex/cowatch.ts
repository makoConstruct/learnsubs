import { getAuthUserId } from '@convex-dev/auth/server';
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import { userError } from './errors';
import type { Doc, Id } from './_generated/dataModel';
import { CHAT_SHOWN, cleanAngle, cleanHue, cleanName, FUTURE_MS, KEEP_MS, KEY_TAKEN, MAX_FILM, MEDIA_TYPE, position, START_DELAY, STALE_MS } from './cowatchRules';
import { MAX_RELAYS, type IceServer } from './cowatchIce';
import { caller, proof, type Person } from './people';
import { isKey, Packer, roomHash, sign, type Key } from '../src/lib/cowatch/room/wire';

// Cowatching: see src/lib/cowatch/. Each peer's secret is made in its browser and never leaves these functions;
// the room's token, in its URL, is what lets someone join. A room's film goes peer to peer through a mesh.

const secret = v.string();
const auth = { peer: v.id('cowatchPeers'), secret };

const shownName = (name: string) => cleanName(name) || 'Someone';
const look = { name: v.string(), hue: v.number(), angle: v.number() };
function checkSecret(s: string) {
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(s)) throw new ConvexError('bad secret');
}
/** A peer's secret, compared in constant time. */
export function sameSecret(a: string, b: string) {
	let d = a.length ^ b.length;
	for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
	return d === 0;
}
const SAY_MS = 500; // a peer's chat messages are at least this far apart
const MAX_PEERS = 500; // rows in a session, including people who left (rejoin takes theirs back)
const MAX_WAITING = 200; // signals waiting for a peer: it takes them as they come, and more would be too much to read
const DOOR_MS = 12.5 * 60_000, DOOR_SIZE = 16; // the door list: rows seen this recently, and how many it gives

async function me(ctx: QueryCtx, peer: Id<'cowatchPeers'>, s: string) {
	const p = await ctx.db.get(peer);
	if (!p || !sameSecret(p.secret, s)) throw userError('cowatch.notInSession');
	const room = await ctx.db.get(p.room);
	if (!room) throw userError('cowatch.sessionGone');
	return { p, room };
}
async function controller(ctx: QueryCtx, peer: Id<'cowatchPeers'>, s: string) {
	const r = await me(ctx, peer, s);
	if (!r.p.control && !r.room.everyone) throw userError('cowatch.noControl');
	return r;
}

const onlineIn = (ctx: QueryCtx, room: Id<'cowatchRooms'>) =>
	ctx.db.query('cowatchPeers').withIndex('by_room_online', (q) => q.eq('room', room).eq('online', true)).collect();
const byToken = (ctx: QueryCtx, token: string) =>
	ctx.db.query('cowatchRooms').withIndex('by_token', (q) => q.eq('token', token)).unique();
const presenceOf = (ctx: QueryCtx, peer: Id<'cowatchPeers'>) =>
	ctx.db.query('cowatchPresence').withIndex('by_peer', (q) => q.eq('peer', peer)).unique();

/** A peer is here as of now. */
async function present(ctx: MutationCtx, p: { _id: Id<'cowatchPeers'>; room: Id<'cowatchRooms'> }, now = Date.now()) {
	const here = await presenceOf(ctx, p._id);
	if (here) await ctx.db.patch(here._id, { seen: now });
	else await ctx.db.insert('cowatchPresence', { room: p.room, peer: p._id, seen: now });
}

/** A peer's tab closed or went quiet. Its row stays, so it keeps its name and control if it comes back. */
async function offline(ctx: MutationCtx, p: Doc<'cowatchPeers'>) {
	await ctx.db.patch(p._id, { online: false, film: undefined, readyAt: undefined });
	const here = await presenceOf(ctx, p._id);
	if (here) await ctx.db.delete(here._id);
	for (const s of await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', p._id)).collect()) await ctx.db.delete(s._id);
	await ctx.db.patch(p.room, { left: Date.now() });
}

function newPeer(room: Id<'cowatchRooms'>, a: { key: string; peerSecret: string; name: string; hue: number; angle: number }, control: boolean, user: Person | null, seen: number) {
	return {
		room, key: a.key, seen, secret: a.peerSecret, name: shownName(a.name), hue: cleanHue(a.hue), angle: cleanAngle(a.angle), control, online: true,
		unreachable: false, joining: false, lag: 0, ...(user && { user })
	};
}

function checkKey(k: string) {
	if (!isKey(k)) throw new ConvexError('bad key');
}
/** The deployment's signing key. */
function signingKey() {
	const jwk = process.env.COWATCH_SIGNING_JWK;
	if (!jwk) throw new ConvexError('COWATCH_SIGNING_JWK is not set');
	return JSON.parse(jwk) as JsonWebKey & { x: Key };
}
const rowWithKey = (ctx: QueryCtx, room: Id<'cowatchRooms'>, key: Key) =>
	ctx.db.query('cowatchPeers').withIndex('by_room_key', (q) => q.eq('room', room).eq('key', key)).first();
/** Who to try, for the peer with key `me`: those seen recently, newest first. */
async function doorList(ctx: QueryCtx, room: Id<'cowatchRooms'>, me: Key, now: number) {
	const rows = await ctx.db.query('cowatchPeers').withIndex('by_room_seen', (q) => q.eq('room', room).gt('seen', now - DOOR_MS)).order('desc').take(DOOR_SIZE + 1);
	return rows.flatMap((p) => (p.key && p.key !== me ? [p.key] : [])).slice(0, DOOR_SIZE);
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

/** Start a session; its starter is its first controller. */
export const create = mutation({
	args: { token: secret, key: v.string(), peerSecret: secret, ...look, as: proof },
	handler: async (ctx, a) => {
		const { x: root } = signingKey();
		checkSecret(a.token);
		checkSecret(a.peerSecret);
		checkKey(a.key);
		// Someone with a room's link could otherwise make its token ambiguous, and break it for everyone.
		if (await byToken(ctx, a.token)) throw userError('cowatch.sessionExists');
		const now = Date.now();
		const user = await caller(ctx, a.token, a.as), account = user && ctx.db.normalizeId('users', user);
		const everyone = !!account && !!(await ctx.db.get(account))?.cowatchEveryone;
		const room = await ctx.db.insert('cowatchRooms', {
			token: a.token, paused: true, pos: 0, at: now, rate: 1, epoch: 0, ctrlTs: now, left: now,
			...(user && { starter: user }), ...(everyone && { everyone })
		});
		const peer = await ctx.db.insert('cowatchPeers', { ...newPeer(room, a, true, user, now), started: true });
		await present(ctx, { _id: peer, room }, now);
		return { peer, root, control: true, everyone, starter: !!user, door: [] as Key[] };
	}
});

export const join = mutation({
	args: { token: v.string(), key: v.string(), peerSecret: secret, ...look, as: proof },
	handler: async (ctx, a) => {
		const { x: root } = signingKey();
		checkSecret(a.peerSecret);
		checkKey(a.key);
		const room = await byToken(ctx, a.token);
		if (!room) throw userError('cowatch.noSession');
		if ((await ctx.db.query('cowatchPeers').withIndex('by_room_online', (q) => q.eq('room', room._id)).take(MAX_PEERS)).length >= MAX_PEERS)
			throw userError('cowatch.sessionFull');
		// Keys are no secret here: taking a row by its key would take its control. Even one that left comes back with its secret.
		if (await rowWithKey(ctx, room._id, a.key)) throw new ConvexError(KEY_TAKEN);
		const now = Date.now(), user = await caller(ctx, a.token, a.as), control = await trusted(ctx, room, user);
		const peer = await ctx.db.insert('cowatchPeers', newPeer(room._id, a, control, user, now));
		await present(ctx, { _id: peer, room: room._id }, now);
		return { peer, root, control, everyone: !!room.everyone, starter: !!user && user === room.starter, door: await doorList(ctx, room._id, a.key, now) };
	}
});

/** Back after a reload, as the same person, on `key` (a browser that lost its old one has a new one), looking as they
 * do now (`look`; older pages leave it out), and still bringing a relay if they were (`relay`). False if this browser's
 * row is gone, in use by another of its tabs, or if another row has the key. */
export const rejoin = mutation({
	args: { ...auth, key: v.string(), token: v.string(), sameTab: v.boolean(), as: proof, look: v.optional(v.object(look)) },
	handler: async (ctx, { peer, secret, key, token, sameTab, as, look: current }) => {
		const { x: root } = signingKey();
		checkKey(key);
		const p = await ctx.db.get(peer);
		const room = await byToken(ctx, token);
		if (!p || !sameSecret(p.secret, secret) || p.room !== room?._id) return false;
		const now = Date.now(), here = await presenceOf(ctx, peer);
		if (!sameTab && here && here.seen > now - STALE_MS) return false;
		if (sameTab && p.key && p.key !== key) return false; // another tab has taken this row since
		const holder = await rowWithKey(ctx, room._id, key);
		if (holder && holder._id !== peer) return false;
		const user = await caller(ctx, token, as);
		await ctx.db.patch(peer, {
			key, seen: now, online: true, unreachable: false, joining: false, lag: 0, user: user ?? undefined, control: p.control || (await trusted(ctx, room, user)),
			...(current && { name: shownName(current.name), hue: cleanHue(current.hue), angle: cleanAngle(current.angle) }),
			film: undefined, readyAt: undefined
		});
		await present(ctx, p, now);
		return { peer, root, control: await vouched(ctx, room, p, user), everyone: !!room.everyone, starter: !!user && user === room.starter, relay: !!p.relay,
			door: await doorList(ctx, room._id, key, now) };
	}
});

/** A door holder keeps its place on the door list, and hears who else is on it. */
export const door = mutation({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p } = await me(ctx, peer, secret);
		if (!p.key) throw userError('cowatch.notInSession');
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
		if (!p.key || room.token !== token) return null;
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
		const jwk = signingKey(), at = Date.now();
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

export const rename = mutation({
	args: { ...auth, ...look },
	handler: async (ctx, { peer, secret, name, hue, angle }) => {
		await me(ctx, peer, secret);
		await ctx.db.patch(peer, { name: shownName(name), hue: cleanHue(hue), angle: cleanAngle(angle) });
	}
});

const keyed = <T extends { key?: Key }>(rows: T[]) => rows.flatMap((p) => (p.key ? [{ ...p, key: p.key }] : []));

/** The room as everyone sees it: the film, its playback, and who is here; and how those who left look (`gone`), for
 * what they said in the chat. */
export const room = query({
	args: { token: v.string() },
	handler: async (ctx, { token }) => {
		const room = await byToken(ctx, token);
		if (!room) return null;
		// A brought relay shows as `relay: true`: whose account it is stays here. While everyone may control playback,
		// everyone shows with control.
		// A peer's id is its key. A row without one isn't shown.
		const here = keyed(await onlineIn(ctx, room._id));
		const away = keyed(await ctx.db.query('cowatchPeers').withIndex('by_room_online', (q) => q.eq('room', room._id).eq('online', false)).take(MAX_PEERS));
		const keys = new Map<string, Key>([...here, ...away].map((p) => [p._id, p.key]));
		const peers = here.map(({ key, secret: _, user: _user, seen: _seen, started: _started, relay, parent: _parent, have: _have, ahead: _ahead, seed: _seed, persistent: _persistent, ...p }) =>
			({ ...p, _id: key, control: p.control || !!room.everyone, ...(relay && { relay: true as const }) }));
		const gone = away.map(({ key, name, hue, angle }) => ({ _id: key, name, hue, angle }));
		const { left: _left, starter: _starter, mode: _mode, film, acted, ...shared } = room;
		return {
			...shared, peers, gone,
			film: film && { ...film, source: keys.get(film.source) ?? '' },
			acted: acted && { ...acted, peer: keys.get(acted.peer) ?? '' }
		};
	}
});

/** The latest CHAT_SHOWN messages, oldest first; or of those, the ones `upTo` a server time or `after` it. A subscription
 * to the ones up to a time isn't sent again each time someone says something. */
export const chat = query({
	args: { token: v.string(), upTo: v.optional(v.number()), after: v.optional(v.number()) },
	handler: async (ctx, { token, upTo, after }) => {
		const msgs = await ctx.db.query('cowatchChat').withIndex('by_token', (q) => {
			const all = q.eq('token', token);
			return upTo !== undefined ? all.lte('_creationTime', upTo) : after !== undefined ? all.gt('_creationTime', after) : all;
		}).order('desc').take(CHAT_SHOWN);
		return keyed(msgs.reverse()).map((m) => ({ _id: m._id, at: m._creationTime, peer: m.key, text: m.text, film: m.film, t: m.t }));
	}
});

export const say = mutation({
	args: { ...auth, text: v.string(), film: v.optional(v.string()), t: v.optional(v.number()) },
	handler: async (ctx, { peer, secret, text, film, t }) => {
		const { p, room } = await me(ctx, peer, secret);
		const body = text.trim().slice(0, 500);
		if (!body) return;
		const now = Date.now(), here = await presenceOf(ctx, peer);
		if (!here) throw userError('cowatch.notInSession');
		if (here.said !== undefined && now - here.said < SAY_MS) throw userError('cowatch.tooQuick');
		await ctx.db.patch(here._id, { said: now });
		await ctx.db.insert('cowatchChat', { token: room.token, peer, key: p.key, text: body, film: film?.slice(0, 64), t });
	}
});

/** The server's clock, for the browser to estimate its offset from it. */
export const clock = mutation({ args: {}, handler: () => Date.now() });

/** Every 15 s from each peer. Also marks peers in its session that stopped sending it as gone. */
export const heartbeat = mutation({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p } = await me(ctx, peer, secret);
		const now = Date.now();
		if (!p.online) await ctx.db.patch(peer, { online: true });
		await present(ctx, p, now);
		const gone = await ctx.db.query('cowatchPresence').withIndex('by_room_seen', (q) => q.eq('room', p.room).lt('seen', now - STALE_MS)).collect();
		for (const g of gone) await goneQuiet(ctx, g);
	}
});
async function goneQuiet(ctx: MutationCtx, here: Doc<'cowatchPresence'>) {
	const p = await ctx.db.get(here.peer);
	if (p) await offline(ctx, p);
	else await ctx.db.delete(here._id);
}

async function leave(ctx: MutationCtx, peer: Id<'cowatchPeers'>, secret: string) {
	const p = await ctx.db.get(peer);
	if (!p || !sameSecret(p.secret, secret)) return;
	await offline(ctx, p);
	await ctx.db.patch(peer, { seen: undefined });
}
export const leaveNow = mutation({ args: auth, handler: (ctx, { peer, secret }) => leave(ctx, peer, secret) });
/** From navigator.sendBeacon as the page closes (http.ts). */
export const leaveBeacon = internalMutation({ args: auth, handler: (ctx, { peer, secret }) => leave(ctx, peer, secret) });

/** A controller puts a film on for everyone, from their own copy, at the moment their player is at. */
export const putOn = mutation({
	args: {
		...auth,
		// `name` and `fp` are optional for tabs from 21 Oct 2026, which didn't send them.
		film: v.object({ id: secret, title: v.string(), name: v.optional(v.string()), size: v.number(), type: v.string(), fp: v.optional(v.string()), duration: v.number() }),
		paused: v.boolean(),
		pos: v.number(),
		rate: v.number()
	},
	handler: async (ctx, { peer, secret, film, paused, pos, rate }) => {
		const { room } = await controller(ctx, peer, secret);
		checkSecret(film.id);
		if (!Number.isSafeInteger(film.size) || film.size <= 0 || film.size > MAX_FILM) throw userError('cowatch.filmTooLarge');
		if (!MEDIA_TYPE.test(film.type) || !Number.isFinite(film.duration) || film.duration < 0) throw new ConvexError('bad film');
		const now = Date.now();
		const { id, title, name, size, type, fp, duration } = film;
		await ctx.db.patch(room._id, {
			film: { id, title: title.slice(0, 200), name: name?.slice(0, 300), size, type: type.toLowerCase(), fp: fp?.slice(0, 200), duration, source: peer },
			paused, pos, rate, at: now, epoch: room.epoch + 1, ctrlTs: now, acted: { peer, at: now }
		});
		await ctx.db.patch(peer, { film: film.id, unreachable: false, readyAt: undefined });
	}
});

/** This peer is watching film `film`, which it finds its own neighbours for. Once per film. */
export const watching = mutation({
	args: { ...auth, film: v.string() },
	handler: async (ctx, { peer, secret, film }) => {
		const { p, room } = await me(ctx, peer, secret);
		if (!p.online || room.film?.id !== film) return; // A closed previous swarm can finish an in-flight update.
		await ctx.db.patch(peer, { film, unreachable: false, ...(p.film !== film && { readyAt: undefined }) });
	}
});

export const setUnreachable = mutation({
	args: { ...auth, unreachable: v.boolean() },
	handler: async (ctx, { peer, secret, unreachable }) => {
		await me(ctx, peer, secret);
		await ctx.db.patch(peer, { unreachable });
	}
});

/** How far behind the room this peer is, whether it's still buffering to join, and, while it's too slow to play the film
 * to the end without running out, in how many seconds it won't be (`wait`; null if never). */
export const status = mutation({
	args: { ...auth, lag: v.number(), joining: v.boolean(), wait: v.optional(v.union(v.number(), v.null())) },
	handler: async (ctx, { peer, secret, lag, joining, wait }) => {
		await me(ctx, peer, secret);
		if (typeof wait === 'number' && !Number.isFinite(wait)) throw new ConvexError('bad wait');
		const readyAt = typeof wait === 'number' ? Date.now() + Math.max(0, wait) * 1000 : wait;
		await ctx.db.patch(peer, { lag: Math.max(0, lag), joining, readyAt });
	}
});

/** Play, pause, seek or change speed for everyone. The latest input wins; inputs from the future are refused.
 * A pause is at the pausing controller's own position, which may be behind the room: peers past it stop where they are. */
export const control = mutation({
	args: { ...auth, ts: v.number(), paused: v.boolean(), pos: v.number(), rate: v.number(), seek: v.boolean() },
	handler: async (ctx, { peer, secret, ts, paused, pos, rate, seek }) => {
		const { room } = await controller(ctx, peer, secret);
		const now = Date.now();
		if (ts > now + FUTURE_MS) throw userError('cowatch.futureInput');
		if (ts <= room.ctrlTs || ts < now - 10_000) return false; // a later input already won
		if (!Number.isFinite(pos) || pos < 0 || !(rate >= 0.25 && rate <= 4)) throw new ConvexError('bad playback state');
		// A play starts a moment from now, so everyone can start together. A speed change keeps the room's position.
		const at = !paused && room.paused ? Math.max(ts, now) + START_DELAY : ts;
		const keep = !seek && paused === room.paused && !paused;
		await ctx.db.patch(room._id, { paused, pos: keep ? position(room, ts) : pos, rate, at, ctrlTs: ts, epoch: room.epoch + (seek ? 1 : 0), acted: { peer, at: now } });
		return true;
	}
});

/** A controller gives someone control of the player, or takes it away. Someone here always keeps it. The room's
 * starter, known (by their account or local identity, people.ts), gives it to the same person in their later sessions
 * too, until they take it away. */
export const grant = mutation({
	args: { ...auth, target: v.string(), control: v.boolean(), as: proof },
	handler: async (ctx, { peer, secret, target, control, as }) => {
		const { p, room } = await controller(ctx, peer, secret);
		const t = await rowWithKey(ctx, p.room, target);
		if (!t) throw userError('cowatch.noSuchPerson');
		if (!control && !(await onlineIn(ctx, p.room)).some((q) => q.control && q._id !== t._id))
			throw userError('cowatch.keepControl');
		await ctx.db.patch(t._id, { control, ...(!control && { relay: undefined }) }); // losing control stops bringing
		await ctx.db.patch(p.room, { acted: { peer, at: Date.now() } });
		const by = room.starter, of = t.user;
		if (!by || !of || of === by || (await caller(ctx, room.token, as)) !== by) return;
		const had = await trust(ctx, by, of);
		if (control && !had) await ctx.db.insert('cowatchTrusted', { by, of });
		if (!control && had) await ctx.db.delete(had._id);
	}
});

/** A controller lets everyone here, and whoever joins, control the player, or goes back to those given it one by one,
 * keeping it themselves. The room's starter, signed in, starts their later sessions the same way. */
export const everyone = mutation({
	args: { ...auth, on: v.boolean() },
	handler: async (ctx, { peer, secret, on }) => {
		const { room } = await controller(ctx, peer, secret);
		await ctx.db.patch(room._id, { everyone: on || undefined, acted: { peer, at: Date.now() } });
		if (!on) {
			await ctx.db.patch(peer, { control: true });
			for (const q of await onlineIn(ctx, room._id)) // losing control stops bringing
				if (!q.control && q.relay) await ctx.db.patch(q._id, { relay: undefined });
		}
		const user = await getAuthUserId(ctx);
		if (user && user === room.starter) await ctx.db.patch(user, { cowatchEveryone: on || undefined });
	}
});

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

/** A controller signed in with a relay saved on their account brings it to the session, or stops; anyone may stop. */
export const bring = mutation({
	args: { ...auth, on: v.boolean() },
	handler: async (ctx, { peer, secret, on }) => {
		if (!on) {
			await me(ctx, peer, secret);
			return await ctx.db.patch(peer, { relay: undefined });
		}
		await controller(ctx, peer, secret);
		const userId = await getAuthUserId(ctx);
		const user = userId && (await ctx.db.get(userId));
		if (!user) throw userError('relay.signedOut');
		if (!user.relay) throw userError('relay.none');
		await ctx.db.patch(peer, { relay: user._id });
	}
});

/** For someone in the session: the relays its online controllers bring, read from their accounts now, identical ones
 * once, at most MAX_RELAYS, in the order their bringers joined. */
export const relays = query({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p, room } = await me(ctx, peer, secret);
		if (!p.online) throw userError('cowatch.notInSession');
		const out: IceServer[] = [], seen = new Set<string>();
		for (const q of await onlineIn(ctx, p.room)) { // in _creationTime order: the order they joined
			const r = (q.control || room.everyone) && q.relay ? (await ctx.db.get(q.relay))?.relay : undefined;
			const key = r && JSON.stringify([r.urls, r.username, r.credential]);
			if (!r || !key || seen.has(key)) continue;
			seen.add(key);
			out.push({ urls: r.urls, username: r.username, credential: r.credential });
			if (out.length === MAX_RELAYS) break;
		}
		return out;
	}
});

/** Whether it's waiting for them now: not for someone offline (a reloading page, until it rejoins) or with too many waiting. */
export const signal = mutation({
	args: { ...auth, to: v.string(), data: v.string() },
	handler: async (ctx, { peer, secret, to, data }) => {
		const { p } = await me(ctx, peer, secret);
		const t = await rowWithKey(ctx, p.room, to);
		if (!p.key || !t?.online) return false;
		if (data.length > 64_000) throw new ConvexError('signal too large');
		if ((await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', t._id)).take(MAX_WAITING)).length >= MAX_WAITING) return false;
		await ctx.db.insert('cowatchSignals', { to: t._id, from: peer, data });
		return true;
	}
});

/** The signals waiting for the peer with `key`; null once its row isn't theirs or isn't in the room: gone offline (the
 * hourly sweep), taken by another of its browser's tabs, or deleted with the room. */
export const signals = query({
	args: { ...auth, key: v.string() },
	handler: async (ctx, { peer, secret, key }) => {
		const p = await ctx.db.get(peer);
		if (!p || !sameSecret(p.secret, secret) || p.key !== key || !p.online) return null;
		const waiting = await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', peer)).take(MAX_WAITING);
		const from = await Promise.all(waiting.map((s) => ctx.db.get(s.from)));
		return waiting.flatMap((s, i) => {
			const key = from[i]?.key;
			return key ? [{ _id: s._id, from: key, data: s.data }] : [];
		});
	}
});

export const ack = mutation({
	args: { ...auth, ids: v.array(v.id('cowatchSignals')) },
	handler: async (ctx, { peer, secret, ids }) => {
		await me(ctx, peer, secret);
		for (const id of ids) {
			const s = await ctx.db.get(id);
			if (s?.to === peer) await ctx.db.delete(id);
		}
	}
});

const SWEEP = 25, DROP_ROWS = 1000; // per transaction, so no one room (or many) can exceed its limits
const TRIM_SINCE = 25 * 3_600_000; // the daily tidy trims the chat of sessions someone left this recently

/** Hourly: mark peers whose tabs closed without saying so as gone. A heartbeat does it sooner in a session someone is
 * still in. */
export const sweep = internalMutation({
	args: {},
	handler: async (ctx) => {
		const gone = await ctx.db.query('cowatchPresence').withIndex('by_seen', (q) => q.lt('seen', Date.now() - STALE_MS)).take(SWEEP);
		for (const g of gone) await goneQuiet(ctx, g);
		if (gone.length === SWEEP) await ctx.scheduler.runAfter(0, internal.cowatch.sweep, {});
	}
});

/** Daily: delete sessions nobody has been in for KEEP_MS, then trim the chat of those someone left since yesterday to
 * the messages it shows. A page of sessions at a time, each page scheduling the next. */
export const tidy = internalMutation({
	args: { now: v.optional(v.number()), trim: v.optional(v.boolean()), cursor: v.optional(v.string()) },
	handler: async (ctx, { now = Date.now(), trim, cursor }) => {
		const page = await ctx.db.query('cowatchRooms')
			.withIndex('by_left', (q) => (trim ? q.gte('left', now - TRIM_SINCE) : q.lt('left', now - KEEP_MS)))
			.paginate({ numItems: SWEEP, cursor: cursor ?? null });
		for (const room of page.page) {
			if (trim) await ctx.scheduler.runAfter(0, internal.cowatch.trimChat, { token: room.token });
			else if (!(await ctx.db.query('cowatchPresence').withIndex('by_room_seen', (q) => q.eq('room', room._id)).first()))
				await ctx.scheduler.runAfter(0, internal.cowatch.dropRoom, { room: room._id });
		}
		if (!page.isDone) await ctx.scheduler.runAfter(0, internal.cowatch.tidy, { now, ...(trim && { trim }), cursor: page.continueCursor });
		else if (!trim) await ctx.scheduler.runAfter(0, internal.cowatch.tidy, { now, trim: true });
	}
});

/** Delete a session's chat older than the CHAT_SHOWN messages it shows, DROP_ROWS at a time. */
export const trimChat = internalMutation({
	args: { token: v.string() },
	handler: async (ctx, { token }) => {
		const shown = await ctx.db.query('cowatchChat').withIndex('by_token', (q) => q.eq('token', token)).order('desc').take(CHAT_SHOWN);
		if (shown.length < CHAT_SHOWN) return;
		const oldest = shown[shown.length - 1]._creationTime;
		const old = await ctx.db.query('cowatchChat').withIndex('by_token', (q) => q.eq('token', token).lt('_creationTime', oldest)).take(DROP_ROWS);
		for (const m of old) await ctx.db.delete(m._id);
		if (old.length === DROP_ROWS) await ctx.scheduler.runAfter(0, internal.cowatch.trimChat, { token });
	}
});

/** Delete every session, DROP_ROWS rows at a time, each batch scheduling the next: for a deploy that reshapes them. Whom
 * starters trusted (cowatchTrusted) stays. */
export const wipe = internalMutation({
	args: {},
	handler: async (ctx) => {
		for (const table of ['cowatchChat', 'cowatchPresence', 'cowatchSignals', 'cowatchPeers', 'cowatchRooms'] as const) {
			const rows = await ctx.db.query(table).take(DROP_ROWS);
			for (const r of rows) await ctx.db.delete(r._id);
			if (rows.length) return void (await ctx.scheduler.runAfter(0, internal.cowatch.wipe, {}));
		}
	}
});

/** Delete a session: its chat, presence, signals and peers DROP_ROWS at a time, then the room. */
export const dropRoom = internalMutation({
	args: { room: v.id('cowatchRooms') },
	handler: async (ctx, { room }) => {
		const r = await ctx.db.get(room);
		if (!r) return; // dropped already
		let budget = DROP_ROWS;
		for (const m of await ctx.db.query('cowatchChat').withIndex('by_token', (q) => q.eq('token', r.token)).take(budget)) { await ctx.db.delete(m._id); budget--; }
		for (const h of await ctx.db.query('cowatchPresence').withIndex('by_room_seen', (q) => q.eq('room', room)).take(budget)) { await ctx.db.delete(h._id); budget--; }
		for (const p of await ctx.db.query('cowatchPeers').withIndex('by_room_online', (q) => q.eq('room', room)).take(budget)) {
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
