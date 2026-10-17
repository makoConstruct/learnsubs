import type { Film, PeerRow } from './session.svelte';

type PeerStatus = Readonly<Pick<PeerRow, '_id' | 'film' | 'unreachable' | 'joining' | 'lag' | 'have' | 'seed'>>;

/** Playback synchrony and reusable film availability are separate, visible to everyone in the room. */
export function peerStatus(peer: PeerStatus, film: Readonly<Pick<Film, 'id' | 'source'>> | null): string {
	if (!film) return '';
	if (peer._id === film.source) return 'has the film';
	if (peer.unreachable) return 'connection failed';
	const playback = peer.joining ? 'joining…' : peer.lag >= 0.5 ? `${peer.lag.toFixed(1)} s behind` : 'in step';
	const copy = peer.film !== film.id ? '' : peer.seed ? 'full seed' : peer.have != null ? `cached ${Math.floor(peer.have * 100)}%` : '';
	return copy ? `${playback} · ${copy}` : playback;
}
