import type { Film, PeerRow } from './session.svelte';
import { t } from '../i18n/index.svelte';

type PeerStatus = Readonly<Pick<PeerRow, '_id' | 'film' | 'unreachable' | 'joining' | 'lag' | 'have' | 'seed'>>;

/** Playback synchrony and reusable film availability are separate, visible to everyone in the room. */
export function peerStatus(peer: PeerStatus, film: Readonly<Pick<Film, 'id' | 'source'>> | null): string {
	if (!film) return '';
	if (peer._id === film.source) return t('cowatch.peer.hasFilm');
	if (peer.unreachable) return t('cowatch.peer.connectionFailed');
	const playback = peer.joining ? t('cowatch.peer.joining') : peer.lag >= 0.5 ? t('cowatch.peer.behind', { lag: peer.lag.toFixed(1) }) : t('cowatch.peer.inStep');
	const copy = peer.film !== film.id ? '' : peer.seed ? t('cowatch.peer.fullSeed') : peer.have != null ? t('cowatch.peer.cached', { percent: Math.floor(peer.have * 100) }) : '';
	return copy ? t('cowatch.peer.withCopy', { playback, copy }) : playback;
}
