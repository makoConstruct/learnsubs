// What changed between two readings of a job (jobs.watch), as lines for scripts/watch-job.ts.

export type Watched = {
	job: Record<string, unknown> & { _id: string; stages?: Stage[] };
	log: { _id: string; t: number; stage: string; kind: string; text: string }[];
	spend: { kind: string; usd: number }[];
	runs: { run: string; seq: number }[];
	keys: number;
	media: boolean;
	entry: (Record<string, unknown> & { _id: string }) | null;
	files: Record<string, unknown>[];
	entryMedia: boolean;
};
type Stage = { id: string; state: string; done: number; total: number };

const shown = (v: unknown) => { const s = v === undefined ? '-' : JSON.stringify(v); return s.length > 200 ? `${s.slice(0, 200)}…` : s; };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function fields(name: string, was: Record<string, unknown>, now: Record<string, unknown>, skip: string[] = []) {
	return [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => !skip.includes(k) && !same(was[k], now[k]))
		.map((k) => `${name}.${k}: ${shown(was[k])} → ${shown(now[k])}`);
}
const spent = (rows: Watched['spend']) => {
	const kinds = new Map<string, { usd: number; n: number }>();
	for (const { kind, usd } of rows) { const k = kinds.get(kind) ?? { usd: 0, n: 0 }; kinds.set(kind, { usd: k.usd + usd, n: k.n + 1 }); }
	return kinds;
};

export function changes(was: Watched | null, now: Watched): string[] {
	const out = fields('job', was?.job._id === now.job._id ? was.job : {}, now.job, ['stages']);
	const prior = was?.job._id === now.job._id ? was : null;
	const stages = new Map((prior?.job.stages ?? []).map((s) => [s.id, s]));
	for (const s of now.job.stages ?? []) if (!same(stages.get(s.id), s)) out.push(`stage ${s.id}: ${s.state} ${s.done}/${s.total}`);
	const logged = new Set(prior?.log.map((l) => l._id));
	for (const l of now.log) if (!logged.has(l._id)) out.push(`log t=${l.t.toFixed(0)}s ${l.stage}${l.kind ? ` [${l.kind}]` : ''}: ${l.text}`);
	const paid = spent(prior?.spend ?? []);
	for (const [kind, { usd, n }] of spent(now.spend)) if (paid.get(kind)?.n !== n) out.push(`spend ${kind}: $${usd.toFixed(5)} in ${n} rows`);
	const runs = new Set(prior?.runs.map((r) => r.run));
	for (const r of now.runs) if (!runs.has(r.run)) out.push(`run ${r.run} reports`);
	if (prior?.keys !== now.keys) out.push(`jobKeys: ${prior?.keys ?? 0} → ${now.keys}`);
	if (prior?.media !== now.media) out.push(`jobMedia: ${now.media ? 'there' : 'gone'}`);
	if (now.entry) out.push(...fields('entry', prior?.entry ?? {}, now.entry));
	if (!same(prior?.files ?? [], now.files)) out.push(`files: ${shown(now.files)}`);
	if ((prior?.entryMedia ?? false) !== now.entryMedia) out.push(`entryMedia: ${now.entryMedia ? 'there' : 'gone'}`);
	return out;
}
