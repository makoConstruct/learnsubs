import { STUN_SERVERS, type IceServer } from '../../../convex/cowatchIce';
import { Fault } from '../fault';
/** WebRTC signalling and bounded, shareable diagnostics (transport.ts). Never record SDP, addresses, ports, URLs or credentials; our STUN servers' public host
 * names, which every page has, are the one exception. Relays are named by position, never by host. */
export type Stage = 'setup' | 'signalling' | 'answer' | 'ice' | 'channel' | 'welcome' | 'transfer';
/** What stopped a connection, as a stable code in no language (fault.ts): it goes to Connection diagnostics and
 * problem reports. The viewer reads the paragraph for its stage (CowatchView). `meta.*` and `learnsub.*`: what was
 * wrong with the film's details a peer sent (meta.ts, render/learnsub.ts). */
export type FailureCode =
	| 'anotherSelected' | 'answerApply' | 'attemptFailed' | 'attestTimeout' | 'candidateApply' | 'candidateDeliver' | 'channelError' | 'channelNotOpen'
	| 'channelNotOpened' | 'closedBeforeSend' | 'closedDuringPiece' | 'connectionsClosed' | 'descriptorMismatch' | 'filmMismatch'
	| 'frameOffset' | 'iceConfigFail' | 'iceConfigTimeout' | 'iceNoPath' | 'incomingUnfinished' | 'invalidApp' | 'invalidMessage'
	| 'leftEarly' | 'limitTooSmall' | 'loadFilm' | 'loadMeta' | 'networkLost' | 'noAnswer' | 'noPeer' | 'noRoom' | 'noWelcome'
	| 'offerAnswer' | 'pastEnd' | 'peerClosed' | 'pieceRequest' | 'pieceSend' | 'pieceStalled' | 'rejectedCandidate' | 'remoteCancelled' | 'remoteFailed'
	| 'retryJoin' | 'reverseAnswer' | 'reverseTimeout' | 'sendFrameFail' | 'sendMessageFail' | 'signalInvalid' | 'signalProcess'
	| 'stoppedAccepting' | 'tooManyCandidates' | 'transportFailed' | 'truncatedFrame' | 'webrtcStart'
	| `${'createDescription' | 'deliverFail' | 'deliverTimeout' | 'rejectedRemote'}.${'offer' | 'answer'}`
	| `meta.${string}` | `learnsub.${string}`;
export type Failure = Readonly<{ stage: Stage; code: FailureCode; error?: string }>;
export type SignalBody =
	// whole: its candidates are in it, and none follow. On an offer, or a request for one (reverse): `join`, it is a
	// peer's way into a film; `extra`, the link is beside the pair's main one (dialler.ts).
	{ k: 'offer'; sdp: string; whole?: true; join?: true; extra?: true } | { k: 'answer'; sdp: string; whole?: true } |
	{ k: 'ice'; candidates: (RTCIceCandidateInit | null)[] } |
	{ k: 'reverse'; join?: true; extra?: true } | { k: 'cancel' } |
	{ k: 'error'; stage: Stage };
export type Signal = Readonly<{ film: string; link: string } & SignalBody>;
export const STAGES: readonly string[] = ['setup', 'signalling', 'answer', 'ice', 'channel', 'welcome', 'transfer'];
export const TYPES = ['host', 'srflx', 'prflx', 'relay'] as const;
export const ICE_BATCH_MS = 100, ICE_BATCH = 32; // candidates gathered this close together go out in one signal, up to this many
const MAX_ICE = 64; // candidates a signal may carry
export type CandidateType = typeof TYPES[number];
export const counts = (): Record<CandidateType, number> => ({ host: 0, srflx: 0, prflx: 0, relay: 0 });
/** A candidate's address family; `mdns`: a host candidate's *.local name, which hides its address and family. */
export type Family = 'v4' | 'v6' | 'mdns';
/** Candidates by type and family; a type is there once one of its candidates has a family. */
export type Families = Readonly<Partial<Record<CandidateType, Readonly<Partial<Record<Family, number>>>>>>;
/** Whether the NAT gives this peer's socket one public IPv4 port whoever it talks to (`stable`), or one per destination
 * (`varies`, a symmetric NAT, which a peer behind another NAT can't reach without a relay). */
export type Mapping = 'stable' | 'varies' | 'unknown';
/** What a STUN server did for a family: `answered`, a candidate of its own; `same`, an answer the browser dropped as a
 * copy of another server's (inferred once gathering ended, with the mapping stable); `error`, it failed. */
export type StunAnswer = 'answered' | 'same' | 'error' | 'none';
/** The address families a peer reaches the internet in, as its public (srflx) candidates show. */
export type Reach = 'v4' | 'v6' | 'v4+v6';
/** What a relay did: `answered`, a relay candidate; `auth`, error 401 (wrong username or password); `unreachable`, 701. */
export type RelayAnswer = 'answered' | 'auth' | 'unreachable' | 'none';
const RANK: Record<RelayAnswer, number> = { none: 0, unreachable: 1, auth: 2, answered: 3 };
export type Diagnostic = Readonly<{
	link: string; role: 'offerer' | 'answerer'; stage: Stage; elapsedMs: number;
	connection: RTCPeerConnectionState; ice: RTCIceConnectionState; gathering: RTCIceGatheringState;
	signalling: RTCSignalingState; channel: RTCDataChannelState | 'none';
	local: Readonly<Record<CandidateType, number>>; remote: Readonly<Record<CandidateType, number>>;
	stunErrors: readonly number[]; failure?: Failure; maxMessageSize?: number;
	/** `local` and `remote` again, by family; this peer's mapping, and the remote's as far as its candidates show it;
	 * each STUN server's answer, by the server's host name. Addresses and ports are compared, never kept here. */
	localFamilies: Families; remoteFamilies: Families; mapping: Mapping; remoteMapping: Mapping;
	stun: Readonly<Record<string, Readonly<{ v4: StunAnswer; v6: StunAnswer }>>>;
	/** Each relay's answer, by its position among the link's TURN servers; there only when the link was given relays. */
	relay?: readonly RelayAnswer[];
	pair?: Readonly<{ local: string; remote: string; protocol: string; family?: 'v4' | 'v6'; rttMs?: number }>;
	/** ICE states in the order reached, and the DTLS state when the link failed: tells ICE failures from handshake failures. */
	iceSeen: readonly RTCIceConnectionState[]; dtlsAtFailure?: RTCDtlsTransportState | 'none';
}>;
export const DEFAULT_ICE: RTCConfiguration = { iceServers: STUN_SERVERS };
/** A connection's ICE servers; `relay`: with the session's relays (TURN) too. */
export type Ice = (relay: boolean) => Promise<RTCConfiguration>;

/** An address's family, if it is an IP address or an mDNS name. */
export function familyOf(address: string | null | undefined): Family | undefined {
	if (!address) return undefined;
	if (/\.local\.?$/i.test(address)) return 'mdns';
	if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return 'v4';
	if (address.includes(':')) return 'v6';
	return undefined;
}
/** A STUN or TURN URL's host, lower case. */
export function serverHost(url: string | null | undefined): string | undefined {
	return url ? /^(?:stuns?|turns?):(\[[^\]]+\]|[^:?/]+)/i.exec(url.trim())?.[1].toLowerCase() : undefined;
}
/** A STUN or TURN URL's host and port (the scheme's default if it names none), however the browser writes the rest. */
function serverKey(url: string | null | undefined): string | undefined {
	const m = url ? /^(stuns?|turns?):(\[[^\]]+\]|[^:?/]+)(?::(\d+))?/i.exec(url.trim()) : null;
	return m ? `${m[2].toLowerCase()} ${m[3] ?? (/s$/i.test(m[1]) ? '5349' : '3478')}` : undefined;
}
type Parsed = { type: CandidateType; family?: Family; udp: boolean; addr: string; port: string; base?: string };
/** A `candidate:` line's fields, for counting and comparing in memory only. */
export function parseCandidateLine(line: string): Parsed | undefined {
	const f = line.trim().replace(/^a=/, '').replace(/^candidate:/, '').split(/\s+/);
	// foundation component protocol priority address port typ type [raddr a rport p] ...
	if (f.length < 8 || f[6] !== 'typ' || !(TYPES as readonly string[]).includes(f[7])) return undefined;
	const r = f.indexOf('raddr'), p = f.indexOf('rport'), raddr = r > 7 ? f[r + 1] : undefined;
	// A base hidden as 0.0.0.0 or :: (Chrome hides it behind mDNS) isn't one.
	const base = raddr && !/^(?:0\.0\.0\.0|::)$/.test(raddr) ? `${raddr} ${p > 7 ? f[p + 1] : ''}` : undefined;
	return { type: f[7] as CandidateType, family: familyOf(f[4]), udp: f[2].toLowerCase() === 'udp', addr: f[4], port: f[5], base };
}

type Endpoint = { addr: string; port: string; base?: string; server?: string };
/** Two IPv4 srflx candidates with one public address and different ports, from one base (where shown) and, where
 * known, two servers: a mapping per destination. */
function varies(srflx: readonly Endpoint[]): boolean {
	for (let i = 0; i < srflx.length; i++)
		for (let j = i + 1; j < srflx.length; j++) {
			const a = srflx[i], b = srflx[j];
			if (a.addr !== b.addr || a.port === b.port) continue;
			if (a.base && b.base && a.base !== b.base) continue;
			if (a.server && b.server && a.server === b.server) continue;
			return true;
		}
	return false;
}
const tally = () => new Map<CandidateType, Record<Family, number>>();
function count(families: Map<CandidateType, Record<Family, number>>, c: Parsed): void {
	if (!c.family) return;
	const f = families.get(c.type) ?? { v4: 0, v6: 0, mdns: 0 };
	f[c.family]++;
	families.set(c.type, f);
}
function familiesOf(families: Map<CandidateType, Record<Family, number>>): Families {
	const out: Partial<Record<CandidateType, Partial<Record<Family, number>>>> = {};
	for (const type of TYPES) {
		const f = families.get(type);
		if (f) out[type] = type === 'host' ? { ...f } : { v4: f.v4, v6: f.v6 };
	}
	return out;
}

/** What a connection's candidates show, as gathered here and as received: counts by type and family, the NAT mappings,
 * what each of `servers` (STUN) answered, and each relay (TURN), by position. Addresses, ports and relays' URLs stay in
 * memory, for comparing; reports carry none. */
export class Candidates {
	readonly local = counts();
	readonly remote = counts();
	private localFamilies = tally();
	private remoteFamilies = tally();
	private localSrflx: Endpoint[] = [];
	private remoteSrflx: Endpoint[] = [];
	private stunErrors: number[] = [];
	private answers = new Map<string, { v4?: 'answered' | 'error'; v6?: 'answered' | 'error' }>();
	private relays: { keys: Set<string>; answer: RelayAnswer }[] = [];
	constructor(servers: readonly IceServer[] = STUN_SERVERS) {
		for (const s of servers) {
			const keys = new Set<string>();
			for (const url of [s.urls].flat()) {
				const host = /^stuns?:/i.test(url) ? serverHost(url) : undefined;
				if (host) this.answers.set(host, {});
				const key = /^turns?:/i.test(url) ? serverKey(url) : undefined;
				if (key) keys.add(key);
			}
			if (keys.size) this.relays.push({ keys, answer: 'none' });
		}
	}
	/** Whether this end has gathered a candidate of `type` in `family`. */
	has(type: CandidateType, family: Family): boolean { return !!this.localFamilies.get(type)?.[family]; }
	/** What the relay at `url` did, unless it already did more. */
	private relayed(url: string | null | undefined, answer: RelayAnswer): void {
		const key = /^turns?:/i.test(url ?? '') ? serverKey(url) : undefined;
		if (key) for (const r of this.relays) if (r.keys.has(key) && RANK[answer] > RANK[r.answer]) r.answer = answer;
	}
	/** A candidate gathered here: its type as the browser says, its line, and the server it came from (RTCIceCandidate.url). */
	gathered(type: string | null | undefined, line: string | undefined, url?: string | null): void {
		if (type && (TYPES as readonly string[]).includes(type)) this.local[type as CandidateType]++;
		const c = line ? parseCandidateLine(line) : undefined;
		if (type === 'relay' || c?.type === 'relay') this.relayed(url, 'answered');
		if (!c) return;
		count(this.localFamilies, c);
		const server = serverHost(url), answer = server ? this.answers.get(server) : undefined;
		if (c.type === 'srflx' && answer && (c.family === 'v4' || c.family === 'v6')) answer[c.family] = 'answered';
		if (c.type === 'srflx' && c.udp && c.family === 'v4') this.localSrflx.push({ addr: c.addr, port: c.port, base: c.base, ...(answer && { server }) });
	}
	/** A candidate the remote sent, in a trickle or in its SDP. */
	received(line: string): void {
		const type = line.match(/\btyp (host|srflx|prflx|relay)\b/)?.[1] as CandidateType | undefined;
		if (type) this.remote[type]++;
		const c = parseCandidateLine(line);
		if (!c) return;
		count(this.remoteFamilies, c);
		if (c.type === 'srflx' && c.udp && c.family === 'v4') this.remoteSrflx.push({ addr: c.addr, port: c.port, base: c.base });
	}
	/** An icecandidateerror: its code, the server's URL and the local address it was sent from (only its family is read;
	 * none counts as IPv4). */
	error(code: number, url?: string | null, address?: string | null): void {
		this.stunErrors = [...new Set([...this.stunErrors, code])].slice(-8);
		if (code === 401 || code === 701) this.relayed(url, code === 401 ? 'auth' : 'unreachable');
		const answer = this.answers.get(serverHost(url) ?? '');
		const family = familyOf(address) === 'v6' ? 'v6' : 'v4';
		if (answer && !answer[family]) answer[family] = 'error';
	}
	/** This peer's mapping: `varies` as soon as two servers gave two ports; `stable` once gathering ended with one IPv4
	 * srflx, from a known server, and no other server failing on IPv4 (browsers drop a candidate that repeats another's
	 * address, so a second server mapping to the same port leaves no candidate of its own). */
	mapping(gathering: RTCIceGatheringState): Mapping {
		if (varies(this.localSrflx)) return 'varies';
		const endpoints = new Set(this.localSrflx.map((e) => `${e.addr} ${e.port}`));
		if (gathering === 'complete' && endpoints.size === 1 && this.localSrflx.some((e) => e.server) &&
			[...this.answers.values()].every((a) => a.v4 !== 'error')) return 'stable';
		return 'unknown';
	}
	/** The families this end (`local`) or the remote showed srflx candidates in: a host's address is hidden (mDNS) or
	 * private, so only a srflx says the family reaches the internet. */
	reach(side: 'local' | 'remote'): Reach | undefined {
		const f = (side === 'local' ? this.localFamilies : this.remoteFamilies).get('srflx');
		return f && f.v4 && f.v6 ? 'v4+v6' : f?.v4 ? 'v4' : f?.v6 ? 'v6' : undefined;
	}
	report(gathering: RTCIceGatheringState): Pick<Diagnostic, 'local' | 'remote' | 'stunErrors' | 'localFamilies' | 'remoteFamilies' | 'mapping' | 'remoteMapping' | 'stun' | 'relay'> {
		const mapping = this.mapping(gathering);
		const stun: Record<string, { v4: StunAnswer; v6: StunAnswer }> = {};
		for (const [host, a] of this.answers) stun[host] = { v4: a.v4 ?? (mapping === 'stable' ? 'same' : 'none'), v6: a.v6 ?? 'none' };
		return { local: { ...this.local }, remote: { ...this.remote }, stunErrors: [...this.stunErrors],
			localFamilies: familiesOf(this.localFamilies), remoteFamilies: familiesOf(this.remoteFamilies),
			mapping, remoteMapping: varies(this.remoteSrflx) ? 'varies' : 'unknown', stun,
			...(this.relays.length > 0 && { relay: this.relays.map((r) => r.answer) }) };
	}
}

/** This peer's mapping and IP reach, from a connection made only to gather against `config`'s servers, closed within
 * `ms`. */
export async function probe(config: RTCConfiguration, make = (c: RTCConfiguration) => new RTCPeerConnection(c), ms = 3000): Promise<{ mapping: Mapping; reach?: Reach }> {
	let pc: RTCPeerConnection | undefined, timer: ReturnType<typeof setTimeout> | undefined, ended = false;
	const candidates = new Candidates(config.iceServers ?? STUN_SERVERS);
	try {
		const c = pc = make(config);
		const done = new Promise<void>((res) => {
			c.onicecandidate = (e) => {
				if (!e.candidate) { ended = true; return res(); }
				candidates.gathered(e.candidate.type, e.candidate.candidate, (e.candidate as { url?: string | null }).url || (e as { url?: string | null }).url);
			};
			timer = setTimeout(res, ms);
		});
		c.onicecandidateerror = (e) => candidates.error(e.errorCode, e.url, e.address);
		c.createDataChannel('nat');
		// The timer bounds the offer too: one that never comes leaves the mapping unknown.
		await Promise.race([c.createOffer().then((o) => c.setLocalDescription(o)).then(() => done), done]);
		const reach = candidates.reach('local');
		return { mapping: candidates.mapping(ended ? 'complete' : 'gathering'), ...(reach && { reach }) };
	} catch { return { mapping: 'unknown' }; } finally {
		clearTimeout(timer);
		pc?.close();
	}
}
/** `probe`'s mapping alone. */
export async function probeMapping(...a: Parameters<typeof probe>): Promise<Mapping> { return (await probe(...a)).mapping; }
/** The selected pair's family, from its candidates' addresses as getStats gives them. */
export function pairFamily(...addresses: (string | null | undefined)[]): 'v4' | 'v6' | undefined {
	for (const a of addresses) { const f = familyOf(a); if (f === 'v4' || f === 'v6') return f; }
	return undefined;
}

/** JSON on as few lines as stay readable: anything that fits in `width` on one line goes on one. */
export function compactJson(value: unknown, width = 100, indent = ''): string {
	const flat = JSON.stringify(value) ?? 'null';
	if (value === null || typeof value !== 'object' || indent.length + flat.length <= width) return flat;
	const inner = indent + '  ';
	if (Array.isArray(value)) return `[\n${value.map((v) => inner + compactJson(v, width, inner)).join(',\n')}\n${indent}]`;
	const entries = Object.entries(value).filter(([, v]) => v !== undefined && typeof v !== 'function');
	if (!entries.length) return '{}';
	return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${compactJson(v, width, inner)}`).join(',\n')}\n${indent}}`;
}

export class ConnectionError extends Fault {
	constructor(readonly failure: Failure) { super(`cowatch.${failure.stage}.${failure.code}`); }
}
export function failure(stage: Stage, code: FailureCode, cause?: unknown): ConnectionError {
	// Browser/Convex exception messages can contain SDP, credentials or URLs. Keep only known error names.
	const name = cause instanceof Error && /^(?:[A-Za-z]+Error|Error)$/.test(cause.name) ? cause.name : undefined;
	return new ConnectionError({ stage, code, ...(name && { error: name }) });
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
	const flags = s.k === 'reverse' || s.k === 'offer' ? { ...('join' in s && s.join === true && { join: true as const }), ...('extra' in s && s.extra === true && { extra: true as const }) } : {};
	if (s.k === 'cancel') return { k: s.k };
	if (s.k === 'reverse') return { k: s.k, ...flags };
	if ((s.k === 'offer' || s.k === 'answer') && 'sdp' in s && typeof s.sdp === 'string' && s.sdp.length <= 64_000) {
		const whole = 'whole' in s && s.whole === true && { whole: true as const };
		return s.k === 'offer' ? { k: s.k, sdp: s.sdp, ...whole, ...flags } : { k: s.k, sdp: s.sdp, ...whole };
	}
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
