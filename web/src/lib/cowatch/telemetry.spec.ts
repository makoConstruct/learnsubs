import { describe, expect, it } from 'vitest';
import { linkTelemetry, rates, type Telemetry } from './telemetry';

const link = (bytesIn: number, bytesOut: number, pair?: { local: string; remote: string; protocol: string; rttMs?: number }) =>
	({ bytesIn, bytesOut, path: pair }) as never;
const at = (ms: number, links: Telemetry['links']): Telemetry => ({ at: ms, links, nats: {} });

describe('linkTelemetry', () => {
	it('sums bytes over every lane and takes the path from the first', () => {
		const t = linkTelemetry('ana', 'neighbour', [link(100, 10, { local: 'srflx', remote: 'relay', protocol: 'udp', rttMs: 40 }), link(50, 5)]);
		expect(t).toEqual({ peer: 'ana', kind: 'neighbour', lanes: 2, bytesIn: 150, bytesOut: 15,
			path: { local: 'srflx', remote: 'relay', protocol: 'udp', rttMs: 40 } });
	});
});

describe('rates', () => {
	it('gives bits per second down and up for each peer seen in both snapshots, and their totals', () => {
		const a = at(1000, [{ peer: 'ana', kind: 'neighbour', lanes: 1, bytesIn: 0, bytesOut: 0 }]);
		const b = at(3000, [{ peer: 'ana', kind: 'neighbour', lanes: 1, bytesIn: 500_000, bytesOut: 25_000 },
			{ peer: 'bo', kind: 'child', lanes: 1, bytesIn: 9, bytesOut: 9 }]);
		const r = rates(a, b);
		expect(r.peers.get('ana')).toEqual({ down: 2_000_000, up: 100_000 });
		expect(r.peers.has('bo')).toBe(false); // nothing to compare with yet
		expect(r.total).toEqual({ down: 2_000_000, up: 100_000 });
	});
	it('never goes negative when a lane closes and its bytes leave the sum', () => {
		const r = rates(at(0, [{ peer: 'ana', kind: 'neighbour', lanes: 2, bytesIn: 1000, bytesOut: 1000 }]),
			at(1000, [{ peer: 'ana', kind: 'neighbour', lanes: 1, bytesIn: 400, bytesOut: 1200 }]));
		expect(r.peers.get('ana')).toEqual({ down: 0, up: 1600 });
	});
	it('gives nothing without an earlier snapshot or time between them', () => {
		const b = at(1000, [{ peer: 'ana', kind: 'neighbour', lanes: 1, bytesIn: 1, bytesOut: 1 }]);
		expect(rates(null, b).peers.size).toBe(0);
		expect(rates(b, b).peers.size).toBe(0);
	});
});
