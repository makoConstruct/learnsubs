// The request gate, kept apart from console-proxy.ts so refused requests never load the Convex client code.
// Why a request must be refused, or null. Localhost only, same-origin only, JSON only.
export function check(req: { method: string; headers: Record<string, string | undefined>; remoteAddress?: string }, port: number): string | null {
	if (req.remoteAddress !== undefined && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.remoteAddress)) return 'not a local connection';
	if (req.method !== 'POST') return 'method not allowed';
	const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
	if (!hosts.includes(req.headers.host ?? '')) return 'bad host';
	const origin = req.headers.origin;
	if (origin !== undefined && !hosts.some(h => origin === `http://${h}`)) return 'bad origin';
	if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return 'content type must be application/json';
	return null;
}
