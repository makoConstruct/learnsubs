import { describe, expect, it } from 'vitest';
import { changes, type Watched } from './watch-job-lib';

const reading = (over: Partial<Watched> = {}, job: Record<string, unknown> = {}): Watched => ({
	job: { _id: 'j1', status: 'queued', stages: [{ id: 'transcribe', state: 'todo', done: 0, total: 0 }], ...job },
	log: [], spend: [], runs: [], keys: 1, media: false, entry: null, files: [], entryMedia: false, ...over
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
		const one = reading({ log: [{ _id: 'l1', t: 12.4, stage: 'fetch', kind: '', text: 'tr: 1 line' }], spend: [{ kind: 'gloss', usd: 0.001 }] });
		expect(changes(reading(), one)).toEqual(['log t=12s fetch: tr: 1 line', 'spend gloss: $0.00100 in 1 rows']);
		const two = reading({ log: [...one.log, { _id: 'l2', t: 13, stage: 'done', kind: 'ok', text: 'ok' }], spend: [...one.spend, { kind: 'gloss', usd: 0.002 }] });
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
