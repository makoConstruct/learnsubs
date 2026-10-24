// `npm run admin:calibrate`: fit the estimator's starting rates from finished jobs and print them. Read-only: it writes no settings.
import { pathToFileURL } from 'node:url';
import { admin } from './admin';
import { internal } from '../convex/_generated/api';
import { hasLlmAids, transcriberOf } from '../src/lib/languages';
import { fit, KINDS, rateKey, variable, type Estimator, type Kind, type Q, type Row } from '../convex/estimator';

/** One finished job as `economy.calibrationRows` returns it: costs in µUSD by raw spend kind. hasTrSubs is best effort (a
 * translation language was recorded: the job's inputs are gone once it is finished). */
export type CalRow = { jobId: string; minutes: number; lang: string; generated?: string[]; trLanguage?: string; generateGloss?: boolean;
	hasTrSubs?: boolean; baseEntry?: string; formatVersion?: number; q?: Q; srcCues?: number; words?: number; createdAt?: number; startedAt?: number;
	costs: Record<string, number | undefined> };

/** Best-effort cutoff: the pipeline transcribed with Whisper until commit babd923 (2026-10-20 16:51:40 +1300) and uses
 * transcriberOf(lang) since. A job's start (else creation) time is compared with it, so a job straddling the deploy can be misfiled. */
export const WHISPER_UNTIL = Date.parse('2026-10-20T16:51:40+13:00');
export const WHISPER_KEY = 'transcribe:whisper';
const FALLBACK_CHARS_PER_WORD = 6;

/** Characters per word by language, from rows with a counted (not guessed) q and entry words: (srcChars - 40 per cue) / words. */
export function charsPerWord(rows: CalRow[]): Record<string, number> {
	const sums: Record<string, { chars: number; words: number }> = {};
	for (const r of rows) {
		if (!r.q || r.q.srcGuessed || !r.words || r.words <= 0) continue;
		const s = (sums[r.lang] ??= { chars: 0, words: 0 });
		s.chars += Math.max(0, r.q.srcChars - (r.srcCues ?? 0) * 40);
		s.words += r.words;
	}
	return Object.fromEntries(Object.entries(sums).filter(([, s]) => s.chars > 0).map(([l, s]) => [l, s.chars / s.words]));
}

/** The job's Q: its own if it has one, else an approximation (jobs from before round 2), used only for the defaults.
 * srcChars ≈ words × chars-per-word (6 unless `cpw` has the language) + srcCues × 40 (the index and timing lines of each cue).
 * Old transcribed jobs from before WHISPER_UNTIL get transcriber 'whisper'. */
export function inferQ(r: CalRow, cpw: Record<string, number> = {}): Q | null {
	if (r.q) return r.q;
	if (r.words === undefined || r.srcCues === undefined) return null;
	const addition = !!r.baseEntry, transcribed = !addition && !!r.generated?.includes('src');
	// jobs.ts glosses(): v2+, an explicit flag, or no supplied translation subtitles
	const hasTr = r.hasTrSubs ?? !!r.trLanguage;
	const gloss = addition || !!r.generateGloss || (r.formatVersion ?? 0) >= 2 || !hasTr;
	const transcriber = !transcribed ? undefined : (r.startedAt ?? r.createdAt ?? Infinity) < WHISPER_UNTIL ? 'whisper' : transcriberOf(r.lang);
	return {
		minutes: r.minutes, transcriber,
		srcChars: Math.round(r.words * (cpw[r.lang] ?? FALLBACK_CHARS_PER_WORD) + r.srcCues * 40), srcGuessed: true, trChars: 0,
		mms: !transcribed && !addition, aids: !addition && hasLlmAids(r.lang),
		translations: addition ? 1 : (r.trLanguage ? 1 : 0) + (gloss ? 1 : 0)
	};
}

// Spend kinds the estimator knows, by the name a row carries; 'translate' is what the pipeline called gloss before.
const KIND_OF: Record<string, Kind> = { transcribe: 'transcribe', gloss: 'gloss', translate: 'gloss', align: 'align', readings: 'readings', influence: 'influence' };
function costsOf(r: CalRow): Row['costs'] {
	const out: Row['costs'] = {};
	for (const [k, v] of Object.entries(r.costs)) { const kind = Object.hasOwn(KIND_OF, k) ? KIND_OF[k] : undefined; if (kind && v !== undefined) out[kind] = (out[kind] ?? 0) + v; }
	return out;
}
/** µUSD spent on kinds the estimator doesn't model, so the per-kind fit hides nothing. */
export const otherSpend = (rows: CalRow[]) => rows.reduce((s, r) => s + Object.entries(r.costs).reduce((t, [k, v]) => t + (Object.hasOwn(KIND_OF, k) ? 0 : v ?? 0), 0), 0);

/** Fit on the rows that have (or can be given) a Q. mixedAlign: a row without its own Q has reading aids but no readings
 * spend, so its align spend still contains them (before the pipeline split) and the align and readings fits are blurred. */
export function calibrate(rows: CalRow[], now = Date.now()): { estimator: Estimator | null; mixedAlign: boolean; n: number; used: Row[]; cpw: Record<string, number>; fallbackLangs: string[] } {
	const used: Row[] = [], cpw = charsPerWord(rows), fallback = new Set<string>();
	let mixedAlign = false;
	for (const r of rows) {
		const q = inferQ(r, cpw);
		if (!q) continue;
		if (!r.q && cpw[r.lang] === undefined) fallback.add(r.lang);
		const costs = costsOf(r);
		if (!r.q && q.aids && costs.readings === undefined && costs.align !== undefined) mixedAlign = true;
		used.push({ q, costs });
	}
	return { estimator: fit(used, now), mixedAlign, n: used.length, used, cpw, fallbackLangs: [...fallback].sort() };
}

const num = (x: number, digits: number) => Number(x.toPrecision(digits));
const key = (k: string) => (/^[A-Za-z_]\w*$/.test(k) ? k : `'${k}'`);
/** `DEFAULT_ESTIMATOR` as TypeScript, ready to paste into estimator.ts. A default, not a fit (n and fittedAt are 0), and without
 * the historical whisper rate. */
export function literal(e: Estimator): string {
	const rates = Object.entries(e.rates).filter(([k]) => k !== WHISPER_KEY).map(([k, v]) => `${key(k)}: ${num(v, 4)}`).join(', ');
	const r2 = KINDS.filter((k) => e.r2[k] !== undefined).map((k) => `${k}: ${num(e.r2[k]!, 3)}`).join(', ');
	return `export const DEFAULT_ESTIMATOR: Estimator = {\n\trates: { ${rates} },\n\tlow: ${num(e.low, 3)}, high: ${num(e.high, 3)}, cpm: ${Math.round(e.cpm)}, n: 0, r2: { ${r2} }, fittedAt: 0\n};`;
}

function report(rows: CalRow[], usable: ReturnType<typeof calibrate>) {
	const { estimator: e, mixedAlign, n, used, cpw, fallbackLangs } = usable;
	console.log(`${rows.length} finished jobs, ${n} with enough to estimate (${rows.filter((r) => r.q).length} with their own Q, ${rows.filter((r) => !r.q && inferQ(r)).length} inferred).`);
	const other = otherSpend(rows);
	console.log(`Other spend (kinds the estimator doesn't model): $${(other / 1e6).toFixed(4)}`);
	if (!e) { console.log('Fewer than 20 usable jobs: nothing to fit.'); return; }
	const count = (key: string, kind: Kind) => used.filter(({ q, costs }) => variable(q, kind) > 0 && costs[kind] !== undefined && rateKey(q, kind) === key).length;
	console.log('\nrate key'.padEnd(42) + 'µUSD/unit'.padStart(12) + 'n'.padStart(6) + 'R² (kind)'.padStart(11));
	for (const [k, v] of Object.entries(e.rates)) {
		const kind = (k.split(':')[0]) as Kind, r2 = e.r2[kind];
		console.log(k.padEnd(41) + num(v, 4).toString().padStart(12) + String(count(k, kind)).padStart(6) + (r2 !== undefined ? r2.toFixed(3) : '-').padStart(11) + (k === WHISPER_KEY ? '  historical (Whisper era), not in the literal' : ''));
	}
	console.log(`low ${num(e.low, 3)}, high ${num(e.high, 3)}, cpm ${Math.round(e.cpm)}, n ${e.n}`);
	console.log(`Characters per word (inferred jobs): ${Object.entries(cpw).map(([l, c]) => `${l} ${c.toFixed(1)}`).join(', ') || 'none measured'}; ${FALLBACK_CHARS_PER_WORD} used for ${fallbackLangs.join(', ') || 'no language'} (no counted jobs).`);
	if (mixedAlign) console.log('\nNote: some old jobs have reading-aid LLM spend inside align, so the align and readings fits are mixed for them.');
	console.log(`\n${literal(e)}`);
}

async function main() {
	const { client } = admin();
	const rows: CalRow[] = [];
	for (let cursor: string | undefined; ;) {
		const page = await client.query(internal.economy.calibrationRows, { cursor });
		rows.push(...(page.rows as CalRow[]));
		if (!page.nextCursor) break;
		cursor = page.nextCursor;
	}
	report(rows, calibrate(rows));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
