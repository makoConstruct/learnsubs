// The site's Worker: the static build (ASSETS); /api/email-link, which passes a sign-in link request on to Convex
// with the caller's IP (convex/http.ts /auth/email-link): Convex can't see it, and convex/signins.ts limits by it; and
// /media/samples/*, the films we host (src/lib/samples.ts), from R2.
interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	CONVEX_SITE_URL?: string;
	EMAIL_LINK_SECRET?: string;
	MEDIA?: Bucket;
}

/** What this Worker uses of an R2 bucket binding. */
type Stored = { size: number; httpEtag: string; range?: { offset?: number; length?: number; suffix?: number }; writeHttpMetadata(headers: Headers): void };
interface Bucket {
	head(key: string): Promise<Stored | null>;
	get(key: string, options?: { range?: Headers }): Promise<(Stored & { body: ReadableStream }) | null>;
}

/** A sample film, or its head, from the bucket's samples/ and nothing else in it: with a Range header, that part. */
async function media(request: Request, bucket: Bucket | undefined, name: string): Promise<Response> {
	if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
	if (!bucket || !/^[a-z0-9-]+\.mp4$/.test(name)) return new Response(null, { status: 404 });
	const key = `samples/${name}`, ranged = request.headers.has('range');
	const object = request.method === 'HEAD' ? await bucket.head(key) : await bucket.get(key, ranged ? { range: request.headers } : undefined);
	if (!object) return new Response(null, { status: 404 });
	const headers = new Headers();
	object.writeHttpMetadata(headers);
	headers.set('etag', object.httpEtag);
	headers.set('accept-ranges', 'bytes');
	headers.set('cache-control', 'public, max-age=86400');
	const body = request.method === 'HEAD' ? null : (object as Stored & { body: ReadableStream }).body, { size, range } = object;
	if (!ranged || !range) {
		headers.set('content-length', String(size));
		return new Response(body, { headers });
	}
	const offset = range.suffix !== undefined ? size - range.suffix : range.offset ?? 0;
	const length = range.suffix !== undefined ? range.suffix : range.length ?? size - offset;
	headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${size}`);
	headers.set('content-length', String(length));
	return new Response(body, { status: 206, headers });
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname.startsWith('/media/samples/')) return media(request, env.MEDIA, url.pathname.slice('/media/samples/'.length));
		if (url.pathname !== '/api/email-link') return env.ASSETS.fetch(request);
		if (request.method !== 'POST') return new Response(null, { status: 405 });
		if (!env.CONVEX_SITE_URL || !env.EMAIL_LINK_SECRET) return new Response('sign-in links are not set up', { status: 503 });
		const ip = request.headers.get('cf-connecting-ip');
		const { email, locale, wait } = await request.json().catch(() => ({})) as { email?: unknown; locale?: unknown; wait?: unknown };
		if (!ip || typeof email !== 'string' || typeof locale !== 'string') return new Response('bad request', { status: 400 });
		const res = await fetch(`${env.CONVEX_SITE_URL}/auth/email-link`, {
			method: 'POST',
			headers: { authorization: `Bearer ${env.EMAIL_LINK_SECRET}`, 'content-type': 'application/json' },
			body: JSON.stringify({ email, ip, locale, wait })
		});
		return new Response(null, { status: res.status === 204 || res.status === 429 || res.status === 400 ? res.status : 502 });
	}
};
