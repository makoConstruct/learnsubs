import type { Nat } from './overlay';
import type { Diagnostic } from './webrtc';

/** What this browser's links show of the peers it is connected to (Telemetry.svelte). Rates are measured here, from
 * the bytes each link has carried; nothing is asked of other peers. */
export type Peering = 'neighbour' | 'parent' | 'child';
export type LinkTelemetry = Readonly<{ peer: string; kind: Peering; lanes: number; bytesIn: number; bytesOut: number; path?: Diagnostic['pair'] }>;
/** `nats`: each peer's NAT class, where this peer has been told it (the mesh's hellos and gossip); `nat`, its own. */
export type Telemetry = Readonly<{ at: number; links: readonly LinkTelemetry[]; nats: Readonly<Record<string, Nat>>; nat?: Nat }>;
type Counted = { bytesIn: number; bytesOut: number; path?: Diagnostic['pair'] };

/** A peer's links (its lanes; the first carries the path) as one entry. */
export function linkTelemetry(peer: string, kind: Peering, lanes: readonly Counted[]): LinkTelemetry {
	let bytesIn = 0, bytesOut = 0;
	for (const l of lanes) { bytesIn += l.bytesIn; bytesOut += l.bytesOut; }
	const path = lanes[0]?.path;
	return { peer, kind, lanes: lanes.length, bytesIn, bytesOut, ...(path && { path }) };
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
