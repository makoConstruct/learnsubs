import type { Card } from './cards';
import type { Nat } from './overlay';
import type { Diagnostic, Reach } from './webrtc';

/** What this browser's links show of the peers it is connected to (Telemetry.svelte). Rates are measured here, from
 * the bytes each link has carried; nothing is asked of other peers. `ip`: the families the peer reaches the internet in, as its candidates show; `buffer`: seconds of film it holds without
 * a gap from where it plays, where this peer knows its pieces (a mesh neighbour). */
export type LinkTelemetry = Readonly<{ peer: string; lanes: number; bytesIn: number; bytesOut: number; path?: Diagnostic['pair']; ip?: Reach; buffer?: number }>;
/** `nats`: each peer's NAT class, where this peer has been told it (the mesh's hellos and gossip); `nat` and `buffer`,
 * its own; `cards`: the other peers' cards it holds (cards.ts). */
export type Telemetry = Readonly<{ at: number; links: readonly LinkTelemetry[]; nats: Readonly<Record<string, Nat>>; nat?: Nat; buffer?: number; cards: readonly Card[] }>;
type Counted = { bytesIn: number; bytesOut: number; path?: Diagnostic['pair']; ip?: Reach };

/** A peer's links (its lanes; the first carries the path and what its candidates showed) as one entry. */
export function linkTelemetry(peer: string, lanes: readonly Counted[], buffer?: number): LinkTelemetry {
	let bytesIn = 0, bytesOut = 0;
	for (const l of lanes) { bytesIn += l.bytesIn; bytesOut += l.bytesOut; }
	const path = lanes[0]?.path, ip = lanes[0]?.ip;
	return { peer, lanes: lanes.length, bytesIn, bytesOut, ...(path && { path }), ...(ip && { ip }), ...(buffer !== undefined && { buffer }) };
}

/** Seconds of film peer `id` holds without a gap from where it plays, as far as this peer knows: its own count; a
 * neighbour's from the pieces it has said it has; anyone else's from their card. */
export function peerBuffer(t: Telemetry, id: string, me: string | null): number | undefined {
	return id === me ? t.buffer : (t.links.find((l) => l.peer === id)?.buffer ?? t.cards.find((c) => c.id === id)?.buffer);
}
/** Where the session can play to together, on this peer's timeline (`at`, where its video plays): `ahead`, as far as
 * every one of `peers` holds film without a gap (the least of each one's position plus what it holds, peerBuffer); or,
 * where one has fallen behind `at` further than it holds, `behind`: where the furthest back of those plays. Each plays
 * its `lag` behind the room. Undefined with no peers, or while one's buffer isn't known. */
export type Shared = { ahead: number } | { behind: number };
export function shared(t: Telemetry, peers: readonly { id: string; lag: number }[], me: string | null, at: number): Shared | undefined {
	if (!peers.length) return undefined;
	const mine = peers.find((p) => p.id === me)?.lag ?? 0;
	let ahead = Infinity, behind = Infinity;
	for (const p of peers) {
		const held = peerBuffer(t, p.id, me);
		if (held === undefined) return undefined;
		const from = p.id === me ? at : at + mine - p.lag;
		ahead = Math.min(ahead, from + held);
		if (from + held < at) behind = Math.min(behind, from);
	}
	return behind < at ? { behind } : { ahead };
}

export type Rate = { down: number; up: number };
/** Bits per second each peer sent here (`down`) and was sent (`up`) between two snapshots, and their sums. A lane that
 * closed takes its bytes out of the count: that reads as nothing, not as negative. */
export function rates(before: Telemetry | null, after: Telemetry): { peers: Map<string, Rate>; total: Rate } {
	const peers = new Map<string, Rate>(), total = { down: 0, up: 0 }, s = before ? (after.at - before.at) / 1000 : 0;
	if (!before || s <= 0) return { peers, total };
	const was = new Map(before.links.map((l) => [l.peer, l]));
	for (const l of after.links) {
		const p = was.get(l.peer);
		if (!p) continue;
		const r = { down: Math.max(0, l.bytesIn - p.bytesIn) * 8 / s, up: Math.max(0, l.bytesOut - p.bytesOut) * 8 / s };
		peers.set(l.peer, r);
		total.down += r.down;
		total.up += r.up;
	}
	return { peers, total };
}

/** Seconds of film from `from` held without a gap: from the piece holding the byte `from` plays at to the first one
 * missing (the rest of the film if none is), timed by the film's index or bitrate (`timeAt`). Undefined without a
 * position for `from` (`byteAt`). */
export function buffered(o: { from: number; duration: number; count: number; piece: number; has: (i: number) => boolean;
	byteAt: (seconds: number) => number | null; timeAt: (byte: number) => number }): number | undefined {
	const byte = o.byteAt(o.from);
	if (byte === null) return undefined;
	let i = Math.floor(byte / o.piece);
	while (i < o.count && o.has(i)) i++;
	return Math.max(0, (i >= o.count ? o.duration : o.timeAt(i * o.piece)) - o.from);
}
