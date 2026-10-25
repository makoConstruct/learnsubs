// The site's Worker: the static build (ASSETS), and /api/email-link, which passes a sign-in link request on to Convex
// with the caller's IP (convex/http.ts /auth/email-link): Convex can't see it, and convex/signins.ts limits by it.
interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	CONVEX_SITE_URL?: string;
	EMAIL_LINK_SECRET?: string;
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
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
