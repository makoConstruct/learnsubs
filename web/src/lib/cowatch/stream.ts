import type { FilmSwarm } from './network';
import { VIDEO } from './swarm';
import { streamType } from './streaming';
import { t } from '../i18n/index.svelte';

type StreamRead = { start: number; pos: number; end: number; opened: number; pulled: number; reading: boolean; error: string | null };

/** `f` every `ms`, from a worker's timer: a hidden page's own may run once a minute, and the service worker stops after 30
 * s without an event. The page's own timer if a worker can't be had. */
function every(ms: number, f: () => void): () => void {
	try {
		const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }));
		const worker = new Worker(url);
		URL.revokeObjectURL(url);
		worker.onmessage = f;
		return () => worker.terminate();
	} catch {
		const timer = setInterval(f, ms);
		return () => clearInterval(timer);
	}
}

/** A URL the <video> can play while the film arrives from other peers: the service worker (src/service-worker.ts)
 * answers its range requests with bytes this page reads from the swarm. */
export async function streamUrl(swarm: Pick<FilmSwarm, 'welcome' | 'read'>): Promise<{ url: string; state: () => unknown; stop: () => void }> {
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
	// For the log when a video gets stuck (Session.reconcile): the worker's lives, and the reads still open. One the worker
	// lost when it stopped is never cancelled, so it stays here with its last pull long ago.
	const boots = new Set<string>();
	const reads = new Set<StreamRead>();
	const onmessage = (e: MessageEvent) => {
		if (typeof e.data?.boot === 'string') boots.add(e.data.boot);
		if (e.data?.cowatch !== nonce) return;
		const port = e.ports[0];
		let pos: number = e.data.start;
		const end: number = e.data.end;
		const read: StreamRead = { start: pos, pos, end, opened: performance.now(), pulled: 0, reading: false, error: null };
		reads.add(read);
		while (reads.size > 8) reads.delete(reads.values().next().value!);
		const given = new AbortController(); // the video gave the request up (a seek): what it was reading needn't come first
		port.onmessage = async ({ data }) => {
			if (data === 'cancel') { reads.delete(read); given.abort(); return port.close(); }
			read.pulled = performance.now();
			if (pos > end) { reads.delete(read); return port.postMessage({ done: true }); }
			read.reading = true;
			try {
				const bytes = await swarm.read(VIDEO, pos, end, pos === read.start, given.signal);
				pos += bytes.length;
				read.pos = pos;
				port.postMessage({ data: bytes.buffer }, [bytes.buffer]);
			} catch (err) {
				read.error = (err as Error).message;
				port.postMessage({ error: (err as Error).message });
			} finally { read.reading = false; }
		};
	};
	sw.addEventListener('message', onmessage);
	sw.startMessages();
	// Tells the worker which tab streams this nonce, and keeps it running.
	const announce = () => sw.controller?.postMessage({ stream: nonce });
	announce();
	const stopBeat = every(10_000, announce);
	const { type } = swarm.welcome!.video;
	return {
		url: `/cowatch-stream/${nonce}?size=${size}&type=${encodeURIComponent(streamType(type))}`,
		state: () => {
			const now = performance.now();
			return { workerBoots: boots.size, controlled: !!sw.controller, reads: [...reads].map((r) => ({ ...r, opened: Math.round(now - r.opened), pulled: r.pulled && Math.round(now - r.pulled) })) };
		},
		stop: () => { sw.removeEventListener('message', onmessage); stopBeat(); sw.controller?.postMessage({ unstream: nonce }); }
	};
}
