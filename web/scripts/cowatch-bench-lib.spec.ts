import { describe, expect, it } from 'vitest';
import { JOIN_BUFFER } from '../convex/cowatchRules';
import { TEXT } from '../src/lib/cowatch/room/wire';
import { bounds, chatTexts, controlLatency, controlStats, controlVerdict, controlWaits, cpuTime, Histogram, invalid, parseLoadavg, parsePeers, quantiles, ratio, scaleFactor, seeded, starving, treeCpu, usefulRate, vbrByte, vbrIndex, vbrMap, wireBytes, interruptions } from './cowatch-bench-lib';

describe('the start-speed bounds', () => {
	// The design note's table: b = 6 Mbit/s, T_j = 20 s (B = 120 Mbit), downlinks unlimited.
	const at = (U: number, ups: number[]) => bounds({ U, viewers: ups.map((up) => ({ up, down: 0 })), bitrate: 6, buffer: 20 });
	it('takes the start buffer from JOIN_BUFFER', () => {
		expect(JOIN_BUFFER).toBe(30);
		expect(bounds({ U: 20, viewers: [{ up: 20, down: 0 }], bitrate: 6, buffer: JOIN_BUFFER }).B).toBe(180);
		expect(at(20, [20]).B).toBe(120);
	});
	it('one viewer: 6 s either way', () => {
		const b = at(20, [0]);
		expect(b.star).toEqual([6]);
		expect(b.opt).toBe(6);
	});
	it('two viewers, U 20, u 20: star 12 s, optimum 6 s', () => {
		const b = at(20, [20, 20]);
		expect(b.star).toEqual([12, 12]);
		expect(b.opt).toBe(6);
	});
	it('share3: star 12 s, optimum 4 s', () => {
		const b = at(30, [30, 30, 30]);
		expect(b.star).toEqual([12, 12, 12]);
		expect(b.opt).toBe(4);
	});
	it('uneven: star 60 s, optimum 12 s', () => {
		const b = at(10, [100, 2, 2, 2, 2]);
		expect(b.star).toEqual([60, 60, 60, 60, 60]);
		expect(b.opt).toBe(12);
	});
	it('a viewer\'s download limits its star time and the optimum', () => {
		const b = bounds({ U: 20, viewers: [{ up: 20, down: 5 }, { up: 20, down: 0 }], bitrate: 6, buffer: 20 });
		expect(b.star).toEqual([24, 12]);
		expect(b.terms.download).toBe(24);
		expect(b.opt).toBe(24);
	});
	it('the network term binds when uploads are small', () => {
		const b = at(10, [1, 1, 1, 1]); // 4 × 120 / 14
		expect(b.opt).toBeCloseTo(480 / 14);
		expect(b.opt).toBeLessThanOrEqual(Math.min(...b.star));
	});
	it('the meta is part of the start prefix', () => {
		const b = bounds({ U: 20, viewers: [{ up: 0, down: 0 }], bitrate: 6, buffer: 20, meta: 16 });
		expect(b.B).toBe(136);
		expect(b.star).toEqual([6.8]);
		expect(b.opt).toBe(6.8);
	});
	it('no caps at all: bounds of 0, no ratio', () => {
		const b = bounds({ U: 0, viewers: [{ up: 0, down: 0 }], bitrate: 6, buffer: 20 });
		expect(b.opt).toBe(0);
		expect(ratio(3, b.opt)).toBeNull();
		expect(ratio(9, 6)).toBe(1.5);
		expect(ratio(null, 6)).toBeNull();
	});
});

describe('the validity checks', () => {
	const q = (p99: number) => ({ n: 10, p50: 0, p99, max: p99 });
	it('passes a quiet run', () => {
		expect(invalid({ proxy: q(1), pages: { a: q(10) }, load: { local: { cores: 10, samples: [{ t: 0, load1: 7.9 }] } } })).toEqual([]);
	});
	it('names each limit passed', () => {
		const reasons = invalid({ proxy: q(6), pages: { a: q(60), b: q(1) }, load: { remote: { cores: 10, samples: [{ t: 0, load1: 3 }, { t: 5, load1: 8.5 }] } } });
		expect(reasons).toHaveLength(3);
		expect(reasons.join('\n')).toMatch(/proxy.*\n.*a event-loop.*\n.*remote 1-min load 8\.5/);
	});
	it('ignores an idle proxy', () => {
		expect(invalid({ proxy: { n: 0, p50: 0, p99: 0, max: 0 }, pages: {}, load: {} })).toEqual([]);
	});
});

describe('quantiles', () => {
	it('nearest rank', () => {
		const v = Array.from({ length: 100 }, (_, i) => i + 1);
		expect(quantiles(v)).toEqual({ n: 100, p50: 50, p99: 99, max: 100 });
		expect(quantiles([])).toEqual({ n: 0, p50: 0, p99: 0, max: 0 });
	});
	it('the histogram agrees within a bin', () => {
		const h = new Histogram(0.05, 100);
		for (let i = 1; i <= 1000; i++) h.add(i / 100);
		h.add(500); // past the top: counted, max exact
		expect(h.n).toBe(1001);
		expect(h.max).toBe(500);
		expect(h.quantile(0.5)).toBeCloseTo(5.05, 5);
		expect(h.quantile(0.99)).toBeCloseTo(9.95, 5);
		expect(h.quantile(1)).toBe(500);
		h.add(-3);
		expect(h.quantile(0)).toBeCloseTo(0.05, 5);
		h.reset();
		expect(h.summary()).toEqual({ n: 0, p50: 0, p99: 0, max: 0 });
	});
});

describe('scaling a scenario to the proxy', () => {
	it('counts viewer uploads only with someone to send to', () => {
		expect(usefulRate({ U: 20, viewers: [{ up: 20, down: 0 }] })).toBe(20);
		expect(usefulRate({ U: 20, viewers: [{ up: 20, down: 0 }, { up: 20, down: 0 }] })).toBe(60);
		expect(usefulRate({ U: 30, viewers: [{ up: 10, down: 15 }, { up: 10, down: 15 }] })).toBe(30);
		expect(usefulRate({ U: 0, viewers: [{ up: 0, down: 0 }] })).toBe(Infinity);
	});
	it('scales down only past half the safe rate', () => {
		expect(scaleFactor(100, 400)).toBe(1);
		expect(scaleFactor(400, 400)).toBe(0.5);
		expect(scaleFactor(Infinity, 400)).toBe(1);
	});
});

describe('parsers', () => {
	it('reads sysctl vm.loadavg', () => {
		expect(parseLoadavg('{ 3.39 3.14 3.12 }\n')).toEqual([3.39, 3.14, 3.12]);
		expect(parseLoadavg('nope')).toBeNull();
	});
	it('reads ps cpu times', () => {
		expect(cpuTime('1:02.50')).toBeCloseTo(62.5);
		expect(cpuTime('1:02:03')).toBe(3723);
		expect(cpuTime('2-00:00:01')).toBe(172_801);
	});
	it('sums a process tree', () => {
		const ps = ' 1 0 9:00.00\n 10 1 0:01.00\n 11 10 0:02.50\n 12 11 0:00.50\n 20 1 0:05.00\n';
		expect(treeCpu(ps, 10)).toBeCloseTo(4);
		expect(treeCpu(ps, 99)).toBe(0);
	});
	it('a seeded generator repeats', () => {
		const a = seeded(7), b = seeded(7);
		const xs = [a(), a(), a()];
		expect([b(), b(), b()]).toEqual(xs);
		expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
	});
});

describe('a VBR film (--vbr, --index)', () => {
	it('spreads the film’s bytes over its time by the pattern, the pattern repeated and scaled to the film', () => {
		const map = vbrMap('20:2,40:0.5', 120, 1200); // 10 bytes a second on average: 20 s at 20, 40 s at 5
		expect(map).toEqual([[0, 0], [20, 400], [60, 600], [80, 1000], [120, 1200]]);
		expect(vbrMap('20:2,40:0.5', 130, 1300).at(-1)).toEqual([130, 1300]); // part way through the pattern, scaled
		expect(vbrByte(map, 10)).toBe(200);
		expect(vbrByte(map, 40)).toBe(500);
		expect(vbrByte(map, 1000)).toBe(1200);
		expect(vbrIndex(map, 20).slice(0, 4)).toEqual([[0, 0], [20, 400], [40, 500], [60, 600]]);
		expect(() => vbrMap('20', 150, 1500)).toThrow();
	});
});

describe('wire rates', () => {
	it('a datagram counts its payload and 42 B of headers', () => {
		expect(wireBytes(1200)).toBe(1242);
	});
	it('a cap of 50 carries 48.31 Mbit/s of 1200 B payloads, as tbf did (design note §7 R1)', () => {
		expect(50 * 1200 / wireBytes(1200)).toBeCloseTo(48.31, 2);
	});
});

describe('starving associations (--raw)', () => {
	it('one far under the other starves (design note §7 C1)', () => {
		expect(starving({ 'a-0': 3.1, 'b-0': 69.8 })).toEqual(['a-0']);
	});
	it('a fair split starves none (C1b)', () => {
		expect(starving({ 'a-0': 44.9, 'b-0': 39.3 })).toEqual([]);
	});
	it('a lone association never starves, even at 0', () => {
		expect(starving({ 'a-0': 0 })).toEqual([]);
	});
	it('each is judged against the fastest other', () => {
		expect(starving({ x: 10, y: 1.9, z: 50 })).toEqual(['y']);
	});
});

describe('the peers (--peers, --net)', () => {
	it('the first is the source; links default to no cap, no delay, queue 100 ms', () => {
		const p = parsePeers('src@local[up=100,rtt=40] a@local[rtt=40]');
		expect(p.map((s) => s.name)).toEqual(['src', 'a']);
		expect(p.map((s) => s.source)).toEqual([true, false]);
		expect(p[0].net).toEqual({ rtt: 40, loss: 0, up: 100, down: 0, queue: 100 });
		expect(p[1].net.queue).toBe(100);
		expect(p[1].machine).toBe('local');
	});
	it('--net sets every peer\'s link, a peer\'s own entries override it', () => {
		const p = parsePeers('src@local[up=10] a@remote[nat=symmetric,loss=1]', 'rtt=80,loss=2');
		expect(p[0].net).toEqual({ rtt: 80, loss: 2, up: 10, down: 0, queue: 100 });
		expect(p[1]).toMatchObject({ machine: 'remote', nat: 'symmetric', net: { rtt: 80, loss: 1 } });
		expect(p[0].nat).toBeNull();
	});
	it('throws as the bench does', () => {
		expect(() => parsePeers('src@local a@local', 'nat=open')).toThrow('nat= is per peer');
		expect(() => parsePeers('src@local a@local', 'mtu=9000')).toThrow('bad --net entry mtu=9000');
		expect(() => parsePeers('src@local a@local[up=x]')).toThrow('bad --net entry up=x');
		expect(() => parsePeers('src@local a@mars')).toThrow('bad peer a@mars');
		expect(() => parsePeers('src@local')).toThrow('a source and at least one viewer');
		expect(() => parsePeers('src@local src@local')).toThrow('peer names repeat');
	});
});

describe('control latency over room links', () => {
	it('controlLatency gives each viewer\'s p95 from stamped publishes and applies', () => {
		const published = [
			{ by: 'a', at: 1000, to: ['a', 'b', 'c'] },
			{ by: 'b', at: 3000, to: ['a', 'b', 'c'] },
			{ by: 'c', at: 5000, to: ['a', 'b', 'c', 'd'] }, // d came in: it should have this one
			{ by: 'a', at: 7000, to: ['a', 'b'] } // c had left
		];
		const applied = {
			a: { 1000: 1000, 3000: 3120, 5000: 5100, 7000: 7000 }, // its own count for nothing
			b: { 1000: 1200, 3000: 3000, 5000: 5450, 7000: 7090 },
			c: { 1000: 1080, 7000: 7300 }, // never had 3000; 7000 wasn't for it
			d: { 5000: 5600 }
		};
		expect(controlLatency(published, applied)).toEqual({
			a: { n: 2, delivered: 2, missed: 0, p95: 120 },
			b: { n: 3, delivered: 3, missed: 0, p95: 450 },
			c: { n: 2, delivered: 1, missed: 1, p95: null },
			d: { n: 1, delivered: 1, missed: 0, p95: 600 }
		});
	});
	it('nearest rank over many: the 19th of 20', () => {
		const published = Array.from({ length: 20 }, (_, k) => ({ by: 'a', at: k * 2000, to: ['a', 'b'] }));
		const applied = { b: Object.fromEntries(published.map((p, k) => [p.at, p.at + (k + 1) * 10])) };
		expect(controlLatency(published, applied)).toEqual({ b: { n: 20, delivered: 20, missed: 0, p95: 190 } });
	});
	it('a peer with nothing to apply has no entry', () => {
		expect(controlLatency([{ by: 'a', at: 1, to: ['a'] }], {})).toEqual({});
	});
	it('a peer whose room links never opened misses every publish it was in the room for', () => {
		const published = [{ by: 'a', at: 1000, to: ['a', 'b', 'x'] }, { by: 'b', at: 3000, to: ['a', 'b', 'x'] }];
		expect(controlLatency(published, { a: { 3000: 3050 }, b: { 1000: 1040 } }).x).toEqual({ n: 2, delivered: 0, missed: 2, p95: null });
	});
	it('runs pool by joining each peer\'s waits', () => {
		const one = controlWaits([{ by: 'a', at: 0, to: ['a', 'b'] }], { b: { 0: 100 } });
		const two = controlWaits([{ by: 'a', at: 0, to: ['a', 'b'] }, { by: 'a', at: 2000, to: ['a', 'b'] }], { b: { 0: 300, 2000: 2200 } });
		expect(controlStats([...one.b, ...two.b])).toEqual({ n: 3, delivered: 3, missed: 0, p95: 300 });
	});
});

describe('the control verdict: never a pass on missing data', () => {
	const ok = (p95: number, n = 10) => ({ n, delivered: n, missed: 0, p95 });
	it('passes when every peer present is at or under the limit, and names the worst', () => {
		expect(controlVerdict({ a: ok(120), b: ok(500, 12), src: ok(30) }, ['src', 'a', 'b'], 500)).toEqual({ pass: true, worst: { peer: 'b', p95: 500, n: 12 }, reasons: [], missing: [] });
	});
	it('fails over the limit, and on a missed p95', () => {
		const v = controlVerdict({ a: ok(501), b: { n: 10, delivered: 9, missed: 1, p95: null } }, ['a', 'b'], 500);
		expect(v.pass).toBe(false);
		expect(v.worst).toEqual({ peer: 'b', p95: null, n: 10 });
		expect(v.reasons).toEqual(['a: p95 501 (n 10) over 500 ms', 'b: p95 missed (n 10) over 500 ms']);
		expect(v.missing).toEqual([]);
	});
	it('fails when nothing was published', () => {
		expect(controlVerdict({}, ['src', 'a'], 500)).toEqual({ pass: false, worst: null, reasons: ['nothing published', 'src: no sample delivered', 'a: no sample delivered'], missing: ['nothing published', 'src: no sample delivered', 'a: no sample delivered'] });
	});
	it('fails when a peer present has no sample delivered: none at all, or all missed', () => {
		const v = controlVerdict({ a: ok(100), x: { n: 4, delivered: 0, missed: 4, p95: null } }, ['a', 'b', 'x'], 500);
		expect(v.pass).toBe(false);
		expect(v.reasons).toEqual(['b: no sample delivered', 'x: no sample delivered']);
		expect(v.missing).toEqual(v.reasons);
	});
});

describe('the chat a newcomer syncs (--chat)', () => {
	it('mixed lengths, every fifth 500 CJK characters, the same for a seed', () => {
		const texts = chatTexts(300, 1);
		expect(texts).toHaveLength(300);
		expect(texts).toEqual(chatTexts(300, 1));
		expect(TEXT).toBe(500);
		const long = texts.filter((t) => t.length === TEXT && /^[\u4e00-\u9fff\u3040-\u30ff]+$/.test(t));
		expect(long).toHaveLength(60);
		expect(texts.every((t) => t.length >= 1 && t.length <= TEXT && t.trim() === t)).toBe(true);
		expect(new Set(texts.filter((t) => t.length < TEXT).map((t) => t.length)).size).toBeGreaterThan(50);
	});
});

describe('what interrupted the viewers of a run', () => {
	const none = { watching: 0, stalled: 0, catching: 0, seeking: 0, skipped: 0, stalls: 0, catchUps: 0, restarts: 0 };

	it('adds the seconds a viewer stalled and caught up, and names the worst viewer', () => {
		const w = interruptions({
			a: { ...none, watching: 100 },
			b: { ...none, watching: 90, stalled: 4, catching: 6, skipped: 8.5, stalls: 2, catchUps: 1 },
			c: { ...none, watching: 97, stalled: 2.5, seeking: 30, stalls: 1, restarts: 1, catching: 0.5 }
		});
		expect(w).toMatchObject({ interrupted: 13, stalled: 6.5, catching: 6.5, skipped: 8.5, stalls: 3, catchUps: 1, restarts: 1 });
		expect(w.worst).toEqual({ peer: 'b', interrupted: 10 });
		// in step: of the time the room played for a viewer, the share its video moved. A seek is nobody's interruption.
		expect(w.inStep).toBeCloseTo(287 / 300, 6);
		expect(w.worstInStep).toEqual({ peer: 'b', share: 0.9 });
	});

	it('is all in step with nothing interrupted, and has no worst viewer', () => {
		const w = interruptions({ a: { ...none, watching: 60 }, b: { ...none, watching: 61, seeking: 4 } });
		expect(w).toMatchObject({ interrupted: 0, skipped: 0, inStep: 1, worst: null, worstInStep: null });
	});

	it('reads a run from before the ledger by its stalled seconds, with no share', () => {
		const w = interruptions({ a: { stalled: 7, stalls: 2 }, b: { stalled: 0, stalls: 0 } });
		expect(w).toMatchObject({ interrupted: 7, stalled: 7, catching: 0, stalls: 2, inStep: null, worstInStep: null });
		expect(w.worst).toEqual({ peer: 'a', interrupted: 7 });
	});

	it('has nothing to say of a viewer that never played', () => {
		expect(interruptions({ a: none }).inStep).toBeNull();
		expect(interruptions({}).interrupted).toBe(0);
	});
});

describe('control over room links while a peer has no path', () => {
	const applied = { a: { 1000: 1100, 3000: 3150 }, b: { 1000: 1120 }, c: { 2000: 2100, 3000: 3100 } };

	it('expects nothing of a peer in the dark, and nothing from it: no room link can carry it', () => {
		// b is dark for the second and third publishes; the second is its own
		const waits = controlWaits([
			{ by: 'c', at: 1000, to: ['a', 'b', 'c'] },
			{ by: 'b', at: 2000, to: ['a', 'b', 'c'], dark: ['b'] },
			{ by: 'c', at: 3000, to: ['a', 'b', 'c'], dark: ['b'] }
		], applied);
		expect(waits).toEqual({ a: [100, 150], b: [120] });
	});

	it('still counts a peer that is back and hasn\'t caught up as having missed', () => {
		const waits = controlWaits([{ by: 'c', at: 3000, to: ['a', 'b', 'c'] }], applied);
		expect(waits.b).toEqual([Infinity]);
	});
});

