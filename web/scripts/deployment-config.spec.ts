import { describe, expect, it } from 'vitest';
import { deploymentConfig } from './deployment-config';

describe('deployment destination', () => {
	it('preserves the established production destination', () => {
		expect(deploymentConfig({ PUBLIC_CONVEX_URL: 'https://usable-guineapig-437.convex.cloud' })).toEqual({
			siteUrl: 'https://learnsubs.dreamshrine.org', wranglerConfig: 'wrangler.jsonc'
		});
	});
	it('treats blank CI variables as unset for the established production deployment', () => {
		expect(deploymentConfig({ PUBLIC_CONVEX_URL: 'https://usable-guineapig-437.convex.cloud',
			LEARNSUBS_SITE_URL: '', LEARNSUBS_WRANGLER_CONFIG: '  ' })).toEqual({
			siteUrl: 'https://learnsubs.dreamshrine.org', wranglerConfig: 'wrangler.jsonc'
		});
	});
	it('uses explicit independent destinations without account or billing configuration', () => {
		expect(deploymentConfig({
			PUBLIC_CONVEX_URL: 'https://independent.convex.cloud',
			LEARNSUBS_SITE_URL: 'https://archive.example.org/', LEARNSUBS_WRANGLER_CONFIG: 'wrangler.self-hosted.jsonc'
		})).toEqual({ siteUrl: 'https://archive.example.org', wranglerConfig: 'wrangler.self-hosted.jsonc' });
	});
	it.each([
		{}, { LEARNSUBS_SITE_URL: 'https://archive.example.org' }, { LEARNSUBS_WRANGLER_CONFIG: 'wrangler.self-hosted.jsonc' }
	])('refuses implicit production destinations for an independent backend (%j)', partial => {
		expect(() => deploymentConfig({ PUBLIC_CONVEX_URL: 'https://independent.convex.cloud', ...partial }))
			.toThrow(/LEARNSUBS_SITE_URL.*LEARNSUBS_WRANGLER_CONFIG/);
	});
	it.each(['https://user:secret@example.org', 'https://archive.example.org/subpath', 'https://archive.example.org/?token=secret', 'https://archive.example.org/#fragment', 'file:///tmp/archive', 'not-a-url'])('rejects an unsuitable verification origin', siteUrl => {
		expect(() => deploymentConfig({ PUBLIC_CONVEX_URL: 'https://independent.convex.cloud',
			LEARNSUBS_SITE_URL: siteUrl, LEARNSUBS_WRANGLER_CONFIG: 'wrangler.self-hosted.jsonc' })).toThrow(/LEARNSUBS_SITE_URL/);
	});
});
