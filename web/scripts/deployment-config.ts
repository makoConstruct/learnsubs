/** Production retains its defaults; other backends must name both web destinations.
 * Read this before any release side effects, including initializing the library key. */
export function deploymentConfig(env: NodeJS.ProcessEnv) {
	const site = env.LEARNSUBS_SITE_URL?.trim() || undefined;
	const config = env.LEARNSUBS_WRANGLER_CONFIG?.trim() || undefined;
	const production = env.PUBLIC_CONVEX_URL === 'https://usable-guineapig-437.convex.cloud';
	if ((!production || site || config) && (!site || !config)) {
		throw new Error('Set both LEARNSUBS_SITE_URL and LEARNSUBS_WRANGLER_CONFIG for an independent deployment.');
	}
	let url: URL;
	try { url = new URL(site ?? 'https://learnsubs.dreamshrine.org'); }
	catch { throw new Error('LEARNSUBS_SITE_URL must be an HTTPS origin.'); }
	if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
		throw new Error('LEARNSUBS_SITE_URL must be an HTTPS origin without credentials, path, query, or fragment.');
	}
	return { siteUrl: url.origin, wranglerConfig: config ?? 'wrangler.jsonc' };
}
