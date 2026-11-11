import { describe, expect, it } from 'vitest';
import { natClass } from '../src/lib/cowatch/overlay';
import { APPLY_MS, cachedPercent, classify, gateCandidates, isStandIn, linkSpec, localSdp, parseCandidate, playbackChanges, seekTarget, standIn, stunMapped, stunRequest, summarize,
	summaryText, through, withAddress, type RoomSeen, type Sample, type SummaryInput } from './cowatch-live-lib';
import fixture from './cowatch-live-lib.fixture.json';
import { MAX_SEGMENT_SECONDS, READ_AHEAD_SECONDS } from '../src/lib/render/read-ahead';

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
			sample('Sim 1', 10, { opened: { 'room/2': 4600, 'film/10': 4800 }, video: { t: 0, paused: true, ready: 4, buffered: 12 }, roster: [me('Sim 1', 'cached 40%'), { name: 'jmz', you: false, seed: true, where: 'has the film' }],
				pcs: [{ labels: 'film/10', state: 'connected', rttMs: 40 }, { labels: 'room/2', state: 'connected', rttMs: 120 }], calls: { 'mutation cowatch:join': 1, 'result cowatch:signals': 3 } }),
			sample('Sim 1', 20, { opened: { 'room/2': 4600, 'film/10': 4800 }, roster: [me('Sim 1', 'full seed', true)], pcs: [{ labels: 'film/10', state: 'connected', rttMs: 60 }, { labels: 'x', state: 'closed', rttMs: 900 }],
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
	// Recorded: the prod run of 2026-11-03 (4 sims, 15 plays, pauses and seeks by the session's owner; its sims never got
	// a playable video), as its tap's samples had the room every 2 s; and a local shaped run of 2026-11-04 (2 sims at
	// 20 Mbit/s, a host's plays, pauses and seeks, and Sim 1's --seeks 6), as its pages kept the session's playback
	// messages and their videos' events (playback.json).
	type Seen = Parameters<typeof playbackChanges>[0];
	const { 'prod-2026-11-03': prod, 'local-2026-11-04': local } = fixture as unknown as Record<string, Seen>;
	it('reads each play, pause and seek from the room as the session had it, what a sim found on joining left out', () => {
		const c = playbackChanges(prod);
		expect(c.map((x) => x.type)).toEqual(['play', 'seek', 'seek', 'seek', 'seek', 'seek', 'pause', 'play', 'seek', 'seek', 'seek', 'seek', 'seek', 'seek', 'seek']);
		expect(c.map((x) => +x.pos.toFixed(1))).toEqual([33, 120.2, 169.3, 212.6, 259.2, 298.5, 314.2, 314.2, 339.3, 371.6, 402.4, 433.6, 466.6, 502.2, 491]);
		expect(c.every((x) => Object.keys(x.sims).sort().join() === 'Sim 1,Sim 2')).toBe(true); // one change, as each sim saw it
		// A seek is timed from when it was made (the room's epoch); a sample's play or pause, from the first sim to know it.
		expect(c[1]).toMatchObject({ from: 'change', at: 1793740959295, sims: { 'Sim 1': { seenMs: 1492 }, 'Sim 2': { seenMs: 332 } } });
		expect(c[0]).toMatchObject({ from: 'first sim', at: 1793740909627, who: null, sims: { 'Sim 2': { seenMs: 0 }, 'Sim 1': { seenMs: 1159 } } });
		// Stuck seeking, they applied none: the next change came first, but for the last, which they never applied.
		expect(c.every((x) => x.worstAppliedMs === null)).toBe(true);
		expect(c.slice(0, -1).every((x) => x.superseded.length === 2 && x.notApplied.length === 0)).toBe(true);
		expect(c.at(-1)).toMatchObject({ notApplied: ['Sim 2', 'Sim 1'], superseded: [] }); // in the order they knew it
	});
	it('times each sim knowing a change and applying it there: a seek seeked and playable, a play playing, a pause paused', () => {
		const c = playbackChanges(local);
		expect(c.map((x) => `${x.who} ${x.type}`)).toEqual(['Sim 1 seek', 'Host play', 'Host seek', 'Sim 1 seek', 'Host pause', 'Sim 1 seek', 'Host play', 'Host seek',
			'Sim 1 seek', 'Host pause', 'Sim 1 seek', 'Host seek', 'Sim 1 seek']);
		expect(c.every((x) => x.from === 'change')).toBe(true);
		// Sim 1's own seek, inside what it held, in a paused room: both there within 120 ms.
		expect(c[0]).toMatchObject({ pos: 2.2, paused: true, worstAppliedMs: 120, sims: {
			'Sim 1': { seenMs: 0, seekedMs: 11, playableMs: 11, appliedMs: 11, pos: 2.2 }, 'Sim 2': { seenMs: 110, appliedMs: 120, applyMs: 10 } } });
		// A play: each plays with the room; one joining it came in 12.5 s on, as the room got where it aimed.
		expect(c[6].sims).toMatchObject({ 'Sim 1': { playingMs: 398, pos: 137.9 }, 'Sim 2': { playingMs: 12536, pos: 150.2 } });
		// A seek in a playing room: seeked a little ahead, then playing in step; the other sim had the next change first.
		expect(c[7]).toMatchObject({ pos: 20, paused: false, superseded: ['Sim 1'], sims: { 'Sim 2': { seekedMs: 118, playableMs: 118, playingMs: 1041, pos: 20.9 },
			'Sim 1': { appliedMs: null, supersededMs: 4885 } } });
		// A pause where a sim's video was paused already (seeking still) needs nothing of it.
		expect(c[4].sims['Sim 2']).toMatchObject({ alreadyPaused: true, appliedMs: null });
		expect(c[11]).toMatchObject({ pos: 150, worstAppliedMs: 12341, notApplied: [] });
	});
	it('classifies by what changed, and takes no state as a change', () => {
		const o = (x: Partial<RoomSeen>): RoomSeen => ({ t: 0, via: 'playback', film: 'f', paused: true, pos: 0, rate: 1, epoch: 1, ...x });
		expect(classify(o({}), o({ film: 'g', epoch: 2 }))).toBe('film');
		expect(classify(o({}), o({ epoch: 2, paused: false }))).toBe('seek');
		expect(classify(o({}), o({ paused: false }))).toBe('play');
		expect(classify(o({ paused: false }), o({ pos: 3 }))).toBe('pause');
		expect(classify(o({}), o({ rate: 1.5 }))).toBe('rate');
		expect(classify(o({}), o({ ctrlTs: 9 }))).toBeNull();
		expect(classify(o({ via: 'sample', film: undefined }), o({}))).toBeNull(); // a sample from before the tap said which film
		expect(classify(o({ film: null, epoch: 0 }), o({ epoch: 5 }))).toBe('film'); // one put on
	});
	it('takes a film change a sample caught as a film, not a seek', () => {
		const o = (t: number, x: Partial<RoomSeen>): RoomSeen => ({ t, via: 'sample', film: 'f', paused: true, pos: 0, rate: 1, epoch: 1000, ctrlTs: 1000, ...x });
		const c = playbackChanges({ 'Sim 1': { began: 0, room: [o(1500, {}), o(9000, { film: 'g', epoch: 8000, ctrlTs: 8000 })], media: [] } });
		expect(c).toMatchObject([{ type: 'film', at: 8000, applied: [], notApplied: [], superseded: [] }]);
	});
	it('counts only plays, pauses and seeks as applied or not, and none known too near the run\'s end to apply', () => {
		const o = (t: number, x: Partial<RoomSeen>): RoomSeen => ({ t, via: 'playback', film: 'f', paused: true, pos: 0, rate: 1, epoch: 1000, ctrlTs: 1000, now: t, ...x });
		const seen = { 'Sim 1': { began: 0, room: [o(1500, {}), o(5000, { rate: 2, ctrlTs: 5000 }), o(10_000, { epoch: 10_000, ctrlTs: 10_000, pos: 40 })], media: [] } };
		const [rate, seek] = playbackChanges(seen, 30_000);
		expect(rate).toMatchObject({ type: 'rate', applied: [], notApplied: [], superseded: [], tooLate: [] });
		expect(seek).toMatchObject({ type: 'seek', applied: [], notApplied: [], tooLate: ['Sim 1'] }); // 20 s left of the run
		expect(playbackChanges(seen, 10_000 + APPLY_MS)[1]).toMatchObject({ notApplied: ['Sim 1'], tooLate: [] });
		expect(playbackChanges({})).toEqual([]);
	});
	it('goes in the summary, with its time in the run and whether a sim\'s own seek was in what it held', () => {
		const sims = Object.fromEntries(Object.entries(local).map(([n, x]) => [n, x.began!]));
		const s = summarize({ names: ['Sim 1', 'Sim 2'], began: sims, leaves: [], cores: 16, link: linkSpec('e50'), linkName: 'e50', shaped: true,
			cachedTemplate: 'cached {percent}%', pageErrors: {}, started: sims['Sim 1'], ended: sims['Sim 1'] + 150_000, endedBy: 'time', proxy: null,
			seeks: [{ t: local['Sim 1'].began! + 21_000, by: 'Sim 1', from: 0, to: 2.2, fetched: 'inside', heldTo: 8.3, heldAgeS: 0.4 }],
			samples: Object.entries(local).map(([peer, x]) => ({ peer, s: 150, at: 0, load: 1, calls: {}, opened: {}, roster: [], video: null, pcs: [], totals: { in: 0, out: 0 },
				notice: [], errors: [], room: x.room, media: x.media })) });
		expect(s.playback[0]).toMatchObject({ runS: 21, type: 'seek', fetched: 'inside' });
		expect(s.seeks).toEqual([expect.objectContaining({ runS: 21, by: 'Sim 1', fetched: 'inside' })]);
		const text = summaryText(s);
		expect(text).toMatch(/21 s: Sim 1 seek to 2\.2 s \(inside what it held\); applied by 2\/2 sims, the last 120 ms after it was made/);
		expect(text).toMatch(/51 s: Host pause at 143\.4 s; applied by 1\/2 sims \(1 superseded first\)/);
	});
});

describe('a sim\'s seeks', () => {
	const READ_AHEAD = READ_AHEAD_SECONDS + MAX_SEGMENT_SECONDS; // what the player can have read past where it plays
	it('go inside what it holds, past it and what the player reads ahead of it, or anywhere once it holds the film', () => {
		expect(seekTarget(40, 300, { heldTo: 60, ageS: 0 }, false, true, 0.5, READ_AHEAD)).toEqual({ to: 50, fetched: 'inside' });
		expect(seekTarget(40, 300, { heldTo: 60, ageS: 0 }, false, false, 0, READ_AHEAD)).toEqual({ to: 60 + READ_AHEAD, fetched: 'outside' });
		expect(seekTarget(40, 300, { heldTo: 60, ageS: 0 }, false, false, 1, READ_AHEAD)).toEqual({ to: 295, fetched: 'outside' }); // short of the end
		expect(seekTarget(40, 150, { heldTo: 120, ageS: 0 }, false, false, 0.5, READ_AHEAD)).toEqual({ to: 80, fetched: 'inside' }); // nothing past it but the end
		expect(seekTarget(40, 150, null, true, false, 0.2, READ_AHEAD)).toEqual({ to: 29, fetched: 'all' });
	});
	it('allow for how old what the tap said is: what came since, at up to the film\'s pace', () => {
		expect(seekTarget(40, 300, { heldTo: 60, ageS: 2 }, false, false, 0, READ_AHEAD)).toEqual({ to: 62 + READ_AHEAD, fetched: 'outside' });
		expect(seekTarget(70, 300, { heldTo: 60, ageS: 12 }, false, true, 0.5, READ_AHEAD)).toEqual({ to: 60, fetched: 'inside' }); // played past it: its end
	});
	it('don\'t seek when what it holds isn\'t known yet', () => {
		expect(seekTarget(40, 300, null, false, true, 0.5, READ_AHEAD)).toBeNull();
		expect(seekTarget(40, 300, null, false, false, 0.5, READ_AHEAD)).toBeNull();
	});
});
