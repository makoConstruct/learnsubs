// What a problem report says about the page it came from. Components that know something useful register a provider
// while they're mounted (provide); the report dialog (ReportDialog.svelte) asks every provider once when it opens,
// shows the result, and sends exactly that.
import { untrack } from 'svelte';
import type { Infer } from 'convex/values';
import type { reportCategory } from '../../../convex/schema';
import { CURRENT_VERSION } from '../learnsub/versions';
import { i18n } from '../i18n/index.svelte';
import { learningLanguage, nativeLanguage } from '../native-language.svelte';
import { account } from '../auth.svelte';
import { bound, fit, safePage } from './redact';
import { entries, note } from './log';

export type Category = Infer<typeof reportCategory>;
export const CATEGORIES: Category[] = ['job', 'match', 'tracks', 'playback', 'together', 'other'];
/** Text files a provider offers: subtitles it holds when something failed. */
export type HeldFile = { name: string; text: string };
export type Provided = { jobId?: string; entryNo?: number; files?: HeldFile[]; data?: unknown };
type Provider = () => Provided | undefined;

const providers = new Map<string, Provider>();

/** Registers what this component knows under `kind` while it's mounted. Call during component setup. */
export function provide(kind: string, fn: Provider) {
	$effect(() => {
		providers.set(kind, fn);
		return () => { if (providers.get(kind) === fn) providers.delete(kind); };
	});
}

/** Notes each error message the component shows (non-empty, and different from the last) in the report log. */
export function watchErrors(where: string, shown: () => (string | null | undefined)[]) {
	let last: (string | null | undefined)[] = [];
	$effect(() => {
		const now = shown();
		untrack(() => now.forEach((m, i) => { if (m && m !== last[i]) note(where, m); }));
		last = now;
	});
}

export type Request = { category?: Category; about?: string; detail?: string };
export const report: { request: Request | null } = $state({ request: null });

/** Opens the report dialog, about `category` (else what the page is about), for `about` (the button: error, wrongMatch,
 * tracks, sync) with `detail` (the error shown). */
export function openReport(request: Request = {}) {
	report.request = { ...request, category: request.category ?? pageCategory() };
}

function pageCategory(): Category {
	const { pathname, search } = location;
	if (pathname.startsWith('/job') || pathname.startsWith('/get')) return 'job';
	if (pathname.startsWith('/watch')) return new URLSearchParams(search).has('cowatch') ? 'together' : 'playback';
	return 'other';
}

const FILES = 2, FILE_BYTES = 512 * 1024;

/** The first `max` bytes of `text`'s UTF-8, whole characters only. */
export function head(text: string, max = FILE_BYTES): { text: string; truncated: boolean } {
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= max) return { text, truncated: false };
	return { text: new TextDecoder().decode(bytes.slice(0, max)).replace(/�$/, ''), truncated: true };
}

export type Collected = { context: string; shown: unknown; jobId?: string; entryNo?: number; files: (HeldFile & { truncated: boolean })[] };

/** Everything the registered providers know, with the tab's recent log and its surroundings, bounded and redacted. */
export function collect(request: Request): Collected {
	const origin = location.origin;
	const sections: Record<string, unknown> = {};
	let jobId: string | undefined, entryNo: number | undefined;
	const files: Collected['files'] = [];
	for (const [kind, fn] of providers) {
		try {
			const p = fn();
			if (!p) continue;
			jobId ??= p.jobId; entryNo ??= p.entryNo;
			for (const f of p.files ?? []) if (files.length < FILES) files.push({ name: f.name, ...head(f.text) });
			sections[kind] = bound($state.snapshot(p.data), origin);
		} catch (e) {
			sections[kind] = `(couldn't read: ${e instanceof Error ? e.message : String(e)})`;
		}
	}
	const ctx = {
		page: safePage(location),
		shown: request.detail ? bound(request.detail, origin) : undefined,
		env: {
			learnsubVersion: CURRENT_VERSION, at: new Date().toISOString(), agent: navigator.userAgent,
			locale: i18n.locale, native: nativeLanguage.code, learning: learningLanguage.code, signedIn: account.signedIn,
			online: navigator.onLine, viewport: `${innerWidth}×${innerHeight}@${devicePixelRatio}`,
			mediaSource: typeof MediaSource !== 'undefined', managedMediaSource: 'ManagedMediaSource' in globalThis, serviceWorker: !!navigator.serviceWorker?.controller
		},
		...sections,
		log: entries()
	};
	const context = fit(ctx);
	return { context, shown: JSON.parse(context), jobId, entryNo, files };
}

/** A random id this browser keeps, so a report can be told from the last one from the same place (reports.ts). */
export function clientId(): string {
	const fresh = () => crypto.randomUUID();
	try {
		let id = localStorage.getItem('report-client');
		if (!id) localStorage.setItem('report-client', (id = fresh()));
		return id;
	} catch {
		return (tabId ??= fresh());
	}
}
let tabId: string | undefined;
