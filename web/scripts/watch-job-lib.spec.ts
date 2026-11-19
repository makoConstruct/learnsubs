import { describe, expect, it } from 'vitest';
import { changes, merge, stale, type Watched } from './watch-job-lib';

const reading = (over: Partial<Watched> = {}, job: Record<string, unknown> = {}): Watched => ({
	job: { _id: 'j1', status: 'queued', stages: [{ id: 'transcribe', state: 'todo', done: 0, total: 0 }], ...job },
	log: [], spend: [], logAfter: 0, spendAfter: 0, runs: [], keys: 1, media: false, entry: null, files: [], entryMedia: false, ...over
});

describe('a job\'s changes', () => {
	it('are nothing between equal readings', () => {
		expect(changes(reading(), reading())).toEqual([]);
	});
	it('name each field and stage written', () => {
		const now = reading({}, { status: 'running', dispatch: 'sent', stages: [{ id: 'transcribe', state: 'active', done: 3, total: 23 }] });
		expect(changes(reading(), now)).toEqual(['job.status: "queued" → "running"', 'job.dispatch: - → "sent"', 'stage transcribe: active 3/23']);
	});
	it('give log rows once, and spend as a running total', () => {
		const one = reading({ log: [{ _id: 'l1', _creationTime: 1, t: 12.4, stage: 'fetch', kind: '', text: 'tr: 1 line' }], spend: [{ _creationTime: 1, kind: 'gloss', usd: 0.001 }] });
		expect(changes(reading(), one)).toEqual(['log t=12s fetch: tr: 1 line', 'spend gloss: $0.00100 in 1 rows']);
		const two = reading({ log: [...one.log, { _id: 'l2', _creationTime: 2, t: 13, stage: 'done', kind: 'ok', text: 'ok' }], spend: [...one.spend, { _creationTime: 2, kind: 'gloss', usd: 0.002 }] });
		expect(changes(one, two)).toEqual(['log t=13s done [ok]: ok', 'spend gloss: $0.00300 in 2 rows']);
	});
	it('follow what finishing writes, key material only as being there', () => {
		const done = reading({ keys: 0, media: false, entry: { _id: 'e1', no: 1 }, files: [{ fp: 'f', wrapped: false }], entryMedia: true }, { status: 'done', entryId: 'e1' });
		expect(changes(reading({ media: true }), done)).toEqual([
			'job.status: "queued" → "done"', 'job.entryId: - → "e1"', 'jobKeys: 1 → 0', 'jobMedia: gone',
			'entry._id: - → "e1"', 'entry.no: - → 1', 'files: [{"fp":"f","wrapped":false}]', 'entryMedia: there'
		]);
	});
	it('start over on a newer job', () => {
		const lines = changes(reading(), reading({}, { _id: 'j2' }));
		expect(lines).toContain('job._id: - → "j2"');
		expect(lines).toContain('stage transcribe: todo 0/0');
	});
	it('shorten long values', () => {
		const [line] = changes(reading(), reading({}, { streams: 'x'.repeat(500) }));
		expect(line.length).toBeLessThan(240);
	});
});

const line = (n: number) => ({ _id: `l${n}`, _creationTime: n, t: n, stage: 'fetch', kind: '' as const, text: `line ${n}` });
const paid = (n: number) => ({ _creationTime: n, kind: 'gloss', usd: n / 1000 });

describe('readings past cursors', () => {
	it('merge appends a job\'s new rows and starts over for another job', () => {
		const a = reading({ log: [line(1), line(2)], spend: [paid(1)], logAfter: 2, spendAfter: 1 });
		const b = reading({ log: [line(3)], spend: [], logAfter: 3, spendAfter: 1 }, { status: 'running' });
		expect(merge(a, b)).toEqual({ ...b, log: [line(1), line(2), line(3)], spend: [paid(1)] });
		const other = reading({ log: [line(5)], spend: [paid(4)], logAfter: 5, spendAfter: 4 }, { _id: 'j2' });
		expect(merge(a, other)).toEqual(other);
		expect(merge(null, a)).toEqual(a);
	});
	it('merge takes no row twice', () => {
		const a = reading({ log: [line(1), line(2)], spend: [paid(1)], logAfter: 2, spendAfter: 1 });
		const late = reading({ log: [line(2), line(3)], spend: [paid(1), paid(3)], logAfter: 3, spendAfter: 3 });
		expect(merge(a, late)).toMatchObject({ log: [line(1), line(2), line(3)], spend: [paid(1), paid(3)], logAfter: 3, spendAfter: 3 });
	});
	it('changes(merge(a, b)) prints each log line once when b holds only the new line', () => {
		const a = reading({ log: [line(1), line(2)], spend: [paid(1)], logAfter: 2, spendAfter: 1 });
		const b = reading({ log: [line(3)], spend: [paid(2)], logAfter: 3, spendAfter: 2 });
		expect(changes(a, merge(a, b))).toEqual(['log t=3s fetch: line 3', 'spend gloss: $0.00300 in 2 rows']);
		expect(changes(merge(a, b), merge(merge(a, b), reading({ logAfter: 3, spendAfter: 2 })))).toEqual([]);
	});
	it('are stale when they are another job\'s, read past the cursors of the job shown', () => {
		const a = reading({ log: [line(1)], logAfter: 1 });
		expect(stale(a, reading({ logAfter: 1 }, { _id: 'j2' }))).toBe(true);
		expect(stale(a, reading({ logAfter: 1 }))).toBe(false);
		expect(stale(reading(), reading({}, { _id: 'j2' }))).toBe(false);
		expect(stale(null, a)).toBe(false);
	});
});
