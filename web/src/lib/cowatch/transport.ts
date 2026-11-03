import { t } from '../i18n/index.svelte';
import { PACKED, unpack } from './protocol';
import { sample, type Rate } from './rates';
import { Candidates, ConnectionError, failure, FRAME, HEADER, ICE_BATCH, ICE_BATCH_MS, pairFamily, STAGES, within, type Diagnostic, type Failure, type Reach, type SignalBody, type Stage } from './webrtc';
import { STUN_SERVERS } from '../../../convex/cowatchIce';

// The mesh's peer connections and their data channels; webrtc.ts has their signalling and diagnostics.

/** The data channel's label: peers running another version of the protocol don't get as far as a welcome. */
export const CHANNEL = 'film/8';
/** How long a peer connection may take to open its channel once dialled: signalled through the mesh (a further lane
 * over its neighbour's first, or relayed hop by hop), or as a bootstrap is: over room links or Convex, or `sure`, through Convex. */
export const DIAL_MS = { mesh: 10_000, convex: 15_000, sure: 15_000 } as const;
const BUFFERED_S = 0.25; // how much a channel keeps queued, in seconds at the rate it has been sending
// At least two frames: the floor applies to any channel sending under 256 KiB/s. One of 256 KiB, on a source sharing its
// uplink over 16 lanes (1.25 Mbit/s each), held 1.6 s of sends ahead of whatever was asked next on every lane, the meta
// and the start's last blocks among them.
const MIN_BUFFERED = 64 << 10, MAX_BUFFERED = 8 << 20;
const IDLE_MS = 2000; // a channel that has sent nothing for this long measures its rate afresh when it sends again
// A whole description goes once it has a public IPv4 address (a srflx: the family nearly every peer can reach the other
// in), or a relay's when it has relays, and no candidate has come for SETTLE_MS; or when gathering ends; GATHER_MS at
// most, RELAY_GATHER_MS with relays (a relay over TCP can take over 2 s). Gathering ends only once every server has
// answered: on the dev Mac, against STUN_SERVERS, the srflx came 2-8 ms after the offer, the end 120-200 ms, with nothing
// more.
const GATHER_MS = 2000, RELAY_GATHER_MS = 5000, SETTLE_MS = 10;

type Bytes = Uint8Array<ArrayBuffer>;
/** A block a link sends, frame by frame: its bytes (filling as they come, on a peer still fetching it), whether frame
 * `f` of it is there, and a wait for the next of its frames to come (rejected if it can't). */
export type FrameView = { bytes: Uint8Array; has(f: number): boolean; next(): Promise<void> };
export class Link {
	dc: RTCDataChannel | null = null;
	closed = false;
	onjson: (value: unknown) => void = () => {};
	onbinary: (value: ArrayBuffer) => void = () => {};
	/** The channel's queue fell under its low threshold: a network event, on time in a hidden tab, as timers aren't. */
	onlow: () => void = () => {};
	onclose: () => void = () => {};
	/** Blocks the other end asked for on this link and not yet sent whole. `p`: 3 its video waits for it, 2 soon will,
	 * 1 in a minute, 0 later; `s`: asked while it buffers to start; `e`: a second copy, sent from its end. `sent`: frames
	 * of it sent; `view`: its bytes, once looked up (loading meanwhile); `gone`: it can't come here. */
	asks: { r: number; i: number; b: number; p: number; s?: boolean; e?: boolean; sent?: number; began?: number; view?: FrameView; loading?: boolean; gone?: boolean }[] = [];
	/** The block of the frame last sent; 'waiting' while no ask has a frame it may send. */
	sending: string | null = null;
	/** Its asks are being served. */
	serving = false;
	/** The block being sent, when the child said it has it from elsewhere. */
	dropped: string | null = null;
	/** Waiting for the channel's queue to drain: its association sends as fast as it can; since when. */
	blocked = false;
	blockedSince = 0;
	/** ... the queue as last sampled while it waits, and when it was last seen to fall (fallen). */
	queued = 0;
	fell = 0;
	/** When the channel last took a frame: a link stuck longer than that is waiting on a stalled association. */
	lastSent = 0;
	/** Its writes are paced (pace.ts): it keeps only MIN_BUFFERED queued, so its association sends what the pacer lets
	 * through as it comes, not a backlog in a burst as its window opens. */
	lean = false;
	/** Film and meta bytes received and sent on this link. */
	bytesIn = 0;
	bytesOut = 0;
	stage: Stage = 'setup';
	problem: Failure | undefined;
	/** Asked as it describes: its description goes whole, its candidates in it (gathered for GATHER_MS at most), and none
	 * trickle after. For a link signalled through Convex, where each signal is a call. */
	whole: () => boolean = () => false;
	private started = performance.now();
	private candidates: Candidates;
	private pair: Diagnostic['pair'];
	private iceSeen: RTCIceConnectionState[] = [];
	private dtlsAtFailure: Diagnostic['dtlsAtFailure'];
	private localSent = false;
	private sealed = false; // its description went whole: no candidates go after it
	private gathered = new Set<() => void>(); // told of each candidate, and of the end of them
	private localCandidates: (RTCIceCandidateInit | null)[] = [];
	private remoteCandidates: (RTCIceCandidateInit | null)[] = [];
	private batch: (RTCIceCandidateInit | null)[] = [];
	private batching: ReturnType<typeof setTimeout> | undefined;
	private outgoing = Promise.resolve();
	private incoming = Promise.resolve();
	private lost: ReturnType<typeof setTimeout> | undefined;
	private abort = new AbortController();
	private opened = new Set<() => void>();
	private drained: Rate = { rate: 0, at: 0, mark: 0 };
	/** Bytes per second the channel has been sending at, while it had something to send. */
	get rate(): number { return this.drained.rate; }
	/** The connection's round trip, ms, once measured; `refreshRtt` measures it again. */
	get rtt(): number | undefined { return this.pair?.rttMs; }
	refreshRtt(): Promise<void> { return this.stats(true); }

	constructor(readonly remote: string, readonly id: string, readonly pc: RTCPeerConnection,
		readonly role: Diagnostic['role'], private publish: (s: SignalBody) => Promise<unknown>,
		private changed: (d: Diagnostic) => void,
		/** It asked for the session's relays. */
		readonly relay = false,
		/** Its channel's label: a film link's, or a room link's (room/links.ts), which carries binary records and nothing else. */
		readonly label = CHANNEL) {
		this.candidates = new Candidates(pc.getConfiguration().iceServers ?? STUN_SERVERS);
		pc.onicecandidate = (e) => {
			const c = e.candidate;
			const candidate = c ? c.toJSON() : null;
			// The server a srflx came from: the candidate's url (Chrome), or the event's (older browsers).
			if (c) this.candidates.gathered(c.type, candidate?.candidate, (c as { url?: string | null }).url || (e as { url?: string | null }).url);
			if (this.sealed) { /* in the description, or too late for it */ }
			else if (!this.localSent) this.localCandidates.push(candidate);
			else this.sendCandidate(candidate);
			for (const heard of [...this.gathered]) heard();
			this.update();
		};
		pc.onicecandidateerror = (e) => { this.candidates.error(e.errorCode, e.url, e.address); this.update(); };
		pc.onicegatheringstatechange = () => {
			for (const heard of [...this.gathered]) heard();
			this.update();
		};
		pc.onsignalingstatechange = () => this.update();
		pc.oniceconnectionstatechange = () => {
			if (this.iceSeen.at(-1) !== pc.iceConnectionState && this.iceSeen.length < 12) this.iceSeen.push(pc.iceConnectionState);
			if (pc.iceConnectionState === 'failed') this.fail(failure('ice', t('cowatch.failure.iceNoPath')));
			else this.update();
		};
		pc.onconnectionstatechange = () => {
			clearTimeout(this.lost);
			if (pc.connectionState === 'failed') return this.fail(failure(pc.iceConnectionState === 'failed' ? 'ice' : 'channel', t('cowatch.failure.transportFailed')));
			if (pc.connectionState === 'closed') return this.close();
			if (pc.connectionState === 'disconnected') this.lost = setTimeout(() => this.fail(failure('ice', t('cowatch.failure.networkLost'))), 6000);
			if (pc.connectionState === 'connected') void this.stats();
			this.update();
		};
		this.update();
	}
	update(): void {
		this.changed({ link: this.id, role: this.role, stage: this.stage, elapsedMs: Math.round(performance.now() - this.started),
			connection: this.pc.connectionState, ice: this.pc.iceConnectionState, gathering: this.pc.iceGatheringState,
			signalling: this.pc.signalingState, channel: this.dc?.readyState ?? 'none',
			...this.candidates.report(this.pc.iceGatheringState), ...(this.problem && { failure: this.problem }),
			...(this.pc.sctp && { maxMessageSize: this.pc.sctp.maxMessageSize }), ...(this.pair && { pair: this.pair }),
			iceSeen: [...this.iceSeen], ...(this.dtlsAtFailure && { dtlsAtFailure: this.dtlsAtFailure }) });
	}
	setStage(stage: Stage): void { this.stage = stage; this.update(); }
	/** Its selected pair goes through a relay, at either end. */
	relayed(): boolean { return this.pair?.local === 'relay' || this.pair?.remote === 'relay'; }
	/** The selected pair and its round trip, as last measured. */
	get path(): Diagnostic['pair'] { return this.pair; }
	/** The families the other end reaches the internet in, as the candidates it sent show. */
	get ip(): Reach | undefined { return this.candidates.reach('remote'); }
	/** Measure the selected pair again, without a diagnostics update (telemetry, while it is shown). */
	measure(): Promise<void> { return this.stats(true); }
	/** The selected candidate pair and its round trip; `quiet`: without a diagnostics update. */
	private async stats(quiet = false): Promise<void> {
		try {
			const stats = await this.pc.getStats();
			stats.forEach((s) => {
				if (s.type !== 'transport' || !s.selectedCandidatePairId) return;
				const pair = stats.get(s.selectedCandidatePairId), local = pair && stats.get(pair.localCandidateId), remote = pair && stats.get(pair.remoteCandidateId);
				if (pair && local && remote) {
					const family = pairFamily(local.address ?? local.ip, remote.address ?? remote.ip);
					this.pair = { local: local.candidateType, remote: remote.candidateType, protocol: local.protocol, ...(family && { family }),
						...(typeof pair.currentRoundTripTime === 'number' && { rttMs: Math.round(pair.currentRoundTripTime * 1000) }) };
				}
			});
			if (!quiet) this.update();
		} catch { /* Stats are optional; a closed peer may no longer supply them. */ }
	}
	/** Candidates gathered within ICE_BATCH_MS of each other share a signal; the end of them goes at once. */
	private sendCandidate(candidate: RTCIceCandidateInit | null): void {
		this.batch.push(candidate);
		if (candidate === null || this.batch.length >= ICE_BATCH) this.flushCandidates();
		else this.batching ??= setTimeout(() => this.flushCandidates(), ICE_BATCH_MS);
	}
	private flushCandidates(): void {
		clearTimeout(this.batching);
		this.batching = undefined;
		const candidates = this.batch.splice(0);
		if (!candidates.length) return;
		this.outgoing = this.outgoing.then(async () => { if (!this.closed) await this.publish({ k: 'ice', candidates }); })
			.catch((e: unknown) => this.fail(failure('signalling', t('cowatch.failure.candidateDeliver'), e)));
	}
	async describe(type: 'offer' | 'answer'): Promise<void> {
		this.setStage(type === 'offer' ? 'setup' : 'answer');
		try {
			await this.pc.setLocalDescription(type === 'offer' ? await this.pc.createOffer() : await this.pc.createAnswer());
		} catch (e) { throw failure(this.stage, t('cowatch.failure.createDescription', { type }), e); }
		this.setStage('signalling');
		const whole = this.whole();
		if (whole) await this.gathering();
		if (this.closed) throw failure('signalling', t('cowatch.failure.closedBeforeSend'));
		try { await within(this.publish({ k: type, sdp: this.pc.localDescription!.sdp, ...(whole && { whole: true as const }) }), 10_000, () => failure('signalling', t('cowatch.failure.deliverTimeout', { type }))); }
		catch (e) { throw failure('signalling', t('cowatch.failure.deliverFail', { type }), e); }
		this.localSent = true;
		if (whole) {
			this.sealed = true;
			this.localCandidates = [];
		} else {
			for (const c of this.localCandidates.splice(0)) this.sendCandidate(c);
			this.flushCandidates();
		}
		this.setStage(type === 'offer' ? 'answer' : 'ice');
	}
	/** Until it has the candidates that matter (GATHER_MS), or it closes. */
	private gathering(): Promise<void> {
		if (this.pc.iceGatheringState === 'complete' || this.closed) return Promise.resolve();
		const relays = (this.pc.getConfiguration().iceServers ?? []).some((s) => [s.urls].flat().some((u) => /^turns?:/i.test(u)));
		const ms = relays ? RELAY_GATHER_MS : GATHER_MS;
		return new Promise((resolve) => {
			let quiet: ReturnType<typeof setTimeout> | undefined;
			const done = () => {
				clearTimeout(timer); clearTimeout(quiet);
				this.gathered.delete(heard); this.abort.signal.removeEventListener('abort', done);
				resolve();
			};
			const heard = () => {
				if (this.pc.iceGatheringState === 'complete') return done();
				if (!(relays ? this.candidates.local.relay : this.candidates.has('srflx', 'v4'))) return;
				clearTimeout(quiet);
				quiet = setTimeout(done, SETTLE_MS);
			};
			const timer = setTimeout(done, ms);
			this.gathered.add(heard);
			this.abort.signal.addEventListener('abort', done, { once: true });
			heard();
		});
	}
	/** `whole`: its candidates are all in it, and none follow. */
	async description(type: 'offer' | 'answer', sdp: string, whole = false): Promise<void> {
		try { await this.pc.setRemoteDescription({ type, sdp }); }
		catch (e) { throw failure('answer', t('cowatch.failure.rejectedRemote', { type }), e); }
		// A trickling end's may hold those gathered before it went too.
		for (const line of sdp.split(/\r?\n/)) if (line.startsWith('a=candidate:')) this.candidates.received(line.slice(2));
		this.setStage('ice');
		for (const c of this.remoteCandidates.splice(0)) await this.candidate(c);
		if (whole) await this.candidate(null);
	}
	async candidate(candidate: RTCIceCandidateInit | null): Promise<void> {
		if (this.closed) return;
		if (!this.pc.remoteDescription) {
			if (this.remoteCandidates.length >= 128) throw failure('ice', t('cowatch.failure.tooManyCandidates'));
			this.remoteCandidates.push(candidate); return;
		}
		this.incoming = this.incoming.then(async () => {
			if (this.closed) return;
			try { await this.pc.addIceCandidate(candidate ?? undefined); }
			catch (e) { throw failure('ice', t('cowatch.failure.rejectedCandidate'), e); }
			if (candidate?.candidate) this.candidates.received(candidate.candidate);
			this.update();
		});
		await this.incoming;
	}
	channel(dc: RTCDataChannel): void {
		if (this.closed || this.dc) { dc.close(); return; }
		this.dc = dc;
		if (dc.label !== this.label) return this.fail(failure('welcome', t('cowatch.failure.invalidApp')));
		dc.binaryType = 'arraybuffer';
		dc.bufferedAmountLowThreshold = MIN_BUFFERED >> 1;
		dc.onopen = () => { this.setStage('welcome'); void this.stats(); for (const ready of [...this.opened]) ready(); };
		dc.onclose = () => this.close();
		dc.addEventListener('bufferedamountlow', () => this.onlow());
		// Open, and the other end let go before the welcome: the path worked, so it isn't a pair that can't connect.
		dc.onerror = () => this.fail(failure(this.stage === 'welcome' ? 'welcome' : 'channel', t('cowatch.failure.channelError')));
		dc.onmessage = (e) => {
			try {
				if (this.label !== CHANNEL) {
					if (typeof e.data !== 'string') this.onbinary(e.data);
					return;
				}
				if (typeof e.data !== 'string') {
					if (e.data.byteLength && new Uint8Array(e.data, 0, 1)[0] === PACKED) return this.onjson(unpack(e.data));
					this.bytesIn += e.data.byteLength;
					return this.onbinary(e.data);
				}
				const value: unknown = JSON.parse(e.data);
				if (value && typeof value === 'object' && 't' in value && value.t === 'error' && 'stage' in value &&
					typeof value.stage === 'string' && STAGES.includes(value.stage)) {
					this.fail(failure(value.stage as Stage, t('cowatch.failure.remoteFailed', { stage: value.stage })));
					return;
				}
				this.onjson(value);
			}
			catch (e) { this.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.invalidMessage'), e)); }
		};
		if (dc.readyState === 'open') dc.onopen(new Event('open'));
	}
	/** A wait always settles on close and removes its timer/listeners on every exit path. */
	async wait<T>(ms: number, stage: Stage, message: string, subscribe: (resolve: (value: T) => void) => () => void,
		timedOut = () => failure(stage, message)): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			let cleanup = () => {}, done = false;
			const finish = (f: () => void) => { if (done) return; done = true; clearTimeout(timer); cleanup(); this.abort.signal.removeEventListener('abort', closed); f(); };
			const closed = () => finish(() => reject(new ConnectionError(this.problem ?? { stage, message: t('cowatch.failure.peerClosed') })));
			const timer = setTimeout(() => finish(() => reject(timedOut())), ms);
			this.abort.signal.addEventListener('abort', closed, { once: true });
			try { cleanup = subscribe((value) => finish(() => resolve(value))); }
			catch (e) { finish(() => reject(e)); }
			if (done) cleanup();
			if (this.closed) closed();
		});
	}
	async ready(ms: number): Promise<void> {
		if (this.dc?.readyState === 'open') return;
		await this.wait<void>(ms, 'channel', t('cowatch.failure.channelNotOpened'), (resolve) => {
			const opened = () => resolve();
			this.opened.add(opened);
			return () => this.opened.delete(opened);
		}, () => !this.pc.remoteDescription ? failure('answer', t('cowatch.failure.noAnswer')) :
			failure(this.pc.iceConnectionState === 'connected' || this.pc.iceConnectionState === 'completed' ? 'channel' : 'ice', t('cowatch.failure.channelNotOpened')));
	}
	send(value: unknown): void {
		if (this.closed || this.dc?.readyState !== 'open') throw failure('transfer', t('cowatch.failure.channelNotOpen'));
		try { this.dc.send(JSON.stringify(value)); }
		catch (e) { throw failure(this.stage, t('cowatch.failure.sendMessageFail'), e); }
	}
	/** A message packed (protocol.ts `pack`). */
	sendPacked(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.closed || this.dc?.readyState !== 'open') throw failure('transfer', t('cowatch.failure.channelNotOpen'));
		try { this.dc.send(bytes); }
		catch (e) { throw failure(this.stage, t('cowatch.failure.sendMessageFail'), e); }
	}
	/** Send `data`, which starts `off` bytes into piece `i` of resource `r`, keeping no more queued than the channel
	 * sends in BUFFERED_S: enough that it never idles, little enough that something extra critical isn't stuck behind a
	 * lot. `dropped`: stop part way, because the other end no longer needs the rest. `back`: last frame first (a second
	 * copy of a block already arriving from its start: the two meet, and little comes twice). */
	async sendBlock(r: number, i: number, off: number, data: Bytes, dropped = () => false, back = false): Promise<void> {
		const frames = Math.ceil(data.length / FRAME);
		for (let k = 0; k < frames; k++) {
			const at = (back ? frames - 1 - k : k) * FRAME;
			await this.room();
			if (dropped()) return;
			this.sendFrame(r, i, off + at, data.subarray(at, at + FRAME));
		}
	}
	/** Until the channel keeps under BUFFERED_S of what it sends queued: a frame sent then isn't stuck behind much. */
	async room(): Promise<void> {
		const dc = this.dc;
		if (this.closed || !dc || dc.readyState !== 'open') throw failure('transfer', t('cowatch.failure.closedDuringPiece'));
		const high = this.buffered();
		if (dc.bufferedAmount <= high) return;
		dc.bufferedAmountLowThreshold = high >> 1;
		this.blocked = true;
		this.blockedSince = this.fell = performance.now();
		this.queued = dc.bufferedAmount;
		try {
			await this.wait<void>(30_000, 'transfer', t('cowatch.failure.stoppedAccepting'), (resolve) => {
				const low = () => resolve();
				dc.addEventListener('bufferedamountlow', low, { once: true });
				return () => dc.removeEventListener('bufferedamountlow', low);
			});
		} finally { this.blocked = false; }
	}
	/** While it waits for room: when its queue was last seen to fall, sampled now (else when it began to wait). One
	 * that drains, however slowly, isn't stalled: frames leave it only every frame's time at its rate. */
	fallen(now = performance.now()): number {
		const q = this.dc?.bufferedAmount ?? 0;
		if (q < this.queued) this.fell = now;
		this.queued = q;
		return Math.max(this.blockedSince, this.fell);
	}
	/** One frame: `part`, which starts `off` bytes into piece `i` of resource `r`. */
	sendFrame(r: number, i: number, off: number, part: Uint8Array): void {
		if (this.stage !== 'transfer') this.setStage('transfer');
		const limit = this.pc.sctp?.maxMessageSize, dc = this.dc;
		if (limit && limit < FRAME + HEADER) throw failure('transfer', t('cowatch.failure.limitTooSmall'));
		if (this.closed || !dc || dc.readyState !== 'open') throw failure('transfer', t('cowatch.failure.closedDuringPiece'));
		const frame = new Uint8Array(HEADER + part.length), dv = new DataView(frame.buffer);
		dv.setUint32(0, r); dv.setUint32(4, i); dv.setUint32(8, off); frame.set(part, HEADER);
		try { dc.send(frame); } catch (e) { throw failure('transfer', t('cowatch.failure.sendFrameFail'), e); }
		this.bytesOut += frame.length;
		this.lastSent = performance.now();
	}
	/** How much to keep queued: BUFFERED_S of what the channel has been sending. */
	private buffered(): number {
		const now = performance.now(), sent = this.bytesOut - (this.dc?.bufferedAmount ?? 0), d = this.drained;
		// What it sends while it has nothing to send isn't what it could: after a pause, measured from the next send on.
		// (Not also kept up over shorter gaps, the queue run dry: a rate that never falls kept queues long enough to
		// slow starts by 0.7-1 s on the bench, n1 and n2.)
		if (!d.at || now - d.at > IDLE_MS) { d.at = now; d.mark = sent; }
		else sample(d, sent, now);
		return this.lean ? MIN_BUFFERED : Math.min(MAX_BUFFERED, Math.max(MIN_BUFFERED, d.rate * BUFFERED_S));
	}
	fail(error: ConnectionError): void {
		if (this.closed) return;
		this.problem = error.failure;
		this.dtlsAtFailure = this.pc.sctp?.transport.state ?? 'none';
		this.stage = error.failure.stage;
		if (this.dc?.readyState === 'open' && this.stage === 'transfer') {
			try { this.send({ t: 'error', stage: this.stage }); } catch { /* Preserve the original failure; signalling also carries its stage. */ }
		}
		this.close();
	}
	close(): void {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.lost);
		clearTimeout(this.batching);
		this.abort.abort();
		this.localCandidates = []; this.remoteCandidates = []; this.batch = [];
		this.dc?.close(); this.pc.close();
		this.update();
		this.onclose();
	}
}
