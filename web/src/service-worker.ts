/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { byteRange, streamHeaders } from './lib/cowatch/streaming';

// Cowatching: serves /cowatch-stream/<nonce>/<name> to the <video> of the page that made it, with bytes the page
// gets from other peers (src/lib/cowatch/stream.ts). The console's push notifications (convex/push.ts) arrive here
// too: /console subscribes this worker's registration. Everything else goes to the network untouched.
const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', () => sw.skipWaiting());
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()));

// Which tab streams each nonce: stream.ts posts its nonce at once and with every keepalive (an event keeps a
// streaming worker running, and a restarted worker learns the nonces again).
const streams = new Map<string, string>();
const boot = crypto.randomUUID(); // this life of the worker: told to the streaming tab, for its log of a stuck video
sw.addEventListener('message', (e) => {
	const d = e.data, from = e.source;
	if (typeof d?.stream === 'string' && from && 'id' in from) {
		streams.delete(d.stream);
		streams.set(d.stream, from.id);
		while (streams.size > 64) streams.delete(streams.keys().next().value!);
		from.postMessage({ boot });
	} else if (typeof d?.unstream === 'string') streams.delete(d.unstream);
});

sw.addEventListener('fetch', (e) => {
	const url = new URL(e.request.url);
	if (url.origin === location.origin && url.pathname.startsWith('/cowatch-stream/')) e.respondWith(serve(e, url));
});

async function streamer(e: FetchEvent, nonce: string): Promise<Client | undefined> {
	const owner = streams.get(nonce);
	const client = (owner && (await sw.clients.get(owner))) || (e.clientId && (await sw.clients.get(e.clientId))) || undefined;
	if (client) return client;
	// Not heard from yet: only a lone cowatching tab can be the one.
	const tabs = (await sw.clients.matchAll({ type: 'window' })).filter((c) => new URL(c.url).searchParams.has('cowatch'));
	return tabs.length === 1 ? tabs[0] : undefined;
}

async function serve(e: FetchEvent, url: URL) {
	const nonce = url.pathname.split('/')[2];
	const size = Number(url.searchParams.get('size'));
	const range = byteRange(e.request.headers.get('range'), size);
	if (!range) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${Number.isSafeInteger(size) ? size : '*'}` } });
	const { start, end } = range;

	const client = await streamer(e, nonce);
	if (!client) return new Response('no page to stream from', { status: 503 });
	const { port1, port2 } = new MessageChannel();
	client.postMessage({ cowatch: nonce, start, end }, [port2]);

	const body = new ReadableStream<Uint8Array>({
		pull: (ctrl) =>
			new Promise<void>((res) => {
				port1.onmessage = ({ data }) => {
					if (data.data) ctrl.enqueue(new Uint8Array(data.data));
					else {
						port1.close();
						if (data.done) ctrl.close();
						else ctrl.error(new Error(data.error));
					}
					res();
				};
				port1.postMessage('pull');
			}),
		cancel: () => { port1.postMessage('cancel'); port1.close(); }
	});
	return new Response(body, { status: range.partial ? 206 : 200, headers: streamHeaders(url.searchParams.get('type'), start, end, size) });
}

sw.addEventListener('push', (e) => {
	let d: { title?: string; body?: string; tag?: string; url?: string } = {};
	try { d = e.data?.json() ?? {}; } catch { /* not JSON: the default notification */ }
	e.waitUntil(sw.registration.showNotification(d.title ?? 'learnsubs', { body: d.body ?? '', tag: d.tag, data: { url: d.url ?? '/console' } }));
});

sw.addEventListener('notificationclick', (e) => {
	e.notification.close();
	// /console exists only on the local console: anywhere else (the public site) open the home page.
	const local = ['localhost', '127.0.0.1'].includes(self.location.hostname), home = local ? '/console' : '/';
	let url = local ? new URL(e.notification.data?.url ?? home, location.origin) : new URL(home, location.origin);
	if (url.origin !== location.origin) url = new URL(home, location.origin);
	e.waitUntil(
		sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
			const w = ws.find((w) => w.url === url.href);
			return w ? w.focus() : sw.clients.openWindow(url.href);
		})
	);
});
