import { getAuthUserId } from '@convex-dev/auth/server';
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import { userError } from './errors';
import type { Doc, Id } from './_generated/dataModel';
import { CHAT_SHOWN, cleanAngle, cleanHue, cleanName, FUTURE_MS, KEEP_MS, MAX_FILM, MAX_KIDS, MEDIA_TYPE, position, START_DELAY, STALE_MS } from './cowatchRules';
import { depths, wouldCycle } from '../src/lib/cowatch/tree/tree';
import { MAX_RELAYS, type IceServer } from './cowatchIce';
import { caller, proof, type Person } from './people';

// Cowatching: see src/lib/cowatch/. Each peer's secret is made in its browser and never leaves these functions;
// the room's token, in its URL, is what lets someone join. A room's film goes peer to peer down a tree (mode 'tree',
// or none: rooms from before the mesh) or through a mesh ('mesh'); each mode's mutations refuse the other's rooms.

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
const mode = v.optional(v.union(v.literal('tree'), v.literal('mesh')));
const modeOf = (room: Doc<'cowatchRooms'>) => room.mode ?? 'tree';
/** A mutation of one mode's, refused in the other's rooms. */
function only(room: Doc<'cowatchRooms'>, mode: 'tree' | 'mesh') {
	if (modeOf(room) !== mode) throw new ConvexError(`not a ${mode} session`);
}
const SAY_MS = 500; // a peer's chat messages are at least this far apart
const MAX_PEERS = 500; // rows in a session, including people who left (rejoin takes theirs back)
const MAX_WAITING = 200; // signals waiting for a peer: it takes them as they come, and more would be too much to read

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
	await ctx.db.patch(p._id, { online: false, parent: undefined, film: undefined, have: undefined, ahead: undefined, seed: undefined, persistent: undefined, readyAt: undefined });
	const here = await presenceOf(ctx, p._id);
	if (here) await ctx.db.delete(here._id);
	for (const s of await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', p._id)).collect()) await ctx.db.delete(s._id);
	for (const kid of (await onlineIn(ctx, p.room)).filter((k) => k.parent === p._id)) await ctx.db.patch(kid._id, { parent: undefined });
	await ctx.db.patch(p.room, { left: Date.now() });
}

function newPeer(room: Id<'cowatchRooms'>, a: { peerSecret: string; name: string; hue: number; angle: number }, control: boolean, user: Person | null) {
	return {
		room, secret: a.peerSecret, name: shownName(a.name), hue: cleanHue(a.hue), angle: cleanAngle(a.angle), control, online: true,
		unreachable: false, joining: false, lag: 0, ...(user && { user })
	};
}

/** What the starter `by` gave `of` control with, before, and hasn't taken back. */
const trust = (ctx: QueryCtx, by: Person, of: Person) => ctx.db.query('cowatchTrusted').withIndex('by_pair', (q) => q.eq('by', by).eq('of', of)).unique();
/** The room's starter gave `user` control before and didn't take it back (or is them, in another browser). */
async function trusted(ctx: QueryCtx, room: Doc<'cowatchRooms'>, user: Person | null) {
	if (!user || !room.starter) return false;
	return user === room.starter || !!(await trust(ctx, room.starter, user));
}

/** Start a session; its starter is its first controller. `mode`: how its films travel, a tree if none. Only a mesh
 * room stores it, so tree rooms stay as origin/main's schema has them (a rollback to it can still push). */
export const create = mutation({
	args: { token: secret, peerSecret: secret, ...look, mode, as: proof },
	handler: async (ctx, a) => {
		checkSecret(a.token);
		checkSecret(a.peerSecret);
		// Someone with a room's link could otherwise make its token ambiguous, and break it for everyone.
		if (await byToken(ctx, a.token)) throw userError('cowatch.sessionExists');
		const now = Date.now();
		const user = await caller(ctx, a.token, a.as), account = user && ctx.db.normalizeId('users', user);
		const everyone = !!account && !!(await ctx.db.get(account))?.cowatchEveryone;
		const room = await ctx.db.insert('cowatchRooms', {
			token: a.token, ...(a.mode === 'mesh' && { mode: a.mode }), paused: true, pos: 0, at: now, rate: 1, epoch: 0, ctrlTs: now, left: now,
			...(user && { starter: user }), ...(everyone && { everyone })
		});
		const peer = await ctx.db.insert('cowatchPeers', newPeer(room, a, true, user));
		await present(ctx, { _id: peer, room }, now);
		return peer;
	}
});

export const join = mutation({
	args: { token: v.string(), peerSecret: secret, ...look, as: proof },
	handler: async (ctx, a) => {
		checkSecret(a.peerSecret);
		const room = await byToken(ctx, a.token);
		if (!room) throw userError('cowatch.noSession');
		if ((await ctx.db.query('cowatchPeers').withIndex('by_room_online', (q) => q.eq('room', room._id)).take(MAX_PEERS)).length >= MAX_PEERS)
			throw userError('cowatch.sessionFull');
		const user = await caller(ctx, a.token, a.as);
		const peer = await ctx.db.insert('cowatchPeers', newPeer(room._id, a, await trusted(ctx, room, user), user));
		await present(ctx, { _id: peer, room: room._id });
		return peer;
	}
});

/** Back after a reload, as the same person, looking as they do now (`look`; older pages leave it out). False if this
 * browser's row is gone, or (without `sameTab`) in use by another of its tabs. */
export const rejoin = mutation({
	args: { ...auth, token: v.string(), sameTab: v.boolean(), as: proof, look: v.optional(v.object(look)) },
	handler: async (ctx, { peer, secret, token, sameTab, as, look: current }) => {
		const p = await ctx.db.get(peer);
		const room = await byToken(ctx, token);
		if (!p || !sameSecret(p.secret, secret) || p.room !== room?._id) return false;
		const now = Date.now(), here = await presenceOf(ctx, peer);
		if (!sameTab && here && here.seen > now - STALE_MS) return false;
		const user = await caller(ctx, token, as);
		await ctx.db.patch(peer, {
			online: true, unreachable: false, joining: false, lag: 0, user: user ?? undefined, control: p.control || (await trusted(ctx, room, user)),
			...(current && { name: shownName(current.name), hue: cleanHue(current.hue), angle: cleanAngle(current.angle) }),
			film: undefined, parent: undefined, have: undefined, ahead: undefined, seed: undefined, persistent: undefined, readyAt: undefined
		});
		await present(ctx, p, now);
		return true;
	}
});

export const rename = mutation({
	args: { ...auth, ...look },
	handler: async (ctx, { peer, secret, name, hue, angle }) => {
		await me(ctx, peer, secret);
		await ctx.db.patch(peer, { name: shownName(name), hue: cleanHue(hue), angle: cleanAngle(angle) });
	}
});

/** The room as everyone sees it: the film, its playback, and who is here; and how those who left look (`gone`), for
 * what they said in the chat. */
export const room = query({
	args: { token: v.string() },
	handler: async (ctx, { token }) => {
		const room = await byToken(ctx, token);
		if (!room) return null;
		// A brought relay shows as `relay: true`: whose account it is stays here. While everyone may control playback,
		// everyone shows with control.
		const peers = (await onlineIn(ctx, room._id)).map(({ secret: _, user: _user, relay, ...p }) =>
			({ ...p, control: p.control || !!room.everyone, ...(relay && { relay: true as const }) }));
		const gone = (await ctx.db.query('cowatchPeers').withIndex('by_room_online', (q) => q.eq('room', room._id).eq('online', false)).take(MAX_PEERS))
			.map(({ _id, name, hue, angle }) => ({ _id, name, hue, angle }));
		const { left: _left, starter: _starter, ...shared } = room;
		return { ...shared, mode: modeOf(room), peers, gone };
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
		return msgs.reverse().map((m) => ({ _id: m._id, at: m._creationTime, peer: m.peer, text: m.text, film: m.film, t: m.t }));
	}
});

export const say = mutation({
	args: { ...auth, text: v.string(), film: v.optional(v.string()), t: v.optional(v.number()) },
	handler: async (ctx, { peer, secret, text, film, t }) => {
		const { room } = await me(ctx, peer, secret);
		const body = text.trim().slice(0, 500);
		if (!body) return;
		const now = Date.now(), here = await presenceOf(ctx, peer);
		if (!here) throw userError('cowatch.notInSession');
		if (here.said !== undefined && now - here.said < SAY_MS) throw userError('cowatch.tooQuick');
		await ctx.db.patch(here._id, { said: now });
		await ctx.db.insert('cowatchChat', { token: room.token, peer, text: body, film: film?.slice(0, 64), t });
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
	if (p && sameSecret(p.secret, secret)) await offline(ctx, p);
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
		await ctx.db.patch(peer, { film: film.id, unreachable: false, readyAt: undefined, ...(modeOf(room) === 'tree' && { parent: undefined, have: 1, ahead: 1, seed: true, persistent: false }) });
	}
});

/** In a tree session: the peer this one now gets film `film` from, or none while it looks for one. */
export const setParent = mutation({
	args: { ...auth, film: v.string(), parent: v.optional(v.id('cowatchPeers')) },
	handler: async (ctx, { peer, secret, film, parent }) => {
		const { p, room } = await me(ctx, peer, secret);
		only(room, 'tree');
		if (!p.online || room.film?.id !== film) return; // A closed previous swarm can finish an in-flight presence update.
		if (parent) {
			const peers = await onlineIn(ctx, p.room);
			const fresh = await ctx.db.query('cowatchPresence').withIndex('by_room_seen', (q) => q.eq('room', p.room).gte('seen', Date.now() - STALE_MS)).collect();
			const available = peers.filter((q) => fresh.some((f) => f.peer === q._id));
			if (wouldCycle(peer, parent, peers)) throw userError('cowatch.peerThroughYou');
			if (depths(available, film, room.film.source).get(parent) == null)
				throw userError('cowatch.peerCannotProvide');
			if (available.filter((q) => q.parent === parent && q.film === film && q._id !== peer).length >= MAX_KIDS)
				throw userError('cowatch.peerBusy');
		}
		await ctx.db.patch(peer, {
			film, parent, unreachable: false,
			...(p.film !== film && { have: 0, ahead: undefined, seed: undefined, persistent: undefined, readyAt: undefined })
		});
	}
});

/** In a mesh session: this peer is watching film `film`, which it finds its own neighbours for. Once per film. */
export const watching = mutation({
	args: { ...auth, film: v.string() },
	handler: async (ctx, { peer, secret, film }) => {
		const { p, room } = await me(ctx, peer, secret);
		only(room, 'mesh');
		if (!p.online || room.film?.id !== film) return; // A closed previous swarm can finish an in-flight update.
		await ctx.db.patch(peer, { film, unreachable: false, ...(p.film !== film && { readyAt: undefined }) });
	}
});

export const setUnreachable = mutation({
	args: { ...auth, unreachable: v.boolean() },
	handler: async (ctx, { peer, secret, unreachable }) => {
		const { p, room } = await me(ctx, peer, secret);
		if (unreachable && p.seed && p.film === room.film?.id) return; // An old failed dial cannot hide a newly committed seed.
		await ctx.db.patch(peer, { unreachable, parent: undefined });
	}
});

/** In a tree session: how much of its film this peer has got, and of what is left to play from its playhead (`ahead`). */
export const have = mutation({
	args: { ...auth, film: v.string(), have: v.number(), ahead: v.optional(v.number()), seed: v.optional(v.boolean()), persistent: v.optional(v.boolean()) },
	handler: async (ctx, { peer, secret, film, have, ahead, seed, persistent }) => {
		const { p, room } = await me(ctx, peer, secret);
		only(room, 'tree');
		if (!p.online || p.film !== film || room.film?.id !== film) return;
		if (!Number.isFinite(have) || (ahead !== undefined && !Number.isFinite(ahead))) throw new ConvexError('bad film availability');
		const amount = Math.min(1, Math.max(0, have));
		const complete = amount === 1 && (seed ?? p.seed ?? false);
		await ctx.db.patch(peer, { have: amount, ahead: complete ? 1 : ahead === undefined ? undefined : Math.min(1, Math.max(0, ahead)), seed: complete, persistent: persistent ?? p.persistent, ...(complete && { unreachable: false }) });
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
	args: { ...auth, target: v.id('cowatchPeers'), control: v.boolean(), as: proof },
	handler: async (ctx, { peer, secret, target, control, as }) => {
		const { p, room } = await controller(ctx, peer, secret);
		const t = await ctx.db.get(target);
		if (!t || t.room !== p.room) throw userError('cowatch.noSuchPerson');
		if (!control && !(await onlineIn(ctx, p.room)).some((q) => q.control && q._id !== target))
			throw userError('cowatch.keepControl');
		await ctx.db.patch(target, { control, ...(!control && { relay: undefined }) }); // losing control stops bringing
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

export const signal = mutation({
	args: { ...auth, to: v.id('cowatchPeers'), data: v.string() },
	handler: async (ctx, { peer, secret, to, data }) => {
		const { p } = await me(ctx, peer, secret);
		const t = await ctx.db.get(to);
		if (!t || t.room !== p.room || !t.online) return;
		if (data.length > 64_000) throw new ConvexError('signal too large');
		if ((await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', to)).take(MAX_WAITING)).length >= MAX_WAITING) return;
		await ctx.db.insert('cowatchSignals', { to, from: peer, data });
	}
});

export const signals = query({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const p = await ctx.db.get(peer);
		if (!p || !sameSecret(p.secret, secret)) return [];
		return (await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', peer)).take(MAX_WAITING))
			.map((s) => ({ _id: s._id, from: s.from, data: s.data }));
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
