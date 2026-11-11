import { afterEach, describe, expect, it, vi } from 'vitest';
import { Candidates, compactJson, failure, familyOf, pairFamily, parseCandidateLine, probe, probeMapping, signalBody } from './webrtc';
import { Fault } from '../fault';
import { STUN_SERVERS } from '../../../convex/cowatchIce';

// Synthetic candidates (documentation addresses), as Chrome writes them. Chrome hides a srflx candidate's base behind
// 0.0.0.0 / :: when it uses mDNS names for host candidates.
const CLOUDFLARE = 'stun:stun.cloudflare.com:3478', GOOGLE = 'stun:stun.l.google.com:19302';
const host4 = 'candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host generation 0 ufrag abcd network-id 1';
const hostMdns = 'candidate:2 1 udp 2122260223 4b1f0c2e-1d2a-4f00-9a8e-2c1b3e4d5f60.local 54321 typ host generation 0';
const host6 = 'candidate:3 1 udp 2122262783 2001:db8::5 54322 typ host generation 0';
const hostTcp = 'candidate:4 1 tcp 1518280447 192.168.1.5 9 typ host tcptype active generation 0';
const srflx = (port: number, addr = '203.0.113.7', base = '0.0.0.0 rport 0') => `candidate:5 1 udp 1686052607 ${addr} ${port} typ srflx raddr ${base} generation 0`;
const srflx6 = 'candidate:6 1 udp 1686052863 2001:db8:1::5 54322 typ srflx raddr :: rport 0 generation 0';
const relay = 'candidate:7 1 udp 41885439 198.51.100.9 3478 typ relay raddr 203.0.113.7 rport 40001 generation 0';

describe('candidate classification', () => {
	it('tells IPv4, IPv6 and mDNS names apart, and reads a line’s fields', () => {
		expect([familyOf('192.0.2.1'), familyOf('2001:db8::1'), familyOf('::ffff:192.0.2.1'), familyOf('abc-def.local'), familyOf('ABC.LOCAL.')])
			.toEqual(['v4', 'v6', 'v6', 'mdns', 'mdns']);
		expect([familyOf('relay.example'), familyOf(''), familyOf(undefined)]).toEqual([undefined, undefined, undefined]);
		expect(parseCandidateLine(`a=${srflx(40001)}`)).toEqual({ type: 'srflx', family: 'v4', udp: true, addr: '203.0.113.7', port: '40001', base: undefined });
		expect(parseCandidateLine(srflx(40001, '203.0.113.7', '192.168.1.5 rport 54321'))?.base).toBe('192.168.1.5 54321');
		expect(parseCandidateLine(hostTcp)).toMatchObject({ type: 'host', family: 'v4', udp: false });
		expect(parseCandidateLine('candidate:1 1 udp 1 192.0.2.1 1 typ bogus')).toBeUndefined();
		expect(parseCandidateLine('not a candidate')).toBeUndefined();
		expect([pairFamily('192.0.2.1'), pairFamily(undefined, '2001:db8::1'), pairFamily('x.local', '192.0.2.1'), pairFamily('x.local')]).toEqual(['v4', 'v6', 'v4', undefined]);
	});
	it('counts each side by type and family, keeping the counts by type as they were', () => {
		const c = new Candidates();
		for (const line of [host4, hostMdns, host6, hostTcp]) c.gathered('host', line);
		c.gathered('srflx', srflx(40001), CLOUDFLARE);
		c.gathered('srflx', srflx6, GOOGLE);
		for (const line of [hostMdns, srflx(50001, '198.51.100.20'), relay]) c.received(line);
		const r = c.report('gathering');
		expect(r.local).toEqual({ host: 4, srflx: 2, prflx: 0, relay: 0 });
		expect(r.localFamilies).toEqual({ host: { v4: 2, v6: 1, mdns: 1 }, srflx: { v4: 1, v6: 1 } });
		expect(r.remote).toEqual({ host: 1, srflx: 1, prflx: 0, relay: 1 });
		expect(r.remoteFamilies).toEqual({ host: { v4: 0, v6: 0, mdns: 1 }, srflx: { v4: 1, v6: 0 }, relay: { v4: 1, v6: 0 } });
	});
	it('names a mapping that varies as soon as two servers give one address two ports', () => {
		const c = new Candidates();
		c.gathered('srflx', srflx(40001), CLOUDFLARE);
		expect(c.report('gathering').mapping).toBe('unknown');
		c.gathered('srflx', srflx(40002), GOOGLE);
		const r = c.report('gathering');
		expect(r.mapping).toBe('varies');
		expect(r.stun).toEqual({ 'stun.cloudflare.com': { v4: 'answered', v6: 'none' }, 'stun.l.google.com': { v4: 'answered', v6: 'none' } });
	});
	it('doesn’t take two interfaces, or two public addresses, for a mapping that varies', () => {
		const bases = new Candidates();
		bases.gathered('srflx', srflx(40001, '203.0.113.7', '192.168.1.5 rport 54321'), CLOUDFLARE);
		bases.gathered('srflx', srflx(40002, '203.0.113.7', '10.0.0.5 rport 54400'), GOOGLE);
		const addresses = new Candidates();
		addresses.gathered('srflx', srflx(40001), CLOUDFLARE);
		addresses.gathered('srflx', srflx(40002, '198.51.100.20'), GOOGLE);
		// One server, two hidden bases: two sockets, each with its own port.
		const server = new Candidates();
		server.gathered('srflx', srflx(40001), CLOUDFLARE);
		server.gathered('srflx', srflx(40002), CLOUDFLARE);
		for (const c of [bases, addresses, server]) expect(c.report('complete').mapping).toBe('unknown');
	});
	it('names a mapping stable once gathering ends with one IPv4 srflx and no server failing on IPv4', () => {
		const c = new Candidates();
		c.gathered('host', hostMdns);
		c.gathered('srflx', srflx(40001), CLOUDFLARE);
		// The second server may still answer, or time out: nothing is known yet.
		expect(c.report('gathering').mapping).toBe('unknown');
		expect(c.report('gathering').stun['stun.l.google.com']).toEqual({ v4: 'none', v6: 'none' });
		// An IPv6 failure says nothing of the IPv4 mapping.
		c.error(701, GOOGLE, '2001:db8::5');
		const r = c.report('complete');
		expect(r.mapping).toBe('stable');
		// It answered with the same address and port, so the browser dropped its candidate as a copy.
		expect(r.stun).toEqual({ 'stun.cloudflare.com': { v4: 'answered', v6: 'none' }, 'stun.l.google.com': { v4: 'same', v6: 'error' } });
		expect(r.stunErrors).toEqual([701]);
	});
	it('says only one server answered when the other failed on IPv4, and knows nothing then', () => {
		const c = new Candidates();
		c.gathered('srflx', srflx(40001), CLOUDFLARE);
		c.error(701, GOOGLE, '192.168.1.5');
		c.error(701, GOOGLE, null);
		const r = c.report('complete');
		expect(r.mapping).toBe('unknown');
		expect(r.stun['stun.l.google.com']).toEqual({ v4: 'error', v6: 'none' });
		expect(r.stunErrors).toEqual([701]);
		// A server that answered after an error counts as answered; an error after an answer doesn't undo it.
		c.gathered('srflx', srflx(40001), GOOGLE);
		c.error(701, CLOUDFLARE, '192.168.1.5');
		expect(c.report('complete').stun).toEqual({ 'stun.cloudflare.com': { v4: 'answered', v6: 'none' }, 'stun.l.google.com': { v4: 'answered', v6: 'none' } });
	});
	it('can’t name a mapping without knowing which server gave a candidate, or without one', () => {
		const anonymous = new Candidates();
		anonymous.gathered('srflx', srflx(40001), undefined);
		anonymous.gathered('srflx', srflx(40001), '');
		const none = new Candidates();
		none.gathered('host', host4);
		const v6 = new Candidates();
		v6.gathered('srflx', srflx6, GOOGLE);
		for (const c of [anonymous, none, v6]) expect(c.report('complete').mapping).toBe('unknown');
		expect(anonymous.report('complete').stun).toEqual({ 'stun.cloudflare.com': { v4: 'none', v6: 'none' }, 'stun.l.google.com': { v4: 'none', v6: 'none' } });
		// A TURN server's srflx, or an unknown server's, answers for no STUN server.
		const turn = new Candidates([...STUN_SERVERS, { urls: ['turn:relay.example:3478'] }]);
		turn.gathered('srflx', srflx(40001), 'turn:relay.example:3478?transport=udp');
		expect(Object.keys(turn.report('complete').stun)).toEqual(['stun.cloudflare.com', 'stun.l.google.com']);
		expect(turn.report('complete').mapping).toBe('unknown');
	});
	it('reads the remote’s mapping from its candidates: two ports for one address vary', () => {
		const c = new Candidates();
		c.received(srflx(50001, '198.51.100.20'));
		expect(c.report('complete').remoteMapping).toBe('unknown');
		c.received(srflx(50001, '198.51.100.20')); // the same candidate, in its SDP and trickled
		expect(c.report('complete').remoteMapping).toBe('unknown');
		c.received(srflx(50002, '198.51.100.20'));
		expect(c.report('complete').remoteMapping).toBe('varies');
		expect(c.report('complete').mapping).toBe('unknown');
	});
	it('reports no address, port or base', () => {
		const c = new Candidates();
		for (const line of [host4, hostMdns, host6]) { c.gathered('host', line); c.received(line); }
		c.gathered('srflx', srflx(40001, '203.0.113.7', '192.168.1.5 rport 54321'), CLOUDFLARE);
		c.gathered('srflx', srflx(40002, '203.0.113.7', '192.168.1.5 rport 54321'), GOOGLE);
		c.received(srflx(50001, '198.51.100.20')); c.received(srflx(50002, '198.51.100.20')); c.received(relay);
		c.error(701, GOOGLE, '2001:db8::5');
		const json = JSON.stringify(c.report('complete'));
		for (const secret of ['192.168', '203.0.113', '198.51.100', '2001:db8', '.local', '4b1f', '54321', '40001', '40002', '50001', '3478', '19302', 'stun:'])
			expect(json).not.toContain(secret);
		expect(c.report('complete')).toMatchObject({ mapping: 'varies', remoteMapping: 'varies' });
	});
});

describe('IP reach', () => {
	it('names the families an end showed public (srflx) candidates in, never a hidden or private host', () => {
		const c = new Candidates();
		expect([c.reach('local'), c.reach('remote')]).toEqual([undefined, undefined]);
		c.gathered('host', 'candidate:1 1 udp 2122260223 abc.local 50000 typ host generation 0');
		c.gathered('host', 'candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host generation 0');
		expect(c.reach('local')).toBe(undefined);
		c.gathered('srflx', srflx(40001), CLOUDFLARE);
		expect(c.reach('local')).toBe('v4');
		c.gathered('srflx', srflx6, GOOGLE);
		expect(c.reach('local')).toBe('v4+v6');
		c.received(srflx6);
		expect(c.reach('remote')).toBe('v6');
	});
});

describe('relays', () => {
	const RELAYS = [...STUN_SERVERS, { urls: 'turn:a.example:3478', username: 'u', credential: 'p' }, { urls: 'turn:b.example:3478', username: 'u', credential: 'p' }];
	it('classifies relay errors by position', () => {
		const c = new Candidates(RELAYS);
		c.error(401, 'turn:a.example:3478');
		c.error(701, 'turn:b.example:3478');
		expect(c.report('complete').relay).toEqual(['auth', 'unreachable']);
		c.gathered('relay', relay, 'turn:a.example:3478');
		expect(c.report('complete').relay).toEqual(['answered', 'unreachable']);
		// An error after an answer doesn't undo it; a wrong password says more than a timeout.
		c.error(701, 'turn:a.example:3478');
		c.error(401, 'turn:b.example:3478');
		expect(c.report('complete').relay).toEqual(['answered', 'auth']);
	});
	it('matches a relay by host and port, however the browser writes its URL', () => {
		const c = new Candidates([...STUN_SERVERS, { urls: ['turn:A.example?transport=udp', 'turns:a.example:443?transport=tcp'], username: 'u', credential: 'p' },
			{ urls: 'turn:a.example:3479', username: 'u', credential: 'p' }, { urls: 'turn:[2001:db8::9]:3478', username: 'u', credential: 'p' }]);
		c.error(401, 'turns:a.example:443');
		c.error(701, 'turn:[2001:db8::9]:3478?transport=udp');
		c.error(701, 'turn:a.example:3480');
		expect(c.report('complete').relay).toEqual(['auth', 'none', 'unreachable']);
		c.gathered('relay', relay, 'turn:a.example:3478?transport=udp');
		expect(c.report('complete').relay).toEqual(['answered', 'none', 'unreachable']);
		// A relay's srflx, or a STUN server's, answers for no relay.
		c.gathered('srflx', srflx(40001), 'turn:a.example:3479');
		c.gathered('relay', relay, CLOUDFLARE);
		expect(c.report('complete').relay).toEqual(['answered', 'none', 'unreachable']);
	});
	it('has no relay field without relays', () => {
		const c = new Candidates();
		c.error(701, GOOGLE);
		expect('relay' in c.report('complete')).toBe(false);
		expect('relay' in new Candidates([...STUN_SERVERS, { urls: 'stun:a.example:3478' }]).report('complete')).toBe(false);
	});
	it('never puts relay hosts or credentials in a report', () => {
		const c = new Candidates(RELAYS);
		c.error(401, 'turn:a.example:3478');
		c.gathered('relay', relay, 'turn:b.example:3478');
		const r = c.report('complete'), json = JSON.stringify(r);
		for (const secret of ['a.example', 'b.example', 'turn:', '3478']) expect(json).not.toContain(secret);
		expect(JSON.stringify(Object.values(r))).not.toMatch(/"[pu]"/);
	});
});

describe('mapping probe', () => {
	afterEach(() => { vi.useRealTimers(); });
	/** A connection that gathers `lines` (srflx, from `url`s) once its offer is set, then ends unless `end` is false. */
	function fake(lines: [string, string][], end = true) {
		const pc = { onicecandidate: null as ((e: { candidate: { type: string; candidate: string; url: string } | null }) => void) | null,
			onicecandidateerror: null, config: undefined as RTCConfiguration | undefined,
			createDataChannel: vi.fn(), createOffer: vi.fn(async () => ({ type: 'offer', sdp: 'fixture SDP' })),
			setLocalDescription: vi.fn(async () => {
				setTimeout(() => {
					for (const [line, url] of lines) pc.onicecandidate?.({ candidate: { type: 'srflx', candidate: line, url } });
					if (end) pc.onicecandidate?.({ candidate: null });
				}, 100);
			}),
			close: vi.fn() };
		const make = (c: RTCConfiguration) => { pc.config = c; return pc as unknown as RTCPeerConnection; };
		return { pc, make };
	}
	it('names a mapping that varies from two servers giving two ports', async () => {
		const { pc, make } = fake([[srflx(40001), CLOUDFLARE], [srflx(40002), GOOGLE]]);
		vi.useFakeTimers();
		const mapping = probeMapping({ iceServers: STUN_SERVERS }, make);
		await vi.advanceTimersByTimeAsync(200);
		expect(await mapping).toBe('varies');
		expect(pc.config).toEqual({ iceServers: STUN_SERVERS });
		expect(pc.createDataChannel).toHaveBeenCalled();
		expect(pc.close).toHaveBeenCalledOnce();
	});
	it('gives the families it reached STUN in along with the mapping', async () => {
		const { make } = fake([[srflx(40001), CLOUDFLARE], [srflx6, GOOGLE]]);
		vi.useFakeTimers();
		const found = probe({ iceServers: STUN_SERVERS }, make);
		await vi.advanceTimersByTimeAsync(200);
		expect(await found).toEqual({ mapping: 'stable', reach: 'v4+v6' });
		expect(await probe({}, () => { throw new Error('no WebRTC'); })).toEqual({ mapping: 'unknown' });
	});
	it('names a mapping stable from one srflx once gathering ends', async () => {
		const { pc, make } = fake([[srflx(40001), CLOUDFLARE]]);
		vi.useFakeTimers();
		const mapping = probeMapping({ iceServers: STUN_SERVERS }, make);
		await vi.advanceTimersByTimeAsync(200);
		expect(await mapping).toBe('stable');
		expect(pc.close).toHaveBeenCalledOnce();
	});
	it('knows nothing when gathering doesn’t end within its time', async () => {
		const { pc, make } = fake([[srflx(40001), CLOUDFLARE]], false);
		vi.useFakeTimers();
		let mapping: string | undefined;
		void probeMapping({ iceServers: STUN_SERVERS }, make, 3000).then((m) => { mapping = m; });
		await vi.advanceTimersByTimeAsync(2999);
		expect([mapping, pc.close.mock.calls.length]).toEqual([undefined, 0]);
		await vi.advanceTimersByTimeAsync(1);
		expect(mapping).toBe('unknown');
		expect(pc.close).toHaveBeenCalledOnce();
	});
	it('knows nothing, and closes, if the offer fails or never comes', async () => {
		const failing = fake([]);
		failing.pc.createOffer.mockRejectedValueOnce(new Error('no'));
		expect(await probeMapping({ iceServers: STUN_SERVERS }, failing.make)).toBe('unknown');
		expect(failing.pc.close).toHaveBeenCalledOnce();
		const stuck = fake([]);
		stuck.pc.createOffer.mockReturnValueOnce(new Promise(() => {}));
		vi.useFakeTimers();
		const mapping = probeMapping({ iceServers: STUN_SERVERS }, stuck.make);
		await vi.advanceTimersByTimeAsync(3000);
		expect(await mapping).toBe('unknown');
		expect(stuck.pc.close).toHaveBeenCalledOnce();
		expect(await probeMapping({}, () => { throw new Error('no WebRTC'); })).toBe('unknown');
	});
});

describe('what an offer says it is for', () => {
	it('is kept on an offer and on a request for one, when true; anything else is dropped, and an answer says nothing', () => {
		expect(signalBody({ k: 'offer', sdp: 'o', join: true, extra: true })).toEqual({ k: 'offer', sdp: 'o', join: true, extra: true });
		expect(signalBody({ k: 'reverse', join: true })).toEqual({ k: 'reverse', join: true });
		expect(signalBody({ k: 'offer', sdp: 'o', join: 1, extra: 'yes' })).toEqual({ k: 'offer', sdp: 'o' });
		expect(signalBody({ k: 'answer', sdp: 'a', join: true, extra: true })).toEqual({ k: 'answer', sdp: 'a' });
		expect(signalBody({ k: 'cancel', join: true })).toEqual({ k: 'cancel' });
	});
});

describe('a connection failure', () => {
	it('is a stage and a stable code in no language, with the name of what caused it and none of its text', () => {
		const e = failure('ice', 'iceNoPath');
		expect(e.failure).toEqual({ stage: 'ice', code: 'iceNoPath' });
		expect(e).toBeInstanceOf(Fault);
		expect(e.code).toBe('cowatch.ice.iceNoPath');
		expect(failure('answer', 'rejectedRemote.offer', new TypeError('a=candidate:1 10.0.0.1')).failure)
			.toEqual({ stage: 'answer', code: 'rejectedRemote.offer', error: 'TypeError' });
	});
});

describe('compact report JSON', () => {
	it('puts what fits on one line and stays the same JSON', () => {
		const value = { browser: 'x'.repeat(120), connections: [{ link: 'a', local: { host: 1, srflx: 2 }, gone: undefined, stun: { s: { v4: 'answered', v6: 'none' } }, list: [] }], empty: {} };
		const text = compactJson(value, 60);
		expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(value)));
		expect(text).toContain('"local": {"host":1,"srflx":2}');
		expect(text).toContain('"stun": {"s":{"v4":"answered","v6":"none"}}');
		expect(text.split('\n').length).toBeLessThan(JSON.stringify(value, null, 2).split('\n').length);
		expect(compactJson(null)).toBe('null');
		expect(compactJson([undefined])).toBe('[null]');
	});
});
