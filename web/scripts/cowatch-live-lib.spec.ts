import { describe, expect, it } from 'vitest';
import { natClass } from '../src/lib/cowatch/overlay';
import { cachedPercent, gateCandidates, isStandIn, linkSpec, localSdp, parseCandidate, playbackChanges, standIn, stunMapped, stunRequest, summarize, summaryText,
	through, withAddress, type Sample, type SummaryInput } from './cowatch-live-lib';

const host = 'candidate:1 1 udp 2113937151 10.1.50.42 54539 typ host generation 0';
const srflx = 'candidate:2 1 udp 1677729535 114.23.157.133 54539 typ srflx raddr 10.1.50.42 rport 54539 generation 0';

describe('stand-in candidates', () => {
	const fresh = () => { const known = new Map<string, string>(); let port = 20000; return { known, next: () => port++ }; };
	it('hides the address behind an unreachable stand-in, one per real endpoint, kept', () => {
		const { known, next } = fresh();
		const a = standIn(host, 3, known, next)!, b = standIn(`a=${host}`, 3, known, next)!;
		expect(a).toMatchObject({ real: '10.1.50.42:54539', fake: '192.0.2.3:20000', fresh: true });
		expect(a.line).toBe('candidate:1 1 udp 2113937151 192.0.2.3 20000 typ host generation 0');
		expect(b).toMatchObject({ fake: a.fake, fresh: false });
		expect(isStandIn('192.0.2.3') && isStandIn('198.51.100.1') && isStandIn('203.0.113.9') && !isStandIn('10.1.50.42')).toBe(true);
	});
	it('drops what the proxy can\'t carry: TCP, IPv6, mDNS names', () => {
		const { known, next } = fresh();
		expect(standIn('candidate:3 1 tcp 1518280447 10.1.50.42 9 typ host tcptype active', 1, known, next)).toBeNull();
		expect(standIn('candidate:4 1 udp 2113939711 2406:1e00::5 57453 typ host', 1, known, next)).toBeNull();
		expect(standIn('candidate:5 1 udp 2113937151 4b1f.local 54321 typ host', 1, known, next)).toBeNull();
	});
	it('keeps the NAT class the candidates show', () => {
		const { known, next } = fresh();
		const sent = (lines: string[]) => lines.map((l) => standIn(l, 1, known, next)!.line);
		expect(natClass(sent([host, srflx]))).toBe(natClass([host, srflx])); // cone: host and srflx stay apart
		const other = 'candidate:6 1 udp 1677729535 114.23.157.133 61000 typ srflx raddr 10.1.50.42 rport 54539 generation 0';
		expect(natClass(sent([host, srflx, other]))).toBe('symmetric'); // a mapping that varies still does
	});
	it('puts a description\'s candidates through, and a gate\'s after them (or at the end, trickling)', () => {
		const { known, next } = fresh();
		const sdp = ['v=0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', `a=${host}`, `a=${srflx}`, 'a=candidate:9 1 udp 1 2406::1 5 typ host', 'a=end-of-candidates', ''].join('\r\n');
		const gate = gateCandidates({ id: 4, v4: { ip: '114.23.157.133', port: 62628 }, v6: { ip: '2406::2', port: 5000 } });
		const out = localSdp(sdp, (l) => standIn(l, 2, known, next)?.line ?? null, gate).split('\r\n');
		expect(out.filter((l) => l.startsWith('a=candidate:')).map((l) => l.split(' ')[4])).toEqual(['192.0.2.2', '198.51.100.2', '114.23.157.133', '2406::2']);
		expect(out.at(-2)).toBe('a=end-of-candidates');
		const trickling = localSdp(['v=0', 'a=mid:0', ''].join('\r\n'), () => null, gate).split('\r\n');
		expect(trickling.slice(2)).toEqual([...gate.map((g) => `a=${g}`), '']);
		expect(gateCandidates({ id: 1, v4: null, v6: null })).toEqual([]);
	});
});

describe('the script\'s side', () => {
	it('reads a candidate and gives it another address', () => {
		expect(parseCandidate(`a=${srflx}`)).toEqual({ protocol: 'udp', address: '114.23.157.133', port: 54539, type: 'srflx' });
		expect(parseCandidate('candidate:1 1 udp')).toBeNull();
		expect(withAddress(srflx, '10.1.50.42', 60000)).toBe('candidate:2 1 udp 1677729535 10.1.50.42 60000 typ srflx raddr 10.1.50.42 rport 54539 generation 0');
	});
	it('takes a link by scenario or as --net gives it', () => {
		expect(linkSpec('e50')).toEqual({ rtt: 40, loss: 0, up: 50, down: 50, queue: 100 });
		expect(linkSpec('up=8,down=40,rtt=50')).toMatchObject({ up: 8, down: 40, rtt: 50 });
		expect(() => linkSpec('nonsense')).toThrow();
	});
	it('reads STUN\'s answer for its own request only', () => {
		const tx = new Uint8Array(12).fill(7), req = stunRequest(tx);
		expect([req.readUInt16BE(0), req.readUInt32BE(4), req.length]).toEqual([1, 0x2112a442, 20]);
		const res = Buffer.alloc(32);
		res.writeUInt16BE(0x0101, 0); res.writeUInt16BE(12, 2); res.writeUInt32BE(0x2112a442, 4); Buffer.from(tx).copy(res, 8);
		res.writeUInt16BE(0x0020, 20); res.writeUInt16BE(8, 22); res[25] = 1;
		res.writeUInt16BE(62628 ^ 0x2112, 26); res.writeUInt32BE((((114 << 24) | (23 << 16) | (157 << 8) | 133) ^ 0x2112a442) >>> 0, 28);
		expect(stunMapped(res, tx)).toEqual({ ip: '114.23.157.133', port: 62628 });
		expect(stunMapped(res, new Uint8Array(12))).toBeNull();
	});
	it('adds up the proxy\'s sockets per peer, each way', () => {
		const t = through([[1, 'Sim_1', 'ext', 10, 1, 1000], [2, 'ext', 'Sim_1', 20, 0, 5000], [3, 'Sim_1', 'Sim_2', 5, 2, 300]]);
		expect(t.Sim_1).toEqual({ bytesOut: 1300, bytesIn: 5000, packetsOut: 15, packetsIn: 20, dropsOut: 3, dropsIn: 0 });
		expect(t.Sim_2).toMatchObject({ bytesIn: 300, bytesOut: 0 });
	});
	it('reads the cached share from a roster status', () => {
		expect(cachedPercent('in step · cached 37%', 'cached {percent}%')).toBe(37);
		expect(cachedPercent('in step', 'cached {percent}%')).toBeNull();
	});
});

describe('the summary', () => {
	const sample = (peer: string, s: number, o: Partial<Sample> = {}): Sample => ({
		peer, s, at: 1000 * s, load: 3, calls: {}, opened: {}, roster: [], video: null, pcs: [], totals: { in: 0, out: 0 }, notice: [], errors: [], ...o });
	const me = (name: string, where: string, seed = false) => ({ name, you: true, seed, where });
	const input = (o: Partial<SummaryInput> = {}): SummaryInput => ({
		names: ['Sim 1', 'Sim 2'], began: { 'Sim 1': 0, 'Sim 2': 4000 }, leaves: [], cores: 10, link: linkSpec('e50'), linkName: 'e50', shaped: true,
		cachedTemplate: 'cached {percent}%', pageErrors: {}, started: 0, ended: 600_000, endedBy: 'time',
		proxy: { lateness: { n: 10, p50: 0.1, p99: 1, max: 2 }, through: through([[1, 'Sim_1', 'Sim_2', 1, 0, 2e6]]) },
		samples: [
			sample('Sim 1', 10, { opened: { 'room/1': 4600, 'film/8': 4800 }, video: { t: 0, paused: true, ready: 4, buffered: 12 }, roster: [me('Sim 1', 'cached 40%'), { name: 'jmz', you: false, seed: true, where: 'has the film' }],
				pcs: [{ labels: 'film/8', state: 'connected', rttMs: 40 }, { labels: 'room/1', state: 'connected', rttMs: 120 }], calls: { 'mutation cowatch:join': 1, 'result cowatch:signals': 3 } }),
			sample('Sim 1', 20, { opened: { 'room/1': 4600, 'film/8': 4800 }, roster: [me('Sim 1', 'full seed', true)], pcs: [{ labels: 'film/8', state: 'connected', rttMs: 60 }, { labels: 'x', state: 'closed', rttMs: 900 }],
				calls: { 'mutation cowatch:join': 1, 'result cowatch:signals': 3 } }),
			sample('Sim 2', 16, { roster: [me('Sim 2', 'cached 12%')], load: 9 }),
			sample('Sim 2', 26, { roster: [me('Sim 2', 'cached 55%')], notice: ['Couldn’t connect'] })
		], ...o });
	it('gives each sim its times, share, bytes, round trips and calls', () => {
		const s = summarize(input());
		expect(s.peers['Sim 1']).toMatchObject({ roomLinkS: 4.6, filmLinkS: 4.8, videoReadyS: 10, fullSeedS: 20, cachedPercent: 100,
			proxyBytes: { out: 2e6, in: 0 }, rttMs: { worst: 120, p95: 120 }, calls: { 'mutation cowatch:join': 1 }, updates: { 'cowatch:signals': 3 } });
		expect(s.peers['Sim 2']).toMatchObject({ roomLinkS: null, fullSeedS: null, cachedPercent: 55, notices: ['Couldn’t connect'], proxyBytes: { in: 2e6, out: 0 } });
		expect(s.others).toEqual(['jmz']);
	});
	it('is invalid past the bench\'s load limit or proxy lateness, and says why', () => {
		expect(summarize(input()).invalid).toEqual(['local 1-min load 9.0 > 0.8 × 10 cores']);
		const late = summarize(input({ cores: 16, proxy: { lateness: { n: 10, p50: 1, p99: 40, max: 700 }, through: {} } }));
		expect(late.valid).toBe(false);
		expect(late.invalid[0]).toMatch(/proxy lateness p99 40/);
		expect(summarize(input({ cores: 16 })).valid).toBe(true);
	});
	it('says how soon each leaver was dropped, and reads as text', () => {
		const s = summarize(input({ leaves: [{ left: 'Sim 2', droppedMs: { 'Sim 1': 210 }, notDropped: [] }] }));
		expect(s.leaves[0].worstMs).toBe(210);
		const text = summaryText(s);
		expect(text).toMatch(/^shaped: e50 \(50\/50 Mbit\/s, rtt 40 ms\)/);
		expect(text).toMatch(/Sim 2 left: gone from 1 rosters, worst 210 ms/);
		expect(summaryText(summarize(input({ shaped: false, unshapedWhy: 'no gate' })))).toMatch(/^UNSHAPED: no gate/);
	});
});

describe('playback changes', () => {
	const act = (t: number, peer = 'K', name = 'jmz') => ({ peer, name, t });
	it('groups one act across pages, and times each page seeing and applying it', () => {
		const c = playbackChanges({
			'Sim 1': { acts: [act(1000), act(9000)], media: [{ type: 'play', t: 1150, pos: 12 }, { type: 'seeking', t: 9010, pos: 40 }, { type: 'seeked', t: 9400, pos: 40 }] },
			'Sim 2': { acts: [act(1080), act(9050)], media: [{ type: 'seeked', t: 1100, pos: 12 }, { type: 'play', t: 1300, pos: 12 }, { type: 'pause', t: 9100, pos: 40 }] }
		});
		expect(c).toHaveLength(2);
		expect(c[0]).toMatchObject({ at: 1000, who: 'jmz', type: 'play', pos: 12, worstAppliedMs: 300,
			sims: { 'Sim 1': { seenMs: 0, appliedMs: 150, applyMs: 150, type: 'play' }, 'Sim 2': { seenMs: 80, appliedMs: 300, applyMs: 220, type: 'play' } } });
		// pages that disagree: the type most of them applied, and each its own
		expect(c[1].sims['Sim 1'].type).toBe('seek');
		expect(c[1].sims['Sim 2']).toMatchObject({ type: 'pause', appliedMs: 100 });
	});
	it('leaves an act with nothing applied (a film, control given) as other', () => {
		const c = playbackChanges({ 'Sim 1': { acts: [act(1000, 'A', 'Sim 1')], media: [{ type: 'play', t: 20_000, pos: 0 }] } });
		expect(c[0]).toMatchObject({ who: 'Sim 1', type: 'other', worstAppliedMs: null, sims: { 'Sim 1': { appliedMs: null } } });
		expect(playbackChanges({})).toEqual([]);
	});
	it('goes in the summary, with its time in the run', () => {
		const s = summarize({ names: ['Sim 1'], began: { 'Sim 1': 0 }, leaves: [], cores: 16, link: linkSpec('e50'), linkName: 'e50', shaped: true,
			cachedTemplate: 'cached {percent}%', pageErrors: {}, started: 0, ended: 60_000, endedBy: 'time', proxy: null,
			samples: [{ peer: 'Sim 1', s: 10, at: 10_000, load: 1, calls: {}, opened: {}, roster: [], video: null, pcs: [], totals: { in: 0, out: 0 }, notice: [], errors: [],
				acts: [act(5000)], media: [{ type: 'pause', t: 5100, pos: 3 }] }] });
		expect(s.playback).toEqual([expect.objectContaining({ runS: 5, type: 'pause', pos: 3, at: new Date(5000).toISOString() })]);
		expect(summaryText(s)).toMatch(/5 s: jmz pause at 3 s; applied by 1\/1 sims, the last 100 ms after the first saw it/);
	});
});
