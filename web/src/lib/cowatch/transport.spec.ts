import { afterEach, describe, expect, it, vi } from 'vitest';
import { pack, PACKED } from './protocol';
import { CHANNEL, Link } from './transport';
import { ConnectionError, failure, FRAME, HEADER, parseSignal, type Diagnostic, type SignalBody } from './webrtc';

function peers(maxMessageSize = 65536, channel = true, iceServers?: RTCIceServer[]) {
	const pc = { connectionState: 'new', iceConnectionState: 'new', iceGatheringState: 'new', signalingState: 'stable',
		sctp: { maxMessageSize, transport: { state: 'connected' } }, remoteDescription: null, localDescription: { sdp: 'fixture SDP' },
		createOffer: vi.fn(async () => ({ type: 'offer', sdp: 'fixture SDP' })),
		createAnswer: vi.fn(async () => ({ type: 'answer', sdp: 'fixture SDP' })),
		setLocalDescription: vi.fn(async () => {}),
		setRemoteDescription: vi.fn(async (s: RTCSessionDescriptionInit) => { pc.remoteDescription = s as never; }),
		addIceCandidate: vi.fn(async () => {}), close: vi.fn(() => {}), getConfiguration: () => ({ ...(iceServers && { iceServers }) }),
		onicecandidate: null as ((e: { candidate: { type: 'host' | 'srflx' | 'relay'; toJSON: () => RTCIceCandidateInit } | null }) => void) | null,
		onicegatheringstatechange: null as (() => void) | null };
	const dc = Object.assign(new EventTarget(), { label: CHANNEL, readyState: 'open', bufferedAmount: 0, bufferedAmountLowThreshold: 0, binaryType: 'arraybuffer',
		send: vi.fn((_data: unknown) => {}), close: vi.fn(() => {}) });
	const reports: Diagnostic[] = [], sent: SignalBody[] = [];
	const link = new Link('peer', 'fixture', pc as unknown as RTCPeerConnection, 'offerer', async (s) => { sent.push(s); }, (d) => reports.push(d));
	if (channel) link.channel(dc as unknown as RTCDataChannel);
	return { pc, dc, link, reports, sent };
}
afterEach(() => vi.useRealTimers());

describe('WebRTC transport', () => {
	it('refuses a negotiated message limit too small for a frame, and peers on another protocol', async () => {
		const small = peers(16384);
		await expect(small.link.sendBlock(1, 0, 0, new Uint8Array(1))).rejects.toMatchObject({ failure: { stage: 'transfer', code: 'limitTooSmall' } });
		small.link.close();
		const { link, dc } = peers(65536, false);
		link.channel(Object.assign(dc, { label: 'film' }) as unknown as RTCDataChannel);
		expect(link.closed).toBe(true);
		expect(link.problem?.stage).toBe('welcome');
	});
	it('checks a channel against its own label; one that isn\'t a film link\'s takes binary alone', () => {
		const { pc, dc } = peers(65536, false), got: ArrayBuffer[] = [];
		const room = new Link('peer', 'fixture', pc as unknown as RTCPeerConnection, 'offerer', async () => {}, () => {}, false, 'room/2');
		room.channel(Object.assign(dc, { label: CHANNEL }) as unknown as RTCDataChannel);
		expect(room.closed).toBe(true);
		const other = peers(65536, false), link = new Link('peer', 'fixture', other.pc as unknown as RTCPeerConnection, 'offerer', async () => {}, () => {}, false, 'room/2');
		link.onbinary = (b) => got.push(b);
		link.channel(Object.assign(other.dc, { label: 'room/2' }) as unknown as RTCDataChannel);
		expect(link.closed).toBe(false);
		const message = (data: unknown) => (other.dc as unknown as { onmessage(e: { data: unknown }): void }).onmessage({ data });
		message(new Uint8Array([PACKED, 1]).buffer);
		message('not json');
		message(JSON.stringify({ t: 'error', stage: 'transfer' }));
		expect(link.closed).toBe(false);
		expect(got.length).toBe(1);
	});
	it('takes a channel error before the welcome as the other end letting go, not as a path that failed', () => {
		const open = peers();
		open.link.setStage('welcome');
		(open.dc as unknown as { onerror(): void }).onerror();
		expect(open.link.problem?.stage).toBe('welcome');
		const unopened = peers();
		unopened.link.setStage('ice');
		(unopened.dc as unknown as { onerror(): void }).onerror();
		expect(unopened.link.problem?.stage).toBe('channel');
	});
	it('sends a block in frames that start at multiples of FRAME, offset into its piece', async () => {
		const { link, dc } = peers(), bytes = new Uint8Array(180000).map((_, i) => i % 251), off = 1 << 18;
		await link.sendBlock(1, 3, off, bytes);
		const reconstructed = new Uint8Array(bytes.length);
		for (const [data] of dc.send.mock.calls) {
			const frame = data as Uint8Array<ArrayBuffer>, view = new DataView(frame.buffer);
			expect(frame.length).toBeLessThanOrEqual(FRAME + HEADER);
			expect([view.getUint32(0), view.getUint32(4), view.getUint32(8) % FRAME]).toEqual([1, 3, 0]);
			reconstructed.set(frame.subarray(HEADER), view.getUint32(8) - off);
		}
		expect(reconstructed).toEqual(bytes);
		expect(link.bytesOut).toBe(bytes.length + HEADER * Math.ceil(bytes.length / FRAME));
		link.close();
	});
	it('sends a second copy of a block last frame first', async () => {
		const { link, dc } = peers(), bytes = new Uint8Array(3 * FRAME + 5);
		await link.sendBlock(1, 3, 0, bytes, () => false, true);
		expect(dc.send.mock.calls.map(([data]) => new DataView((data as Uint8Array<ArrayBuffer>).buffer).getUint32(8))).toEqual([3, 2, 1, 0].map((k) => k * FRAME));
		link.close();
	});
	it('keeps only 64 KiB queued on a channel not yet measured: a block asked next isn’t stuck behind a quarter MiB', async () => {
		const { link, dc } = peers();
		dc.bufferedAmount = (64 << 10) + 1;
		let done = false;
		const sending = link.sendBlock(1, 0, 0, new Uint8Array(FRAME)).then(() => { done = true; });
		await Promise.resolve();
		expect([done, dc.send.mock.calls.length, dc.bufferedAmountLowThreshold]).toEqual([false, 0, 32 << 10]);
		dc.bufferedAmount = 0;
		dc.dispatchEvent(new Event('bufferedamountlow'));
		await sending;
		expect(dc.send).toHaveBeenCalledTimes(1);
		link.close();
	});
	it('measures the rate it sends at, the last 250 ms weighing half, and afresh after a pause rather than through it', async () => {
		let t = 1000;
		const clock = vi.spyOn(performance, 'now').mockImplementation(() => t);
		try {
			const { link } = peers(), frame = new Uint8Array(FRAME), rate = (FRAME + HEADER) / 0.01; // a frame every 10 ms
			const send = async (ms: number) => { for (const end = t + ms; t < end;) { t += 10; await link.sendBlock(1, 0, 0, frame); } };
			await send(2000);
			expect(link.rate / rate).toBeCloseTo(1, 2);
			await send(0);
			t += 3000; // nothing to send for 3 s
			await send(250);
			expect(link.rate / rate).toBeCloseTo(1, 2);
			const twice = async (ms: number) => { for (const end = t + ms; t < end;) { t += 5; await link.sendBlock(1, 0, 0, frame); } };
			await twice(250); // twice as fast for 250 ms: about half way there (a sample is a frame behind)
			expect(link.rate / rate).toBeGreaterThan(1.4);
			expect(link.rate / rate).toBeLessThan(1.55);
			link.close();
		} finally { clock.mockRestore(); }
	});
	it('takes its first sample of the send rate whole, and follows a slower send', async () => {
		let t = 1000;
		const clock = vi.spyOn(performance, 'now').mockImplementation(() => t);
		try {
			const { link, dc } = peers(), frame = new Uint8Array(FRAME), rate = (FRAME + HEADER) / 0.01;
			const send = async (ms: number, every = 10) => { for (const end = t + ms; t < end;) { t += every; await link.sendBlock(1, 0, 0, frame); } };
			dc.bufferedAmount = 1000; // its queue holds data while it sends: it sends what it can
			await send(60);
			expect(link.rate / rate).toBeCloseTo(1, 1); // at once, not from 0
			await send(1000);
			await send(500, 20); // half as fast, the queue holding data
			expect(link.rate / rate).toBeLessThan(0.65);
			link.close();
		} finally { clock.mockRestore(); }
	});
	it('sends a packed pex as it is, and hands one that comes to onjson, a frame to onbinary', () => {
		const { link, dc } = peers(), json = vi.fn(), binary = vi.fn();
		const bytes = pack({ peers: [], failed: [['a', 'b', 1000]] });
		link.sendPacked(bytes);
		expect(dc.send).toHaveBeenCalledWith(bytes);
		link.onjson = json;
		link.onbinary = binary;
		const onmessage = (dc as unknown as RTCDataChannel).onmessage!.bind(dc as unknown as RTCDataChannel);
		onmessage(new MessageEvent('message', { data: bytes.buffer }));
		const frame = new ArrayBuffer(HEADER + 4);
		onmessage(new MessageEvent('message', { data: frame }));
		expect(json.mock.calls).toEqual([[{ t: 'pex', peers: [], failed: [['a', 'b', 1000]] }]]);
		expect(binary.mock.calls).toEqual([[frame]]);
		expect(link.bytesIn).toBe(frame.byteLength);
		link.close();
	});
	it('propagates failed sends without exposing browser exception messages', async () => {
		const { link, dc } = peers();
		dc.send.mockImplementation(() => { throw new TypeError('private SDP and credential'); });
		await expect(link.sendBlock(1, 0, 0, new Uint8Array(1))).rejects.toMatchObject({ failure: { stage: 'transfer', code: 'sendFrameFail', error: 'TypeError' } });
		expect(JSON.stringify(failure('ice', 'iceNoPath', new Error('private SDP')))).not.toContain('private SDP');
		link.close();
	});
	it('unblocks backpressure immediately on close and removes the timeout', async () => {
		vi.useFakeTimers();
		const { link, dc } = peers(); dc.bufferedAmount = 3 << 20;
		const sending = expect(link.sendBlock(1, 0, 0, new Uint8Array(10))).rejects.toBeInstanceOf(ConnectionError);
		link.close(); await sending;
		expect(vi.getTimerCount()).toBe(0);
		expect(dc.send).not.toHaveBeenCalled();
	});
	it('reports missing answers separately from ICE timeout after an answer', async () => {
		vi.useFakeTimers();
		const { link, dc, pc } = peers(); dc.readyState = 'connecting';
		const noAnswer = expect(link.ready(100)).rejects.toMatchObject({ failure: { stage: 'answer', code: 'noAnswer' } });
		await vi.advanceTimersByTimeAsync(100); await noAnswer;
		pc.remoteDescription = {} as never;
		const noPath = expect(link.ready(100)).rejects.toMatchObject({ failure: { stage: 'ice', code: 'channelNotOpened' } });
		await vi.advanceTimersByTimeAsync(100); await noPath;
		expect(vi.getTimerCount()).toBe(0); link.close();
	});
	it('trickles candidates discovered after three seconds and queues early remote candidates', async () => {
		vi.useFakeTimers();
		const { link, pc, sent } = peers();
		const candidate = { candidate: 'candidate:1 1 udp 1 192.0.2.1 1234 typ srflx', sdpMid: '0', sdpMLineIndex: 0 };
		await link.candidate(candidate);
		expect(pc.addIceCandidate).not.toHaveBeenCalled();
		await link.description('answer', 'fixture SDP');
		expect(pc.addIceCandidate).toHaveBeenCalledWith(candidate);
		await link.describe('offer');
		await vi.advanceTimersByTimeAsync(3500);
		pc.onicecandidate?.({ candidate: { type: 'srflx', toJSON: () => candidate } });
		await vi.advanceTimersByTimeAsync(200);
		pc.onicecandidate?.({ candidate: { type: 'srflx', toJSON: () => candidate } });
		pc.onicecandidate?.({ candidate: null });
		await vi.waitFor(() => expect(sent.map((s) => s.k)).toEqual(['offer', 'ice', 'ice']));
		// The first went alone after a moment; the second and the end of them, gathered together, went together.
		expect(sent.slice(1)).toEqual([{ k: 'ice', candidates: [candidate] }, { k: 'ice', candidates: [candidate, null] }]);
		link.close();
	});
	describe('a whole description, for a link signalled through Convex', () => {
		const line = (type: string, v6: boolean) => ({ candidate: `candidate:1 1 udp 1 ${v6 ? '2001:db8::1' : '192.0.2.1'} 1234 typ ${type}`, sdpMid: '0', sdpMLineIndex: 0 });
		const gather = (pc: ReturnType<typeof peers>['pc'], type: 'host' | 'srflx' | 'relay', v6 = false) => pc.onicecandidate?.({ candidate: { type, toJSON: () => line(type, v6) } });
		const whole = (iceServers?: RTCIceServer[]) => {
			const p = peers(65536, true, iceServers);
			p.link.whole = () => true;
			const described = p.link.describe('offer');
			return { ...p, described };
		};
		it('goes once it has a public IPv4 address and candidates have stopped coming, before gathering ends; none go after', async () => {
			vi.useFakeTimers();
			const { pc, link, sent, described } = whole();
			gather(pc, 'host');
			await vi.advanceTimersByTimeAsync(500);
			expect(sent).toEqual([]); // a host's address crosses no NAT
			gather(pc, 'srflx');
			await vi.advanceTimersByTimeAsync(5);
			gather(pc, 'srflx', true); // IPv6's
			await vi.advanceTimersByTimeAsync(5);
			expect(sent).toEqual([]);
			await vi.advanceTimersByTimeAsync(5);
			await described;
			expect(sent).toEqual([{ k: 'offer', sdp: 'fixture SDP', whole: true }]);
			gather(pc, 'srflx');
			pc.onicecandidate?.({ candidate: null });
			await vi.advanceTimersByTimeAsync(500);
			expect(sent).toHaveLength(1);
			link.close();
		});
		// An IPv4-only peer behind a NAT that filters by address needs the IPv4 one.
		it('an IPv6 address first doesn\'t send it: it waits for the IPv4 one', async () => {
			vi.useFakeTimers();
			const { pc, link, sent, described } = whole();
			gather(pc, 'srflx', true);
			await vi.advanceTimersByTimeAsync(50);
			expect(sent).toEqual([]);
			gather(pc, 'srflx');
			await vi.advanceTimersByTimeAsync(5);
			expect(sent).toEqual([]);
			await vi.advanceTimersByTimeAsync(5);
			await described;
			expect(sent.map((s) => s.k)).toEqual(['offer']);
			link.close();
		});
		it('with relays, waits for a relay\'s address, 5 s at most', async () => {
			vi.useFakeTimers();
			const { pc, link, sent, described } = whole([{ urls: 'stun:stun.example:3478' }, { urls: 'turn:relay.example:3478', username: 'u', credential: 'p' }]);
			gather(pc, 'srflx');
			await vi.advanceTimersByTimeAsync(1000);
			expect(sent).toEqual([]);
			gather(pc, 'relay');
			await vi.advanceTimersByTimeAsync(30);
			await described;
			expect(sent.map((s) => s.k)).toEqual(['offer']);
			link.close();
			const slow = whole([{ urls: 'turn:relay.example:443?transport=tcp', username: 'u', credential: 'p' }]);
			gather(slow.pc, 'srflx');
			await vi.advanceTimersByTimeAsync(4990);
			expect(slow.sent).toEqual([]);
			await vi.advanceTimersByTimeAsync(10);
			await slow.described;
			expect(slow.sent.map((s) => s.k)).toEqual(['offer']);
			slow.link.close();
		});
		it('goes as gathering ends, or after 2 s with what it has', async () => {
			vi.useFakeTimers();
			const ended = whole();
			ended.pc.iceGatheringState = 'complete';
			ended.pc.onicegatheringstatechange?.();
			await ended.described;
			expect(ended.sent.map((s) => s.k)).toEqual(['offer']);
			const slow = whole();
			gather(slow.pc, 'srflx', true); // IPv6 alone: it may yet have an IPv4 one
			await vi.advanceTimersByTimeAsync(1990);
			expect(slow.sent).toEqual([]);
			await vi.advanceTimersByTimeAsync(10);
			await slow.described;
			expect(slow.sent.map((s) => s.k)).toEqual(['offer']);
			ended.link.close(); slow.link.close();
		});
		it('taken whole, it ends the remote\'s candidates', async () => {
			const { pc, link } = peers();
			await link.description('answer', 'fixture SDP', true);
			expect(pc.addIceCandidate.mock.calls).toEqual([[undefined]]);
			link.close();
		});
	});
	it('reports candidates by family, the mappings, each STUN server’s answer and the pair’s family, with no address', async () => {
		const { link, pc, reports } = peers();
		const rtc = pc as unknown as RTCPeerConnection & { iceGatheringState: string; connectionState: string; getStats: () => Promise<Map<string, unknown>> };
		const gathered = (line: string, type: string, url?: string) => rtc.onicecandidate?.({ candidate: { type, url, toJSON: () => ({ candidate: line, sdpMid: '0', sdpMLineIndex: 0 }) } } as never);
		gathered('candidate:1 1 udp 2122260223 4b1f.local 54321 typ host generation 0', 'host');
		gathered('candidate:2 1 udp 1686052607 203.0.113.7 40001 typ srflx raddr 0.0.0.0 rport 0', 'srflx', 'stun:stun.cloudflare.com:3478');
		rtc.onicecandidateerror?.({ errorCode: 701, url: 'stun:stun.l.google.com:19302', address: '2001:db8::5' } as never);
		await link.description('answer', 'v=0\r\na=candidate:3 1 udp 1686052607 198.51.100.20 50001 typ srflx raddr 0.0.0.0 rport 0\r\n');
		await link.candidate({ candidate: 'candidate:4 1 udp 1686052607 198.51.100.20 50002 typ srflx raddr 0.0.0.0 rport 0', sdpMid: '0', sdpMLineIndex: 0 });
		expect(reports.at(-1)).toMatchObject({ mapping: 'unknown', remoteMapping: 'varies' });
		rtc.iceGatheringState = 'complete';
		rtc.getStats = async () => new Map<string, unknown>([['t', { type: 'transport', selectedCandidatePairId: 'p' }],
			['p', { localCandidateId: 'l', remoteCandidateId: 'r', currentRoundTripTime: 0.2 }],
			['l', { candidateType: 'srflx', protocol: 'udp', address: '203.0.113.7' }], ['r', { candidateType: 'srflx', address: '198.51.100.20' }]]);
		rtc.connectionState = 'connected';
		rtc.onconnectionstatechange?.(new Event('connectionstatechange'));
		await vi.waitFor(() => expect(reports.at(-1)?.pair).toEqual({ local: 'srflx', remote: 'srflx', protocol: 'udp', family: 'v4', rttMs: 200 }));
		const r = reports.at(-1)!;
		expect(r).toMatchObject({ local: { host: 1, srflx: 1 }, remote: { srflx: 2 }, stunErrors: [701], mapping: 'stable', remoteMapping: 'varies',
			localFamilies: { host: { v4: 0, v6: 0, mdns: 1 }, srflx: { v4: 1, v6: 0 } }, remoteFamilies: { srflx: { v4: 2, v6: 0 } },
			stun: { 'stun.cloudflare.com': { v4: 'answered', v6: 'none' }, 'stun.l.google.com': { v4: 'same', v6: 'error' } } });
		for (const secret of ['203.0', '198.51', '2001:db8', '4b1f', '4000', '5000', 'stun:']) expect(JSON.stringify(r)).not.toContain(secret);
		link.close();
	});
	it('reports each relay it was given by position, and no relay field without them', () => {
		const relayed = peers(65536, true, [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'turn:relay.example:3478', username: 'u', credential: 'p' },
			{ urls: 'turns:other.example:443', username: 'u', credential: 'p' }]);
		const rtc = relayed.pc as unknown as RTCPeerConnection;
		rtc.onicecandidateerror?.({ errorCode: 401, url: 'turns:other.example:443?transport=tcp', address: '192.0.2.5' } as never);
		rtc.onicecandidate?.({ candidate: { type: 'relay', url: 'turn:relay.example:3478?transport=udp',
			toJSON: () => ({ candidate: 'candidate:7 1 udp 41885439 198.51.100.9 3478 typ relay raddr 203.0.113.7 rport 40001', sdpMid: '0', sdpMLineIndex: 0 }) } } as never);
		const r = relayed.reports.at(-1)!;
		expect(r.relay).toEqual(['answered', 'auth']);
		expect(Object.keys(r.stun)).toEqual(['stun.cloudflare.com']);
		for (const secret of ['example', 'turn', '3478', '"u"', '"p"']) expect(JSON.stringify(r)).not.toContain(secret);
		expect('relay' in peers().reports.at(-1)!).toBe(false);
		relayed.link.close();
	});
	it('rejects malformed signals and strips unrecognized fields from valid ones', () => {
		expect(() => parseSignal('{')).toThrow();
		expect(() => parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'ice', candidate: {} }))).toThrow();
		expect(() => parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'ice', candidates: [null, {}] }))).toThrow();
		expect(() => parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'ice', candidates: [] }))).toThrow();
		const c = { candidate: 'candidate:1 1 udp 1 192.0.2.1 1234 typ host', sdpMid: '0', sdpMLineIndex: 0 };
		expect(parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'ice', candidates: [c, null] }))).toEqual({ film: 'f', link: 'l', k: 'ice', candidates: [c, null] });
		expect(parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'ice', candidate: c }))).toEqual({ film: 'f', link: 'l', k: 'ice', candidates: [c] });
		expect(parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'error', stage: 'ice', credential: 'do not retain' }))).toEqual({ film: 'f', link: 'l', k: 'error', stage: 'ice' });
		for (const k of ['reverse', 'cancel']) expect(parseSignal(JSON.stringify({ film: 'f', link: 'l', k, extra: 'ignored' }))).toEqual({ film: 'f', link: 'l', k });
		expect(parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'offer', sdp: 'v=0', whole: true }))).toEqual({ film: 'f', link: 'l', k: 'offer', sdp: 'v=0', whole: true });
		expect(parseSignal(JSON.stringify({ film: 'f', link: 'l', k: 'answer', sdp: 'v=0', whole: 'yes' }))).toEqual({ film: 'f', link: 'l', k: 'answer', sdp: 'v=0' });
	});
	it('waits for a remotely created channel and cleans up if closed before it arrives', async () => {
		vi.useFakeTimers();
		const { link, dc } = peers(65536, false);
		const ready = link.ready(1000);
		link.channel(dc as unknown as RTCDataChannel);
		await ready;
		expect(vi.getTimerCount()).toBe(0);
		link.close();
		const pending = peers(65536, false).link;
		const stopped = expect(pending.ready(1000)).rejects.toBeInstanceOf(ConnectionError);
		pending.close();
		await stopped;
		expect(vi.getTimerCount()).toBe(0);
	});
});
