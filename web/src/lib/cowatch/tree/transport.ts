import { t } from '../../i18n/index.svelte';
import { Candidates, ConnectionError, failure, FRAME, HEADER, ICE_BATCH, ICE_BATCH_MS, pairFamily, STAGES, within, type Diagnostic, type Failure, type Reach, type SignalBody, type Stage } from '../webrtc';
import { STUN_SERVERS } from '../../../../convex/cowatchIce';

// The tree's peer connections and their data channels, as deployed before the mesh: tabs open across a deploy must
// still talk to it. ../webrtc.ts has what they share with the mesh's (../transport.ts).

/** The data channel's label: peers running another version of the protocol don't get as far as a welcome. */
export const CHANNEL = 'film/2';
const ROOM_CHECK_MS = 15_000; // a link waiting for room in its queue looks this often for whether the peer is still heard from
const BUFFERED_S = 0.25; // how much a channel keeps queued, in seconds at the rate it has been sending
const MIN_BUFFERED = 256 << 10, MAX_BUFFERED = 8 << 20;

type Bytes = Uint8Array<ArrayBuffer>;
export class Link {
	dc: RTCDataChannel | null = null;
	closed = false;
	onjson: (value: unknown) => void = () => {};
	onbinary: (value: ArrayBuffer) => void = () => {};
	onclose: () => void = () => {};
	/** Blocks a child asked for on this link and not yet sent. `p`: 2 its video waits for it, 1 it soon will, 0 later. */
	asks: { r: number; i: number; b: number; p: number }[] = [];
	sending: string | null = null;
	/** The block being sent, when the child said it has it from elsewhere. */
	dropped: string | null = null;
	/** When this link started sending an extra critical block, while it is. */
	extraCriticalSince = 0;
	/** When the channel last took a frame: a link stuck longer than that is waiting on a stalled association. */
	lastSent = 0;
	sent = new Set<string>();
	/** Film and meta bytes received and sent on this link. */
	bytesIn = 0;
	bytesOut = 0;
	stage: Stage = 'setup';
	problem: Failure | undefined;
	private started = performance.now();
	private candidates: Candidates;
	private pair: Diagnostic['pair'];
	private iceSeen: RTCIceConnectionState[] = [];
	private dtlsAtFailure: Diagnostic['dtlsAtFailure'];
	private localSent = false;
	private localCandidates: (RTCIceCandidateInit | null)[] = [];
	private remoteCandidates: (RTCIceCandidateInit | null)[] = [];
	private batch: (RTCIceCandidateInit | null)[] = [];
	private batching: ReturnType<typeof setTimeout> | undefined;
	private outgoing = Promise.resolve();
	private incoming = Promise.resolve();
	private lost: ReturnType<typeof setTimeout> | undefined;
	private abort = new AbortController();
	private opened = new Set<() => void>();
	private drained = { at: 0, bytes: 0 };
	/** Bytes per second the channel has been sending at, while it had something to send. */
	rate = 0;
	transfer: Diagnostic['transfer'];

	constructor(readonly remote: string, readonly id: string, readonly pc: RTCPeerConnection,
		readonly role: Diagnostic['role'], private publish: (s: SignalBody) => Promise<unknown>,
		private changed: (d: Diagnostic) => void,
		/** It asked for the session's relays. */
		readonly relay = false) {
		this.candidates = new Candidates(pc.getConfiguration().iceServers ?? STUN_SERVERS);
		pc.onicecandidate = (e) => {
			const c = e.candidate;
			const candidate = c ? c.toJSON() : null;
			// The server a srflx came from: the candidate's url (Chrome), or the event's (older browsers).
			if (c) this.candidates.gathered(c.type, candidate?.candidate, (c as { url?: string | null }).url || (e as { url?: string | null }).url);
			if (!this.localSent) this.localCandidates.push(candidate);
			else this.sendCandidate(candidate);
			this.update();
		};
		pc.onicecandidateerror = (e) => { this.candidates.error(e.errorCode, e.url, e.address); this.update(); };
		pc.onicegatheringstatechange = () => this.update();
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
			...(this.transfer && { transfer: this.transfer }),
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
		if (this.closed) throw failure('signalling', t('cowatch.failure.closedBeforeSend'));
		try { await within(this.publish({ k: type, sdp: this.pc.localDescription!.sdp }), 10_000, () => failure('signalling', t('cowatch.failure.deliverTimeout', { type }))); }
		catch (e) { throw failure('signalling', t('cowatch.failure.deliverFail', { type }), e); }
		this.localSent = true;
		for (const c of this.localCandidates.splice(0)) this.sendCandidate(c);
		this.flushCandidates();
		this.setStage(type === 'offer' ? 'answer' : 'ice');
	}
	async description(type: 'offer' | 'answer', sdp: string): Promise<void> {
		try { await this.pc.setRemoteDescription({ type, sdp }); }
		catch (e) { throw failure('answer', t('cowatch.failure.rejectedRemote', { type }), e); }
		// Non-trickling peers may still include candidates in SDP.
		for (const line of sdp.split(/\r?\n/)) if (line.startsWith('a=candidate:')) this.candidates.received(line.slice(2));
		this.setStage('ice');
		for (const c of this.remoteCandidates.splice(0)) await this.candidate(c);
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
		if (dc.label !== CHANNEL) return this.fail(failure('welcome', t('cowatch.failure.invalidApp')));
		dc.binaryType = 'arraybuffer';
		dc.bufferedAmountLowThreshold = MIN_BUFFERED >> 1;
		dc.onopen = () => { this.setStage('welcome'); void this.stats(); for (const ready of [...this.opened]) ready(); };
		dc.onclose = () => this.close();
		// Open, and the other end let go before the welcome: the path worked, so it isn't a pair that can't connect.
		dc.onerror = () => this.fail(failure(this.stage === 'welcome' ? 'welcome' : 'channel', t('cowatch.failure.channelError')));
		dc.onmessage = (e) => {
			try {
				if (typeof e.data !== 'string') { this.bytesIn += e.data.byteLength; return this.onbinary(e.data); }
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
	/** Send `data`, which starts `off` bytes into piece `i` of resource `r`, keeping no more queued than the channel
	 * sends in BUFFERED_S: enough that it never idles, little enough that something extra critical isn't stuck behind a
	 * lot. `dropped`: stop part way, because the other end no longer needs the rest. */
	async sendBlock(r: number, i: number, off: number, data: Bytes, dropped = () => false): Promise<void> {
		if (this.stage !== 'transfer') this.setStage('transfer');
		const limit = this.pc.sctp?.maxMessageSize;
		if (limit && limit < FRAME + HEADER) throw failure('transfer', t('cowatch.failure.limitTooSmall'));
		for (let at = 0; at < data.length; at += FRAME) {
			const dc = this.dc;
			if (this.closed || !dc || dc.readyState !== 'open') throw failure('transfer', t('cowatch.failure.closedDuringPiece'));
			const high = this.buffered();
			if (dc.bufferedAmount > high) {
				dc.bufferedAmountLowThreshold = high >> 1;
				await this.room(dc);
			}
			if (dropped()) return;
			const part = data.subarray(at, at + FRAME), frame = new Uint8Array(HEADER + part.length), dv = new DataView(frame.buffer);
			dv.setUint32(0, r); dv.setUint32(4, i); dv.setUint32(8, off + at); frame.set(part, HEADER);
			try { dc.send(frame); } catch (e) { throw failure('transfer', t('cowatch.failure.sendFrameFail'), e); }
			this.bytesOut += frame.length;
			this.lastSent = performance.now();
		}
	}
	/** Until the channel's queue falls. An association collapsed after a burst can take over 30 s to come back, sending a
	 * frame a second, its queue here not falling at all while SCTP works through what it holds: it isn't given up on while
	 * the peer is heard from. */
	private async room(dc: RTCDataChannel): Promise<void> {
		const silent = failure('transfer', t('cowatch.failure.stoppedAccepting'));
		let heard = -1;
		for (;;) {
			try {
				return await this.wait<void>(ROOM_CHECK_MS, 'transfer', silent.message, (resolve) => {
					const low = () => resolve();
					dc.addEventListener('bufferedamountlow', low, { once: true });
					return () => dc.removeEventListener('bufferedamountlow', low);
				}, () => silent);
			} catch (e) { if (e !== silent) throw e; }
			const now = await this.heard();
			if (now <= heard) throw silent;
			heard = now;
		}
	}
	/** Bytes this link's transport has received. */
	private async heard(): Promise<number> {
		let bytes = 0;
		try { (await this.pc.getStats()).forEach((s) => { if (s.type === 'transport') bytes += s.bytesReceived ?? 0; }); } catch { /* as if nothing came */ }
		return bytes;
	}
	/** How much to keep queued: BUFFERED_S of what the channel has been sending. */
	private buffered(): number {
		const now = performance.now(), sent = this.bytesOut - (this.dc?.bufferedAmount ?? 0), d = this.drained;
		if (!d.at || now - d.at > 2000) this.drained = { at: now, bytes: sent };
		else if (now - d.at >= 250) {
			const rate = (sent - d.bytes) / (now - d.at) * 1000;
			this.rate = this.rate ? 0.7 * this.rate + 0.3 * rate : rate;
			this.drained = { at: now, bytes: sent };
		}
		return Math.min(MAX_BUFFERED, Math.max(MIN_BUFFERED, this.rate * BUFFERED_S));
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
