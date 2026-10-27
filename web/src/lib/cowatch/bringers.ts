import type { PeerRow } from './session.svelte';

/** Who brings a relay among the room's (online) peers, as a key that changes exactly when that set does. */
export function bringerKey(peers: readonly Readonly<Pick<PeerRow, '_id' | 'control' | 'relay'>>[]): string {
	return peers.filter((p) => p.control && p.relay).map((p) => p._id).sort().join(',');
}
