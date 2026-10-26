import type { Film, PeerRow } from './session.svelte';
import { t } from '../i18n/index.svelte';

type PeerStatus = Readonly<Pick<PeerRow, '_id' | 'film' | 'unreachable' | 'joining' | 'lag' | 'readyAt'>>;

/** Seconds as m:ss, or h:mm:ss. */
export function clock(s: number): string {
	const n = Math.max(0, Math.ceil(s)), h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, ss = String(n % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Playback synchrony, whether the peer is too slow yet to play to the end without running out, and how much of the
 * film a peer has, visible to everyone in the room. `now`: the server's clock; `share`: how much of the film the peer
 * has as far as this one knows (Session.progress), if it does; `seed`: others can get all of it there (Session.seed),
 * which a whole copy kept only in memory isn't. */
export function peerStatus(peer: PeerStatus, film: Readonly<Pick<Film, 'id' | 'source'>> | null, now: number, share: number | undefined, seed = share === 1): string {
	if (!film) return '';
	if (peer._id === film.source) return t('cowatch.peer.hasFilm');
	if (peer.unreachable) return t('cowatch.peer.connectionFailed');
	const join = (playback: string, copy: string) => (copy ? t('cowatch.peer.withCopy', { playback, copy }) : playback);
	const playback = peer.joining ? t('cowatch.peer.joining') : peer.lag >= 0.5 ? t('cowatch.peer.behind', { lag: peer.lag.toFixed(1) }) : t('cowatch.peer.inStep');
	const ours = peer.film === film.id;
	const slow = !ours || seed || peer.readyAt === undefined ? '' : peer.readyAt === null ? t('cowatch.peer.slow')
		: peer.readyAt > now ? t('cowatch.peer.slowReady', { time: clock((peer.readyAt - now) / 1000) }) : '';
	const copy = !ours || share === undefined ? '' : seed ? t('cowatch.peer.fullSeed') : t('cowatch.peer.cached', { percent: Math.floor(share * 100) });
	return join(join(playback, slow), copy);
}
