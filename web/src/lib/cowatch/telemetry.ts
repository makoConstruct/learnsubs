import type { Card } from './cards';
import type { Nat } from './overlay';
import type { Diagnostic, Reach } from './webrtc';

/** What this browser's links show of the peers it is connected to (Telemetry.svelte). Rates are measured here, from
 * the bytes each link has carried; nothing is asked of other peers. */
export type Peering = 'neighbour' | 'parent' | 'child';
/** `ip`: the families the peer reaches the internet in, as its candidates show; `buffer`: seconds of film it holds without
 * a gap from where it plays, where this peer knows its pieces (a mesh neighbour). */
export type LinkTelemetry = Readonly<{ peer: string; kind: Peering; lanes: number; bytesIn: number; bytesOut: number; path?: Diagnostic['pair']; ip?: Reach; buffer?: number }>;
/** `nats`: each peer's NAT class, where this peer has been told it (the mesh's hellos and gossip); `nat` and `buffer`,
 * its own; `cards`: the other peers' cards it holds (cards.ts). */
export type Telemetry = Readonly<{ at: number; links: readonly LinkTelemetry[]; nats: Readonly<Record<string, Nat>>; nat?: Nat; buffer?: number; cards: readonly Card[] }>;
type Counted = { bytesIn: number; bytesOut: number; path?: Diagnostic['pair']; ip?: Reach };

/** A peer's links (its lanes; the first carries the path and what its candidates showed) as one entry. */
export function linkTelemetry(peer: string, kind: Peering, lanes: readonly Counted[], buffer?: number): LinkTelemetry {
	let bytesIn = 0, bytesOut = 0;
	for (const l of lanes) { bytesIn += l.bytesIn; bytesOut += l.bytesOut; }
	const path = lanes[0]?.path, ip = lanes[0]?.ip;
	return { peer, kind, lanes: lanes.length, bytesIn, bytesOut, ...(path && { path }), ...(ip && { ip }), ...(buffer !== undefined && { buffer }) };
}

/** Seconds of film peer `id` holds without a gap from where it plays, as far as this peer knows: its own count; a
 * neighbour's from the pieces it has said it has; anyone else's from their card. */
export function peerBuffer(t: Telemetry, id: string, me: string | null): number | undefined {
	return id === me ? t.buffer : (t.links.find((l) => l.peer === id)?.buffer ?? t.cards.find((c) => c.id === id)?.buffer);
}
/** The least any of `peers` holds (peerBuffer); undefined with no peers, or while one's isn't known. */
export function leastBuffer(t: Telemetry, peers: readonly string[], me: string | null): number | undefined {
	let least: number | undefined;
	for (const id of peers) {
		const b = peerBuffer(t, id, me);
		if (b === undefined) return undefined;
		if (least === undefined || b < least) least = b;
	}
	return least;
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
