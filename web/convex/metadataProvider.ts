import { ConvexError } from 'convex/values';

export const attribution = {
	name: 'TMDB', url: 'https://www.themoviedb.org',
	text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
	imageBaseUrl: 'https://image.tmdb.org/t/p/w500'
};
export function integer(value: number, name: string, min = 1) {
	if (!Number.isSafeInteger(value) || value < min || value > 2_147_483_647) throw new ConvexError(`Invalid ${name}.`);
	return value;
}
export function text(value: unknown, max = 5000): string { return typeof value === 'string' ? value.slice(0, max) : ''; }
export function image(value: unknown): string | undefined { return typeof value === 'string' && /^\/[\w./-]+$/.test(value) ? value.slice(0, 300) : undefined; }
export function year(value: unknown): number | undefined {
	const match = text(value).match(/^(\d{4})-/); return match ? Number(match[1]) : undefined;
}
// The provider is an external boundary: validate the shape before using or caching it.
export type ProviderRecord = Record<string, any>;
export function record(value: unknown): ProviderRecord {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConvexError('TMDB returned invalid metadata.');
	return value as ProviderRecord;
}
export function list(value: unknown): ProviderRecord[] { return Array.isArray(value) ? value.filter((v) => v && typeof v === 'object' && !Array.isArray(v)).slice(0, 1000) : []; }
export function candidate(data: ProviderRecord, kind: 'movie' | 'series' | 'episode') {
	return {
		provider: 'tmdb' as const, kind, providerId: integer(data.id, 'provider ID'),
		title: text(data.title ?? data.name, 500), titleSrc: text(data.original_title ?? data.original_name, 500) || undefined,
		year: year(data.release_date ?? data.first_air_date ?? data.air_date), overview: text(data.overview), posterPath: image(data.poster_path ?? data.still_path)
	};
}
export async function fetchMetadata(path: string): Promise<ProviderRecord> {
	const token = process.env.TMDB_API_TOKEN;
	if (!token) throw new ConvexError('TMDB metadata is unavailable. You can continue without identifying this title.');
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 8000);
	try {
		const response = await fetch(`https://api.themoviedb.org/3/${path}`, { headers: { Authorization: `Bearer ${token}`, accept: 'application/json' }, signal: controller.signal });
		if (!response.ok) throw new Error('upstream response');
		const body = await response.text();
		if (body.length > 1_000_000) throw new Error('oversized response');
		return record(JSON.parse(body));
	} catch {
		throw new ConvexError('TMDB metadata could not be loaded. Try again or continue without identifying this title.');
	} finally { clearTimeout(timeout); }
}
