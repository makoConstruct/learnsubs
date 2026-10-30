import { afterEach, describe, expect, it, vi } from 'vitest';
import { localFiles, localFilesUrl } from './localFiles';

const LOCAL = { CONVEX_SITE_URL: 'http://127.0.0.1:3211', LOCAL_FILES_URL: 'http://127.0.0.1:3299' };

describe('local files, in place of R2', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('are only used by a local backend, given a loopback address', () => {
		expect(localFilesUrl(LOCAL)).toBe('http://127.0.0.1:3299');
		expect(localFilesUrl({ ...LOCAL, CONVEX_SITE_URL: 'http://localhost:3211' })).toBe('http://127.0.0.1:3299');
		expect(localFilesUrl({ ...LOCAL, CONVEX_SITE_URL: 'https://usable-guineapig-437.convex.site' })).toBeNull();
		expect(localFilesUrl({ ...LOCAL, CONVEX_SITE_URL: 'http://127.0.0.1.example.com:3211' })).toBeNull();
		expect(localFilesUrl({ ...LOCAL, LOCAL_FILES_URL: 'https://attacker.example' })).toBeNull();
		expect(localFilesUrl({ CONVEX_SITE_URL: LOCAL.CONVEX_SITE_URL })).toBeNull();
		expect(localFilesUrl({})).toBeNull();
	});

	it('give URLs under the runner, each path segment escaped', async () => {
		const r2 = localFiles('http://127.0.0.1:3299');
		expect(await r2.getUrl('learnsubs/a b.lse')).toBe('http://127.0.0.1:3299/files/learnsubs/a%20b.lse');
		expect(await r2.generateUploadUrl('jobs/j1/audio')).toEqual({ key: 'jobs/j1/audio', url: 'http://127.0.0.1:3299/files/jobs/j1/audio' });
		const made = await r2.generateUploadUrl();
		expect(made.url).toBe(`http://127.0.0.1:3299/files/${made.key}`);
	});

	it('store by PUT, and say when the runner refuses', async () => {
		const fetched = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal('fetch', fetched);
		const r2 = localFiles('http://127.0.0.1:3299'), bytes = new Uint8Array([1, 2]);
		expect(await r2.store({} as never, bytes, { key: 'reports/r/0.txt', type: 'text/plain' })).toBe('reports/r/0.txt');
		expect(fetched).toHaveBeenCalledWith('http://127.0.0.1:3299/files/reports/r/0.txt', { method: 'PUT', body: bytes, headers: { 'content-type': 'text/plain' } });
		fetched.mockResolvedValueOnce(new Response(null, { status: 404 }));
		await expect(r2.store({} as never, bytes, { key: 'x' })).rejects.toThrow('answered 404');
	});

	it('leave objects in place on delete', async () => {
		const fetched = vi.fn();
		vi.stubGlobal('fetch', fetched);
		await localFiles('http://127.0.0.1:3299').deleteObject({} as never, 'jobs/j1/audio');
		expect(fetched).not.toHaveBeenCalled();
	});
});
