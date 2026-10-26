import type { FilmSwarm } from './network';
import { VIDEO } from './swarm';
import { streamType } from './streaming';
import { t } from '../i18n/index.svelte';

/** A URL the <video> can play while the film arrives from other peers: the service worker (src/service-worker.ts)
 * answers its range requests with bytes this page reads from the swarm. */
export async function streamUrl(swarm: Pick<FilmSwarm, 'welcome' | 'read'>): Promise<{ url: string; stop: () => void }> {
	const sw = navigator.serviceWorker;
	if (!sw) throw new Error(t('cowatch.stream.noServiceWorker'));
	await sw.ready;
	if (!sw.controller) {
		// The first visit: the worker was just installed and claims this page in a moment.
		await new Promise<void>((res, rej) => {
			sw.addEventListener('controllerchange', () => res(), { once: true });
			setTimeout(() => rej(new Error(t('cowatch.stream.workerNotStarted'))), 8000);
		});
	}
	const nonce = crypto.randomUUID();
	const size = swarm.welcome!.sizes[VIDEO];
	const onmessage = (e: MessageEvent) => {
		if (e.data?.cowatch !== nonce) return;
		const port = e.ports[0];
		let pos: number = e.data.start;
		const end: number = e.data.end;
		port.onmessage = async ({ data }) => {
			if (data === 'cancel') return port.close();
			if (pos > end) return port.postMessage({ done: true });
			try {
				const bytes = await swarm.read(VIDEO, pos, end);
				pos += bytes.length;
				port.postMessage({ data: bytes.buffer }, [bytes.buffer]);
			} catch (err) {
				port.postMessage({ error: (err as Error).message });
			}
		};
	};
	sw.addEventListener('message', onmessage);
	sw.startMessages();
	// Tells the worker which tab streams this nonce, and keeps it running.
	const announce = () => sw.controller?.postMessage({ stream: nonce });
	announce();
	const keepalive = setInterval(announce, 10_000);
	const { type, name } = swarm.welcome!.video;
	return {
		url: `/cowatch-stream/${nonce}/${encodeURIComponent(name)}?size=${size}&type=${encodeURIComponent(streamType(type))}`,
		stop: () => { sw.removeEventListener('message', onmessage); clearInterval(keepalive); sw.controller?.postMessage({ unstream: nonce }); }
	};
}
