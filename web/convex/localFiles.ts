import type { R2 } from '@convex-dev/r2';

// In place of R2 for generation on this machine (scripts/local-generation): the R2 calls the backend makes, on the
// objects learnsubs/local_runner.py keeps. Everything else only sends HTTP to the URLs these give.

/** The local runner's address, when this is a local backend that was given one. Never on a deployed one. */
export function localFilesUrl(env: Record<string, string | undefined>): string | null {
	const site = env.CONVEX_SITE_URL ?? '', files = env.LOCAL_FILES_URL;
	return files && /^http:\/\/(127\.0\.0\.1|localhost):/.test(site) && /^http:\/\/127\.0\.0\.1:\d+$/.test(files) ? files : null;
}

export function localFiles(base: string) {
	const url = (key: string) => `${base}/files/${key.split('/').map(encodeURIComponent).join('/')}`;
	const files = {
		getUrl: async (key: string) => url(key),
		generateUploadUrl: async (key: string = crypto.randomUUID()) => ({ key, url: url(key) }),
		deleteObject: async () => {}, // the folder is disposable, and a mutation couldn't reach it
		store: async (_ctx: unknown, file: Uint8Array<ArrayBuffer>, opts: { key: string; type?: string }) => {
			const res = await fetch(url(opts.key), { method: 'PUT', body: file, ...(opts.type && { headers: { 'content-type': opts.type } }) });
			if (!res.ok) throw new Error(`the local runner answered ${res.status}`);
			return opts.key;
		}
	};
	return files as unknown as R2;
}
