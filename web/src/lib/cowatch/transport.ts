import { STUN_SERVERS } from '../../../convex/cowatchIce';
import { t } from '../i18n/index.svelte';

/** WebRTC signalling and bounded, shareable diagnostics. Never record SDP, addresses, URLs or credentials. */
export type Stage = 'setup' | 'signalling' | 'answer' | 'ice' | 'channel' | 'welcome' | 'transfer';
export type Failure = Readonly<{ stage: Stage; message: string; error?: string }>;
export type SignalBody =
	{ k: 'offer' | 'answer'; sdp: string } |
	{ k: 'ice'; candidates: (RTCIceCandidateInit | null)[] } |
	{ k: 'reverse' } | { k: 'cancel' } |
	{ k: 'error'; stage: Stage };
export type Signal = Readonly<{ film: string; link: string } & SignalBody>;
const STAGES: readonly string[] = ['setup', 'signalling', 'answer', 'ice', 'channel', 'welcome', 'transfer'];
const TYPES = ['host', 'srflx', 'prflx', 'relay'] as const;
const ICE_BATCH_MS = 100, ICE_BATCH = 32; // candidates gathered this close together go out in one signal, up to this many
const MAX_ICE = 64; // candidates a signal may carry
type CandidateType = typeof TYPES[number];
const counts = (): Record<CandidateType, number> => ({ host: 0, srflx: 0, prflx: 0, relay: 0 });
export type Diagnostic = Readonly<{
	link: string; role: 'offerer' | 'answerer'; stage: Stage; elapsedMs: number;
	transfer?: 'download' | 'upload';
	connection: RTCPeerConnectionState; ice: RTCIceConnectionState; gathering: RTCIceGatheringState;
	signalling: RTCSignalingState; channel: RTCDataChannelState | 'none';
	local: Readonly<Record<CandidateType, number>>; remote: Readonly<Record<CandidateType, number>>;
	stunErrors: readonly number[]; failure?: Failure; maxMessageSize?: number;
	pair?: Readonly<{ local: string; remote: string; protocol: string; rttMs?: number }>;
	/** ICE states in the order reached, and the DTLS state when the link failed: tells ICE failures from handshake failures. */
	iceSeen: readonly RTCIceConnectionState[]; dtlsAtFailure?: RTCDtlsTransportState | 'none';
}>;
export const DEFAULT_ICE: RTCConfiguration = { iceServers: STUN_SERVERS };

export class ConnectionError extends Error {
	constructor(readonly failure: Failure) { super(failure.message); }
}
export function failure(stage: Stage, message: string, cause?: unknown): ConnectionError {
	// Browser/Convex exception messages can contain SDP, credentials or URLs. Keep only known error names.
	const name = cause instanceof Error && /^(?:[A-Za-z]+Error|Error)$/.test(cause.name) ? cause.name : undefined;
	return new ConnectionError({ stage, message, ...(name && { error: name }) });
}

export async function within<T>(promise: Promise<T>, ms: number, timedOut: () => ConnectionError): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timedOut()), ms); })]); }
	finally { clearTimeout(timer); }
}

export function parseSignal(data: string): Signal {
	const s: unknown = JSON.parse(data);
	if (!s || typeof s !== 'object' || !('film' in s) || !('link' in s) ||
		typeof s.film !== 'string' || typeof s.link !== 'string' || s.film.length > 128 || s.link.length > 128) throw new Error('Invalid signal');
	return { film: s.film, link: s.link, ...signalBody(s) };
}
/** The offer, answer, candidates or notice a signal carries. */
export function signalBody(s: unknown): SignalBody {
	if (!s || typeof s !== 'object' || !('k' in s)) throw new Error('Invalid signal');
	if (s.k === 'reverse' || s.k === 'cancel') return { k: s.k };
	if ((s.k === 'offer' || s.k === 'answer') && 'sdp' in s && typeof s.sdp === 'string' && s.sdp.length <= 64_000)
		return { k: s.k, sdp: s.sdp };
	if (s.k === 'error' && 'stage' in s && typeof s.stage === 'string' && STAGES.includes(s.stage))
		return { k: 'error', stage: s.stage as Stage };
	if (s.k === 'ice') {
		// `candidate`: one at a time, from tabs opened before 25 Oct 2026.
		const list: unknown = 'candidates' in s ? s.candidates : 'candidate' in s ? [s.candidate] : undefined;
		if (Array.isArray(list) && list.length && list.length <= MAX_ICE) {
			const candidates: (RTCIceCandidateInit | null)[] = [];
			for (const c of list) {
				const parsed = parseCandidate(c);
				if (parsed === undefined) throw new Error('Invalid signal');
				candidates.push(parsed);
			}
			return { k: 'ice', candidates };
		}
	}
	throw new Error('Invalid signal');
}
/** An ICE candidate, null for the end of them, or undefined if it isn't one. */
function parseCandidate(c: unknown): RTCIceCandidateInit | null | undefined {
	if (c === null) return null;
	if (c && typeof c === 'object' && 'candidate' in c && typeof c.candidate === 'string' && c.candidate.length <= 4096 &&
		'sdpMid' in c && (c.sdpMid === null || typeof c.sdpMid === 'string') &&
		'sdpMLineIndex' in c && (c.sdpMLineIndex === null || (Number.isInteger(c.sdpMLineIndex) && Number(c.sdpMLineIndex) >= 0)))
		return { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex as number | null };
	return undefined;
}

/** A frame: resource, piece and offset in it (u32 each), then up to FRAME bytes. Frames start at multiples of FRAME, so
 * a piece can arrive in any order, over several channels, and a frame that comes twice is recognised. */
export const HEADER = 12;
export const FRAME = 1 << 15;
/** The data channel's label: peers running another version of the protocol don't get as far as a welcome. */
export const CHANNEL = 'film/2';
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
	/** When this link started sending an urgent block, while it is. */
	urgentSince = 0;
	/** When the channel last took a frame: a link stuck longer than that is waiting on a stalled association. */
	lastSent = 0;
	sent = new Set<string>();
	/** Film and meta bytes received and sent on this link. */
	bytesIn = 0;
	bytesOut = 0;
	stage: Stage = 'setup';
	problem: Failure | undefined;
	private started = performance.now();
	private local = counts();
	private remoteCounts = counts();
	private stunErrors: number[] = [];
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
		private changed: (d: Diagnostic) => void) {
		pc.onicecandidate = (e) => {
			const c = e.candidate;
			if (c?.type && TYPES.includes(c.type)) this.local[c.type]++;
			const candidate = c ? c.toJSON() : null;
			if (!this.localSent) this.localCandidates.push(candidate);
			else this.sendCandidate(candidate);
			this.update();
		};
		pc.onicecandidateerror = (e) => { this.stunErrors = [...new Set([...this.stunErrors, e.errorCode])].slice(-8); this.update(); };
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
			signalling: this.pc.signalingState, channel: this.dc?.readyState ?? 'none', local: { ...this.local }, remote: { ...this.remoteCounts },
			stunErrors: [...this.stunErrors], ...(this.problem && { failure: this.problem }),
			...(this.pc.sctp && { maxMessageSize: this.pc.sctp.maxMessageSize }), ...(this.pair && { pair: this.pair }),
			iceSeen: [...this.iceSeen], ...(this.dtlsAtFailure && { dtlsAtFailure: this.dtlsAtFailure }) });
	}
	setStage(stage: Stage): void { this.stage = stage; this.update(); }
	private async stats(): Promise<void> {
		try {
			const stats = await this.pc.getStats();
			stats.forEach((s) => {
				if (s.type !== 'transport' || !s.selectedCandidatePairId) return;
				const pair = stats.get(s.selectedCandidatePairId), local = pair && stats.get(pair.localCandidateId), remote = pair && stats.get(pair.remoteCandidateId);
				if (pair && local && remote) this.pair = { local: local.candidateType, remote: remote.candidateType, protocol: local.protocol,
					...(typeof pair.currentRoundTripTime === 'number' && { rttMs: Math.round(pair.currentRoundTripTime * 1000) }) };
			});
			this.update();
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
		for (const line of sdp.split(/\r?\n/)) if (line.startsWith('a=candidate:')) this.countRemote(line.slice(2));
		this.setStage('ice');
		for (const c of this.remoteCandidates.splice(0)) await this.candidate(c);
	}
	private countRemote(candidate: string): void {
		const type = candidate.match(/\btyp (host|srflx|prflx|relay)\b/)?.[1] as CandidateType | undefined;
		if (type) this.remoteCounts[type]++;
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
			if (candidate?.candidate) this.countRemote(candidate.candidate);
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
		dc.onerror = () => this.fail(failure('channel', t('cowatch.failure.channelError')));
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
	 * sends in BUFFERED_S: enough that it never idles, little enough that something urgent isn't stuck behind a lot.
	 * `dropped`: stop part way, because the other end no longer needs the rest. */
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
				await this.wait<void>(30_000, 'transfer', t('cowatch.failure.stoppedAccepting'), (resolve) => {
					const low = () => resolve();
					dc.addEventListener('bufferedamountlow', low, { once: true });
					return () => dc.removeEventListener('bufferedamountlow', low);
				});
			}
			if (dropped()) return;
			const part = data.subarray(at, at + FRAME), frame = new Uint8Array(HEADER + part.length), dv = new DataView(frame.buffer);
			dv.setUint32(0, r); dv.setUint32(4, i); dv.setUint32(8, off + at); frame.set(part, HEADER);
			try { dc.send(frame); } catch (e) { throw failure('transfer', t('cowatch.failure.sendFrameFail'), e); }
			this.bytesOut += frame.length;
			this.lastSent = performance.now();
		}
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
