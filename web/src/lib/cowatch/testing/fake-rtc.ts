/** Fake peer connections and data channels for the specs: a real Link (transport.ts) runs on them, so what is tested
 * is the site's own negotiation and framing. */

/** What joins them: `join` when an offerer has its answer, to open the pair's channel; `gathering`: candidates are
 * never all gathered; `frame`: each binary frame a channel sends. */
export type Wire = { gathering: boolean; join(offerer: FakePc): void; frame?(from: string, to: string, data: Uint8Array): void };

/** One end of a data channel: in order, reliable, binary as ArrayBuffers, what was sent before a close arrives before it. */
export class Channel extends EventTarget {
	readyState: RTCDataChannelState = 'connecting';
	bufferedAmount = 0; bufferedAmountLowThreshold = 0; binaryType = 'blob';
	other?: Channel; broken = false;
	onopen: ((e: Event) => void) | null = null;
	onclose: ((e: Event) => void) | null = null;
	onerror: ((e: Event) => void) | null = null;
	onmessage: ((e: { data: unknown }) => void) | null = null;
	private queue: (ArrayBuffer | string | null)[] = [];
	constructor(readonly label: string, private owner: string, private remote: string, private wire: Wire) { super(); }
	send(data: Uint8Array | string) {
		if (this.broken || this.readyState !== 'open') throw new Error('not open');
		const out = typeof data === 'string' ? data : data.slice().buffer as ArrayBuffer;
		if (typeof data !== 'string') this.wire.frame?.(this.owner, this.remote, data);
		this.other!.arrive(out);
	}
	arrive(data: ArrayBuffer | string | null) {
		this.queue.push(data);
		void Promise.resolve().then(() => {
			const d = this.queue.shift();
			if (this.readyState !== 'open') return;
			if (d === null) this.close();
			else this.onmessage?.({ data: d });
		});
	}
	close() {
		if (this.readyState === 'closed') return;
		this.readyState = 'closed';
		this.other?.arrive(null);
		this.onclose?.(new Event('close'));
	}
}

export class FakePc {
	connectionState = 'new'; iceConnectionState = 'new'; iceGatheringState = 'new'; signalingState = 'stable';
	sctp = { maxMessageSize: 262144, transport: { state: 'connected' } };
	remoteDescription: RTCSessionDescriptionInit | null = null;
	localDescription: RTCSessionDescriptionInit | null = null;
	ondatachannel: ((e: { channel: Channel }) => void) | null = null;
	onicegatheringstatechange: (() => void) | null = null;
	dc?: Channel;
	constructor(private net: Wire, readonly me: string, readonly remote: string, readonly id: string) {}
	getConfiguration = () => ({});
	getStats = async () => new Map();
	added: (RTCIceCandidateInit | undefined)[] = [];
	addIceCandidate = async (c?: RTCIceCandidateInit) => { this.added.push(c); };
	createOffer = async () => ({ type: 'offer' as const, sdp: `offer ${this.id}` });
	createAnswer = async () => ({ type: 'answer' as const, sdp: `answer ${this.id}` });
	setLocalDescription = async (d: RTCSessionDescriptionInit) => {
		this.localDescription = d;
		if (this.net.gathering) return;
		this.iceGatheringState = 'complete';
		this.onicegatheringstatechange?.();
	};
	setRemoteDescription = async (d: RTCSessionDescriptionInit) => {
		this.remoteDescription = d;
		if (d.type === 'answer') this.net.join(this);
	};
	createDataChannel(label: string) { return this.dc = new Channel(label, this.me, this.remote, this.net); }
	close() { this.dc?.close(); }
}

/** A FakePc made the way the site makes one, `new RTCPeerConnection(config)` (stub the global with it): it finds its
 * other end by the offer it is given. Set `AutoPc.wire` first; the wire's `pcs` holds the answering ends by offer id. */
export class AutoPc extends FakePc {
	static wire: Wire & { pcs: Map<string, FakePc> };
	static made = 0;
	constructor() {
		super(AutoPc.wire, '', '', `auto${++AutoPc.made}`);
		this.setRemoteDescription = async (d: RTCSessionDescriptionInit) => {
			this.remoteDescription = d;
			if (d.type === 'offer') AutoPc.wire.pcs.set(`answerer ${d.sdp!.replace(/^offer /, '')}`, this);
			else AutoPc.wire.join(this);
		};
	}
}

/** Opens the channel between an offerer that has its answer and the answering end a wire holds for it. */
export function joinPcs(wire: Wire & { pcs: Map<string, FakePc> }, offerer: FakePc): void {
	const answerer = wire.pcs.get(`answerer ${offerer.id}`), dc = offerer.dc;
	if (!answerer || !dc) return;
	const end = new Channel(dc.label, answerer.me, answerer.remote, wire);
	end.other = dc; dc.other = end;
	answerer.dc = end;
	end.readyState = dc.readyState = 'open';
	answerer.ondatachannel?.({ channel: end });
	dc.onopen?.(new Event('open'));
}
