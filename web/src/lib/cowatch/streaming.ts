// What the service worker (src/service-worker.ts) answers a /cowatch-stream/ request with. The type and size come
// from the URL, so from a peer's welcome: only media types are served, and never as something a page can run.
import { MEDIA_TYPE } from '../../../convex/cowatchRules';

export const streamType = (t: string | null | undefined) => (t && MEDIA_TYPE.test(t) ? t.toLowerCase() : 'application/octet-stream');

/** The bytes a Range header asks for, inclusive; null when they can't be satisfied (416). */
export function byteRange(header: string | null, size: number): { start: number; end: number; partial: boolean } | null {
	if (!Number.isSafeInteger(size) || size <= 0) return null;
	const range = /^bytes=(\d*)-(\d*)/.exec(header ?? '');
	if (!range || (!range[1] && !range[2])) return { start: 0, end: size - 1, partial: !!range };
	let start: number, end = size - 1;
	if (range[1]) {
		start = Number(range[1]);
		if (range[2]) end = Math.min(Number(range[2]), size - 1);
	} else {
		const n = Number(range[2]);
		if (!n) return null;
		start = Math.max(0, size - n);
	}
	return start >= size || end < start ? null : { start, end, partial: true };
}

export const streamHeaders = (type: string | null, start: number, end: number, size: number): Record<string, string> => ({
	'content-type': streamType(type),
	'content-length': String(end - start + 1),
	'accept-ranges': 'bytes',
	'content-range': `bytes ${start}-${end}/${size}`,
	'x-content-type-options': 'nosniff',
	'content-security-policy': 'sandbox'
});
