import { STUN_SERVERS } from '../../../convex/cowatchIce';
/** WebRTC signalling and bounded, shareable diagnostics, the same in both swarms' transports (transport.ts, the mesh's;
 * tree/transport.ts, the tree's). Never record SDP, addresses, URLs or credentials. */
export type Stage = 'setup' | 'signalling' | 'answer' | 'ice' | 'channel' | 'welcome' | 'transfer';
export type Failure = Readonly<{ stage: Stage; message: string; error?: string }>;
export type SignalBody =
	{ k: 'offer' | 'answer'; sdp: string } |
	{ k: 'ice'; candidates: (RTCIceCandidateInit | null)[] } |
	{ k: 'reverse' } | { k: 'cancel' } |
	{ k: 'error'; stage: Stage };
export type Signal = Readonly<{ film: string; link: string } & SignalBody>;
export const STAGES: readonly string[] = ['setup', 'signalling', 'answer', 'ice', 'channel', 'welcome', 'transfer'];
export const TYPES = ['host', 'srflx', 'prflx', 'relay'] as const;
export const ICE_BATCH_MS = 100, ICE_BATCH = 32; // candidates gathered this close together go out in one signal, up to this many
const MAX_ICE = 64; // candidates a signal may carry
export type CandidateType = typeof TYPES[number];
export const counts = (): Record<CandidateType, number> => ({ host: 0, srflx: 0, prflx: 0, relay: 0 });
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

export function parseSignal(data: string): Signal { return signalObject(JSON.parse(data)); }
/** A signal as an object: its film and link, and what signalBody accepts. */
export function signalObject(s: unknown): Signal {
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
