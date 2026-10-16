/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Only for cowatching: serves /cowatch-stream/<nonce>/<name> to the <video> of the page that made it, with bytes
// the page gets from other peers (src/lib/cowatch/stream.ts). Everything else goes to the network untouched.
const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', () => sw.skipWaiting());
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()));
sw.addEventListener('message', () => {}); // the page's keepalive: an event keeps a streaming worker running

sw.addEventListener('fetch', (e) => {
	const url = new URL(e.request.url);
	if (url.origin === location.origin && url.pathname.startsWith('/cowatch-stream/')) e.respondWith(serve(e, url));
});

async function serve(e: FetchEvent, url: URL) {
	const nonce = url.pathname.split('/')[2];
	const size = Number(url.searchParams.get('size'));
	const type = url.searchParams.get('type') || 'video/mp4';
	const range = /bytes=(\d*)-(\d*)/.exec(e.request.headers.get('range') ?? '');
	let start = 0, end = size - 1;
	if (range?.[1]) {
		start = Number(range[1]);
		if (range[2]) end = Math.min(Number(range[2]), size - 1);
	} else if (range?.[2]) start = Math.max(0, size - Number(range[2]));
	if (start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });

	let client = e.clientId ? await sw.clients.get(e.clientId) : undefined;
	client ??= (await sw.clients.matchAll({ type: 'window' })).find((c) => new URL(c.url).searchParams.has('cowatch'));
	if (!client) return new Response('no page to stream from', { status: 503 });
	const { port1, port2 } = new MessageChannel();
	client.postMessage({ cowatch: nonce, start, end }, [port2]);

	const body = new ReadableStream<Uint8Array>({
		pull: (ctrl) =>
			new Promise<void>((res) => {
				port1.onmessage = ({ data }) => {
					if (data.data) ctrl.enqueue(new Uint8Array(data.data));
					else if (data.done) ctrl.close();
					else ctrl.error(new Error(data.error));
					res();
				};
				port1.postMessage('pull');
			}),
		cancel: () => port1.postMessage('cancel')
	});
	const headers = {
		'content-type': type,
		'content-length': String(end - start + 1),
		'accept-ranges': 'bytes',
		'content-range': `bytes ${start}-${end}/${size}`
	};
	return new Response(body, { status: range ? 206 : 200, headers });
}
