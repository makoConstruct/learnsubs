import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { iceServersFor, type IceServer } from './cowatchIce';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { FUTURE_MS, KEEP_MS, MAX_FILM, MAX_KIDS, MEDIA_TYPE, position, START_DELAY, STALE_MS } from './cowatchRules';
import { depths, wouldCycle } from '../src/lib/cowatch/tree';

// Cowatching: see src/lib/cowatch/. Each peer's secret is made in its browser and never leaves these functions;
// the room's token, in its URL, is what lets someone join.

const secret = v.string();
const auth = { peer: v.id('cowatchPeers'), secret };

/** Only someone in a session with a film on and someone else to send it to or get it from may use the relay. */
export const relayAccess = internalQuery({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p, room } = await me(ctx, peer, secret);
		if (!p.online) throw new ConvexError('You are no longer in this session.');
		if (!room.film || !(await peersOf(ctx, room._id)).some((q) => q.online && q._id !== peer))
			throw new ConvexError('There’s nobody to connect to in this session.');
		return null;
	}
});

/** Optional relay access for session members, refreshed before new connections; never expose the signing secret. */
export const iceServers = action({
	args: auth,
	handler: async (ctx, a): Promise<IceServer[]> => {
		await ctx.runQuery(internal.cowatch.relayAccess, a);
		return iceServersFor(process.env.TURN_URLS, process.env.TURN_SECRET, a.peer);
	}
});

function cleanName(name: string) {
	return name.trim().replace(/\s+/g, ' ').slice(0, 40) || 'Someone';
}
const cleanHue = (hue: number) => (Number.isFinite(hue) ? ((Math.round(hue) % 360) + 360) % 360 : 220);
const cleanAngle = (angle: number) => (Number.isInteger(angle / 45) ? ((angle % 360) + 360) % 360 : 0);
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

async function me(ctx: QueryCtx, peer: Id<'cowatchPeers'>, s: string) {
	const p = await ctx.db.get(peer);
	if (!p || !sameSecret(p.secret, s)) throw new ConvexError('You are no longer in this session.');
	const room = await ctx.db.get(p.room);
	if (!room) throw new ConvexError('This session no longer exists.');
	return { p, room };
}
async function controller(ctx: QueryCtx, peer: Id<'cowatchPeers'>, s: string) {
	const r = await me(ctx, peer, s);
	if (!r.p.control) throw new ConvexError('You haven’t been given control of the player.');
	return r;
}

const peersOf = (ctx: QueryCtx, room: Id<'cowatchRooms'>) =>
	ctx.db.query('cowatchPeers').withIndex('by_room', (q) => q.eq('room', room)).collect();
const byToken = (ctx: QueryCtx, token: string) =>
	ctx.db.query('cowatchRooms').withIndex('by_token', (q) => q.eq('token', token)).unique();

/** A peer's tab closed or went quiet. Its row stays, so it keeps its name and control if it comes back. */
async function offline(ctx: MutationCtx, p: Doc<'cowatchPeers'>) {
	await ctx.db.patch(p._id, { online: false, parent: undefined, film: undefined, have: undefined, seed: undefined, persistent: undefined });
	for (const s of await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', p._id)).collect()) await ctx.db.delete(s._id);
	for (const kid of (await peersOf(ctx, p.room)).filter((k) => k.parent === p._id)) await ctx.db.patch(kid._id, { parent: undefined });
}

function newPeer(room: Id<'cowatchRooms'>, a: { peerSecret: string; name: string; hue: number; angle: number }, control: boolean) {
	return {
		room, secret: a.peerSecret, name: cleanName(a.name), hue: cleanHue(a.hue), angle: cleanAngle(a.angle), control, online: true,
		unreachable: false, joining: false, lag: 0, seen: Date.now()
	};
}

/** Start a session; its starter is its first controller. */
export const create = mutation({
	args: { token: secret, peerSecret: secret, ...look },
	handler: async (ctx, a) => {
		checkSecret(a.token);
		checkSecret(a.peerSecret);
		// Someone with a room's link could otherwise make its token ambiguous, and break it for everyone.
		if (await byToken(ctx, a.token)) throw new ConvexError('That session already exists.');
		const now = Date.now();
		const room = await ctx.db.insert('cowatchRooms', { token: a.token, paused: true, pos: 0, at: now, rate: 1, epoch: 0, ctrlTs: now });
		return ctx.db.insert('cowatchPeers', newPeer(room, a, true));
	}
});

export const join = mutation({
	args: { token: v.string(), peerSecret: secret, ...look },
	handler: async (ctx, a) => {
		checkSecret(a.peerSecret);
		const room = await byToken(ctx, a.token);
		if (!room) throw new ConvexError('There is no session at this address.');
		if ((await ctx.db.query('cowatchPeers').withIndex('by_room', (q) => q.eq('room', room._id)).take(MAX_PEERS)).length >= MAX_PEERS)
			throw new ConvexError('This session is full.');
		return ctx.db.insert('cowatchPeers', newPeer(room._id, a, false));
	}
});

/** Back after a reload, as the same person. False if this browser's row is gone, or (without `sameTab`) in use by
 * another of its tabs. */
export const rejoin = mutation({
	args: { ...auth, token: v.string(), sameTab: v.boolean() },
	handler: async (ctx, { peer, secret, token, sameTab }) => {
		const p = await ctx.db.get(peer);
		const room = await byToken(ctx, token);
		if (!p || !sameSecret(p.secret, secret) || p.room !== room?._id) return false;
		if (!sameTab && p.online && p.seen > Date.now() - STALE_MS) return false;
		await ctx.db.patch(peer, {
			online: true, seen: Date.now(), unreachable: false, joining: false, lag: 0,
			film: undefined, parent: undefined, have: undefined, seed: undefined, persistent: undefined
		});
		return true;
	}
});

export const rename = mutation({
	args: { ...auth, ...look },
	handler: async (ctx, { peer, secret, name, hue, angle }) => {
		await me(ctx, peer, secret);
		await ctx.db.patch(peer, { name: cleanName(name), hue: cleanHue(hue), angle: cleanAngle(angle) });
	}
});

/** The room as everyone sees it: the film, its playback, and who is here. */
export const room = query({
	args: { token: v.string() },
	handler: async (ctx, { token }) => {
		const room = await byToken(ctx, token);
		if (!room) return null;
		const peers = (await peersOf(ctx, room._id)).filter((p) => p.online).map(({ secret: _, said: _s, ...p }) => p);
		// Rooms from before kept the source's file name and fingerprint: nobody else needs them.
		const film = room.film && (({ name: _n, fp: _f, ...f }) => f)(room.film);
		return { ...room, film, peers };
	}
});

export const chat = query({
	args: { token: v.string() },
	handler: async (ctx, { token }) => {
		const room = await byToken(ctx, token);
		if (!room) return [];
		const msgs = await ctx.db.query('cowatchChat').withIndex('by_room', (q) => q.eq('room', room._id)).order('desc').take(300);
		return msgs.reverse().map((m) => ({ _id: m._id, at: m._creationTime, peer: m.peer, name: m.name, hue: m.hue, angle: m.angle, text: m.text, film: m.film, t: m.t }));
	}
});

export const say = mutation({
	args: { ...auth, text: v.string(), film: v.optional(v.string()), t: v.optional(v.number()) },
	handler: async (ctx, { peer, secret, text, film, t }) => {
		const { p } = await me(ctx, peer, secret);
		const body = text.trim().slice(0, 500);
		if (!body) return;
		const now = Date.now();
		if (p.said !== undefined && now - p.said < SAY_MS) throw new ConvexError('You’re sending messages too quickly.');
		await ctx.db.patch(peer, { said: now });
		await ctx.db.insert('cowatchChat', { room: p.room, peer, name: p.name, hue: p.hue, angle: p.angle, text: body, film: film?.slice(0, 64), t });
	}
});

/** The server's clock, for the browser to estimate its offset from it. */
export const clock = mutation({ args: {}, handler: () => Date.now() });

/** Every 15 s from each peer. Also marks peers that stopped sending it as gone. */
export const heartbeat = mutation({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const { p } = await me(ctx, peer, secret);
		const now = Date.now();
		await ctx.db.patch(peer, { seen: now, online: true });
		for (const q of await peersOf(ctx, p.room)) if (q.online && q.seen < now - STALE_MS) await offline(ctx, q);
	}
});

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
		// `name` and `fp`: sent by tabs from before they stayed in the source's browser; not kept.
		film: v.object({ id: secret, title: v.string(), size: v.number(), type: v.string(), duration: v.number(), name: v.optional(v.string()), fp: v.optional(v.string()) }),
		paused: v.boolean(),
		pos: v.number(),
		rate: v.number()
	},
	handler: async (ctx, { peer, secret, film, paused, pos, rate }) => {
		const { room } = await controller(ctx, peer, secret);
		checkSecret(film.id);
		if (!Number.isSafeInteger(film.size) || film.size <= 0 || film.size > MAX_FILM) throw new ConvexError('That film is too large to watch together.');
		if (!MEDIA_TYPE.test(film.type) || !Number.isFinite(film.duration) || film.duration < 0) throw new ConvexError('bad film');
		const now = Date.now();
		const { id, title, size, type, duration } = film;
		await ctx.db.patch(room._id, {
			film: { id, title: title.slice(0, 200), size, type: type.toLowerCase(), duration, source: peer },
			paused, pos, rate, at: now, epoch: room.epoch + 1, ctrlTs: now, acted: { peer, at: now }
		});
		await ctx.db.patch(peer, { film: film.id, parent: undefined, unreachable: false, have: 1, seed: true, persistent: false });
	}
});

/** The peer this one now gets film `film` from, or none while it looks for one. */
export const setParent = mutation({
	args: { ...auth, film: v.string(), parent: v.optional(v.id('cowatchPeers')) },
	handler: async (ctx, { peer, secret, film, parent }) => {
		const { p, room } = await me(ctx, peer, secret);
		if (!p.online || room.film?.id !== film) return; // A closed previous swarm can finish an in-flight presence update.
		if (parent) {
			const peers = await peersOf(ctx, p.room);
			const available = peers.filter((q) => q.online && q.seen >= Date.now() - STALE_MS);
			if (wouldCycle(peer, parent, peers)) throw new ConvexError('That peer gets the film through you.');
			if (depths(available, film, room.film.source).get(parent) == null)
				throw new ConvexError('That peer cannot currently provide this film.');
			if (available.filter((q) => q.parent === parent && q.film === film && q._id !== peer).length >= MAX_KIDS)
				throw new ConvexError('That peer is already sending to too many people.');
		}
		await ctx.db.patch(peer, {
			film, parent, unreachable: false,
			...(p.film !== film && { have: 0, seed: undefined, persistent: undefined })
		});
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

/** How much of its film this peer has got. */
export const have = mutation({
	args: { ...auth, film: v.string(), have: v.number(), seed: v.optional(v.boolean()), persistent: v.optional(v.boolean()) },
	handler: async (ctx, { peer, secret, film, have, seed, persistent }) => {
		const { p, room } = await me(ctx, peer, secret);
		if (!p.online || p.film !== film || room.film?.id !== film) return;
		if (!Number.isFinite(have)) throw new ConvexError('bad film availability');
		const amount = Math.min(1, Math.max(0, have));
		const complete = amount === 1 && (seed ?? p.seed ?? false);
		await ctx.db.patch(peer, { have: amount, seed: complete, persistent: persistent ?? p.persistent, ...(complete && { unreachable: false }) });
	}
});

/** How far behind the room this peer is, and whether it's still buffering to join. */
export const status = mutation({
	args: { ...auth, lag: v.number(), joining: v.boolean() },
	handler: async (ctx, { peer, secret, lag, joining }) => {
		await me(ctx, peer, secret);
		await ctx.db.patch(peer, { lag: Math.max(0, lag), joining, seen: Date.now() });
	}
});

/** Play, pause, seek or change speed for everyone. The latest input wins; inputs from the future are refused.
 * A pause is at the pausing controller's own position, which may be behind the room: peers past it stop where they are. */
export const control = mutation({
	args: { ...auth, ts: v.number(), paused: v.boolean(), pos: v.number(), rate: v.number(), seek: v.boolean() },
	handler: async (ctx, { peer, secret, ts, paused, pos, rate, seek }) => {
		const { room } = await controller(ctx, peer, secret);
		const now = Date.now();
		if (ts > now + FUTURE_MS) throw new ConvexError('That input is timestamped in the future. Is your clock right?');
		if (ts <= room.ctrlTs || ts < now - 10_000) return false; // a later input already won
		if (!Number.isFinite(pos) || pos < 0 || !(rate >= 0.25 && rate <= 4)) throw new ConvexError('bad playback state');
		// A play starts a moment from now, so everyone can start together. A speed change keeps the room's position.
		const at = !paused && room.paused ? Math.max(ts, now) + START_DELAY : ts;
		const keep = !seek && paused === room.paused && !paused;
		await ctx.db.patch(room._id, { paused, pos: keep ? position(room, ts) : pos, rate, at, ctrlTs: ts, epoch: room.epoch + (seek ? 1 : 0), acted: { peer, at: now } });
		return true;
	}
});

/** A controller gives someone control of the player, or takes it away. Someone here always keeps it. */
export const grant = mutation({
	args: { ...auth, target: v.id('cowatchPeers'), control: v.boolean() },
	handler: async (ctx, { peer, secret, target, control }) => {
		const { p } = await controller(ctx, peer, secret);
		const t = await ctx.db.get(target);
		if (!t || t.room !== p.room) throw new ConvexError('No such person in this session.');
		if (!control && !(await peersOf(ctx, p.room)).some((q) => q.control && q.online && q._id !== target))
			throw new ConvexError('Someone here has to keep control of the player.');
		await ctx.db.patch(target, { control });
		await ctx.db.patch(p.room, { acted: { peer, at: Date.now() } });
	}
});

export const signal = mutation({
	args: { ...auth, to: v.id('cowatchPeers'), data: v.string() },
	handler: async (ctx, { peer, secret, to, data }) => {
		const { p } = await me(ctx, peer, secret);
		const t = await ctx.db.get(to);
		if (!t || t.room !== p.room || !t.online) return;
		if (data.length > 64_000) throw new ConvexError('signal too large');
		await ctx.db.insert('cowatchSignals', { room: p.room, to, from: peer, data });
	}
});

export const signals = query({
	args: auth,
	handler: async (ctx, { peer, secret }) => {
		const p = await ctx.db.get(peer);
		if (!p || !sameSecret(p.secret, secret)) return [];
		return (await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', peer)).collect())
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

const SWEEP_ROOMS = 25, DROP_ROWS = 1000; // per transaction, so no one room (or many) can exceed its limits

/** Hourly: mark peers whose tabs closed without saying so as gone, and delete sessions nobody has been in for a
 * month. A page of rooms at a time, each page scheduling the next. */
export const sweep = internalMutation({ args: {}, handler: (ctx) => sweepFrom(ctx, null) });
export const sweepMore = internalMutation({ args: { cursor: v.string() }, handler: (ctx, { cursor }) => sweepFrom(ctx, cursor) });
async function sweepFrom(ctx: MutationCtx, cursor: string | null) {
	const now = Date.now();
	const page = await ctx.db.query('cowatchRooms').paginate({ numItems: SWEEP_ROOMS, cursor });
	for (const room of page.page) {
		const peers = await ctx.db.query('cowatchPeers').withIndex('by_room', (q) => q.eq('room', room._id)).take(DROP_ROWS);
		// offline() reads the whole room: one that big is only ever dropped.
		if (peers.length < DROP_ROWS) for (const p of peers) if (p.online && p.seen < now - STALE_MS) await offline(ctx, p);
		if (Math.max(room._creationTime, ...peers.map((p) => p.seen)) <= now - KEEP_MS)
			await ctx.scheduler.runAfter(0, internal.cowatch.dropRoom, { room: room._id });
	}
	if (!page.isDone) await ctx.scheduler.runAfter(0, internal.cowatch.sweepMore, { cursor: page.continueCursor });
}

/** Delete a session: its chat, signals and peers DROP_ROWS at a time, then the room. */
export const dropRoom = internalMutation({
	args: { room: v.id('cowatchRooms') },
	handler: async (ctx, { room }) => {
		if (!(await ctx.db.get(room))) return; // dropped already
		let left = DROP_ROWS;
		for (const m of await ctx.db.query('cowatchChat').withIndex('by_room', (q) => q.eq('room', room)).take(left)) { await ctx.db.delete(m._id); left--; }
		for (const p of await ctx.db.query('cowatchPeers').withIndex('by_room', (q) => q.eq('room', room)).take(left)) {
			const signals = await ctx.db.query('cowatchSignals').withIndex('by_to', (q) => q.eq('to', p._id)).take(left);
			for (const s of signals) await ctx.db.delete(s._id);
			left -= signals.length;
			if (left <= 0) break;
			await ctx.db.delete(p._id);
			left--;
		}
		if (left > 0) await ctx.db.delete(room);
		else await ctx.scheduler.runAfter(0, internal.cowatch.dropRoom, { room });
	}
});
