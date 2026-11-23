import type { TrackDecisions } from '#lib/render/track-choice.ts';
import type { PagesAnswer } from './matching';

// The debugger's bundle as `python -m learnsubs.debug serve` serves it (learnsubs/debug/server.py), in the shapes
// learnsubs/debug/schema.json describes. Times on items are ms on the audio's timeline; stage and log times are Unix ms.
// Open the page on http://127.0.0.1:<port> (as `npm run debug` does), not localhost: the server refuses a cross-site
// request without a local Origin.
export const SERVER = 'http://127.0.0.1:3298';

export type Translation = 'subtitles' | 'gloss';
export type StageState = 'pending' | 'active' | 'done' | 'failed' | 'skipped';
export type RunState = 'running' | 'done' | 'failed';
/** A log line; `inferred`: it names no translation, and was given to one (or all) by where it came in the job. */
export type LogLine = { at: number | null; text: string; kind: string; inferred?: true };
/** A check as the job noted it, with whatever else it carried (side, dir, applies). */
export type Check = { name: string; value: number | null; op: string; threshold: number | null; pass: boolean } & Record<string, unknown>;
export type Shareable = 'started' | 'ended' | 'usd' | 'done' | 'total';
export type Stage = {
	id: string; variant: string | null; translation: Translation | null; state: StageState;
	started: number | null; ended: number | null; usd: number; done: number; total: number;
	error: string | null; code: string | null; log: LogLine[]; checks: Check[];
	/** The fields holding the job's value for all its translations at once, or a split of it: not this stage's own. */
	shared: Shareable[]; file: string | null;
};
export type Relation = { by: 'tr_subs' | 'gloss'; role: string; detail: string; items: string[] };
export type Manifest = {
	schema: 1; run: string; n: number; created: string; state: RunState;
	/** duration_ms: the run's audio's (the clip's), the timeline; length_ms: the whole film's. clip: [from, to] ms. */
	film: { path: string | null; duration_ms: number | null; length_ms?: number | null; clip: [number, number] | null };
	git: { commit: string | null; dirty: boolean | null };
	/** align: where the supplied subtitles were aligned; relay: paid calls went through the deployed key's relay, under
	 * a grant of capUsd dollars that expires (ISO). */
	options: {
		lang?: string; target?: string; targetRegion?: string; trLanguage?: string; source?: string; hybrid?: string | null; native?: string;
		learning?: string | null; originals?: string[] | null; stated?: string[] | null; madeIn?: string[] | null; align?: 'local' | 'relay' | null; relay?: boolean; capUsd?: number; expires?: string;
	} & Record<string, unknown>;
	engines: Record<string, string>; audio: string | null; variants: string[]; stages: Stage[];
	relations: Record<string, Relation[]>;
	/** How the launcher that made the run is going (null for a run it didn't make); `error`: what stopped the run
	 * before or outside its jobs, said on the stage `failed_at`. */
	launch?: { phase: 'extracting' | 'running' | 'ended'; error: string | null; failed_at: 'inputs' | 'hybrid' | null } | null;
};
export type Item = { id: string; t0: number; t1: number; text: string; attrs: Record<string, unknown>; from: string[] };
export type Track = { id: string; name: string; kind: 'interval' | 'point' | 'level'; step_ms?: number; values?: (number | null)[]; items?: Item[] };
export type Cell = { ref: string; text: string };
/** `matrices` are [col][row]: [translation word][source word]. */
export type Matching = {
	id: string; kind: 'unit' | 'compare'; t0: number; t1: number; rows: Cell[]; cols: Cell[];
	matrices: Record<string, (number | null)[][]>; attrs: Record<string, unknown>;
};
export type StageFile = {
	stage: string; variant: string | null; translation: Translation | null;
	tracks: Track[]; matchings: Matching[]; data: Record<string, unknown>;
};

// The server's own answers.
export type RunEntry = { run: string; n: number; state: RunState; created: string; error?: string };
export type AudioTrack = { number: number; language: string; name: string; isDefault: boolean; original: boolean; start_ms: number; commentary: boolean; description: boolean; codec: string };
export type TextTrack = { number: number; language: string; name: string; isDefault: boolean; isForced: boolean; commentary: boolean; description: boolean; codec: string; supported: boolean };
export type FilmTracks = { duration_ms: number; audio: AudioTrack[]; text: TextTrack[] };
export type Probe = { tracks: FilmTracks; decisions: TrackDecisions<string> };
/** The select stage's data. */
export type Selection = Probe & {
	overrides: Record<string, unknown>;
	chosen: { lang: string; audioTrack: number; srcSubs: number | string | null; trSubs: number | string | null; source: string };
};

/** What the server said when it refused, or the status. */
export class ServerError extends Error {
	constructor(readonly status: number, message: string) { super(message); }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(SERVER + path, init);
	if (!res.ok) {
		const said = await res.json().then((b: { error?: unknown }) => b?.error, () => undefined);
		throw new ServerError(res.status, typeof said === 'string' ? said : `${init?.method ?? 'GET'} ${path}: ${res.status}`);
	}
	return res.json() as Promise<T>;
}
const bundlePath = (run: string, n?: number) => `/runs/${encodeURIComponent(run)}/bundle${n === undefined ? '' : `.${n}`}`;

export const listRuns = () => call<RunEntry[]>('/runs');
/** The run's newest bundle's manifest, or bundle.<n>'s. */
export const loadManifest = (run: string, n?: number, signal?: AbortSignal) => call<Manifest>(`${bundlePath(run, n)}/manifest.json`, { signal });
/** A stage's file (its manifest entry's `file`) of bundle.<n>. */
export const loadStage = (run: string, n: number, file: string, signal?: AbortSignal) => call<StageFile>(`${bundlePath(run, n)}/${file}`, { signal });
const post = <T>(path: string, body: unknown) =>
	call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
/** The film's tracks and the site's choice among them, for a viewer learning `lang` of a work known by `originals` (its
 * native titles' languages), `stated` (the languages Wikidata states it was made in) and `madeIn` (its countries). */
export const probe = (body: { film: string; lang?: string; originals?: string[]; stated?: string[]; madeIn?: string[] }) => post<Probe>('/probe', body);
/** A translation's pages made again on the bundle's job's layers, with `limits` over the player's defaults (as
 * learnsubs/debug/pages.py paginate answers). */
export const paginate = (run: string, body: { variant: string; translation: Translation; limits: Record<string, unknown>; n?: number }) =>
	post<PagesAnswer>(`/runs/${encodeURIComponent(run)}/pages`, body);
/** Starts a run (the fields are learnsubs/debug/launch.py's). */
export const startRun = (body: Record<string, unknown>) => post<{ run: string; n: number }>('/runs', body);

/** The item `ref` (<track id>/<item id>) names, in whichever of the stage files has its track. */
export function resolve(stages: StageFile[], ref: string): Item | undefined {
	const cut = ref.lastIndexOf('/');
	if (cut < 0) return undefined;
	const track = ref.slice(0, cut), id = ref.slice(cut + 1);
	for (const s of stages) for (const t of s.tracks) if (t.id === track) {
		const found = t.items?.find((i) => i.id === id);
		if (found) return found;
	}
	return undefined;
}

/** Reads the run's newest manifest, then again a second after each answer while its state is "running" (and after a
 * failed read other than a 404, which `onError` is told of, as of the 404). `onManifest` may return a promise: the next read waits for it, so reads
 * never overlap. The returned function stops it, cancelling a read in flight. */
export function watch(run: string, onManifest: (m: Manifest) => void | Promise<void>, onError?: (e: unknown) => void): () => void {
	let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
	const abort = new AbortController();
	const read = async () => {
		let again = true;
		try {
			const m = await loadManifest(run, undefined, abort.signal);
			if (stopped) return;
			await onManifest(m);
			again = m.state === 'running';
		} catch (e) {
			if (stopped) return;
			onError?.(e);
			again = !(e instanceof ServerError && e.status === 404); // no such run: nothing to wait for
		}
		if (again && !stopped) timer = setTimeout(read, 1000);
	};
	void read();
	return () => { stopped = true; clearTimeout(timer); abort.abort(); };
}

/** A stage's name in the manifest: its id, variant and translation. */
export const stageKey = (s: Pick<Stage, 'id' | 'variant' | 'translation'>) => [s.id, s.variant, s.translation].filter(Boolean).join('.');
/** Dollars, to the hundredth of a cent. */
export const usd = (n: number) => `$${n.toFixed(4)}`;
