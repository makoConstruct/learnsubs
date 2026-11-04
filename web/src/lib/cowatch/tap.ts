import type { TapSetting } from './tap-setting';

/** A debugging tap: this tab's session, as data, to a collector on this machine (scripts/cowatch-tap.ts), and a few
 * commands back. Only loaded where someone turned it on (tap-setting.ts). It never queues and catches all it calls: it
 * can't disturb the session. See docs/cowatch-tap.md. */

export const TAP_KINDS = ['hello', 'sample', 'snapshot', 'playback', 'diagnostic', 'stall', 'media', 'log', 'ack'] as const;
export type TapKind = (typeof TAP_KINDS)[number];
export type TapCommand = { cmd: 'interval'; ms: number } | { cmd: 'kinds'; off: TapKind[] } | { cmd: 'snapshot' } | { cmd: 'measure' };

const MIN_MS = 250, MAX_MS = 60_000, SAMPLE_MS = 2000; // between samples
const RETRY_MS = 1000, RETRY_MAX_MS = 10_000;
const MAX_BUFFERED = 1 << 20; // unsent bytes past which what comes is dropped

/** A command, checked: anything else is null. */
export function parseCommand(v: unknown): TapCommand | null {
	if (!v || typeof v !== 'object') return null;
	const c = v as Record<string, unknown>;
	if (c.cmd === 'interval') return typeof c.ms === 'number' && c.ms >= MIN_MS && c.ms <= MAX_MS ? { cmd: 'interval', ms: c.ms } : null;
	if (c.cmd === 'kinds') return Array.isArray(c.off) && c.off.every((k) => (TAP_KINDS as readonly unknown[]).includes(k)) ? { cmd: 'kinds', off: c.off as TapKind[] } : null;
	if (c.cmd === 'snapshot' || c.cmd === 'measure') return { cmd: c.cmd };
	return null;
}

/** What the tap reads of the session. `measure`: measure each link's path again (a later read sees it). */
export interface TapSource {
	hello(): unknown;
	sample(measure: boolean): unknown;
	snapshot(): unknown;
}
type Socket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'onopen' | 'onclose' | 'onmessage'>;

export class Tap {
	private socket: Socket | null = null;
	private closed = false;
	private retry = RETRY_MS;
	private retrying: ReturnType<typeof setTimeout> | undefined;
	private sampling: ReturnType<typeof setInterval> | undefined;
	private off = new Set<TapKind>();
	private ms = SAMPLE_MS;
	private ticks = 0;
	private dropped = 0;
	private onerror = (e: ErrorEvent) => this.emit('log', { error: e.message });
	private onrejection = (e: PromiseRejectionEvent) => this.emit('log', { rejection: String(e.reason) });

	constructor(private setting: TapSetting, private source: TapSource, private make: (url: string) => Socket = (url) => new WebSocket(url)) {
		this.connect();
		if (typeof addEventListener === 'function') {
			addEventListener('error', this.onerror);
			addEventListener('unhandledrejection', this.onrejection);
		}
	}

	private connect() {
		if (this.closed) return;
		let s: Socket;
		try { s = this.make(`ws://127.0.0.1:${this.setting.port}/?token=${encodeURIComponent(this.setting.token)}`); }
		catch { return this.again(); }
		this.socket = s;
		s.onopen = () => {
			this.retry = RETRY_MS;
			this.read('hello', () => this.source.hello());
			this.read('snapshot', () => this.source.snapshot());
			this.sample();
		};
		s.onmessage = (e) => {
			try { this.command(JSON.parse(e.data as string)); } catch { /* not a command */ }
		};
		s.onclose = () => {
			if (this.socket !== s) return;
			this.socket = null;
			clearInterval(this.sampling);
			this.again();
		};
	}
	private again() {
		if (this.closed) return;
		this.retrying = setTimeout(() => this.connect(), this.retry);
		this.retry = Math.min(RETRY_MAX_MS, this.retry * 2);
	}
	private sample() {
		clearInterval(this.sampling);
		this.sampling = setInterval(() => this.read('sample', () => this.source.sample(this.ticks++ % 2 === 0)), this.ms);
	}
	private command(v: unknown) {
		const c = parseCommand(v);
		if (!c) return;
		if (c.cmd === 'interval') { this.ms = c.ms; this.sample(); }
		else if (c.cmd === 'kinds') this.off = new Set(c.off);
		else if (c.cmd === 'snapshot') this.read('snapshot', () => this.source.snapshot());
		else try { this.source.sample(true); } catch { /* the next sample says */ }
		this.emit('ack', c);
	}
	private read(kind: TapKind, f: () => unknown) {
		if (this.off.has(kind)) return;
		try { this.emit(kind, f()); } catch (e) { this.emit('log', { failed: kind, error: String(e) }); }
	}

	/** Sends this, if the collector is there and keeping up. */
	emit(kind: TapKind, data: unknown) {
		const s = this.socket;
		if (this.off.has(kind) || !s || s.readyState !== 1) return;
		if (s.bufferedAmount > MAX_BUFFERED) { this.dropped++; return; }
		try {
			s.send(JSON.stringify({ kind, at: Date.now(), data, ...(this.dropped && { dropped: this.dropped }) }));
			this.dropped = 0;
		} catch { this.dropped++; }
	}

	close() {
		this.closed = true;
		clearTimeout(this.retrying);
		clearInterval(this.sampling);
		if (typeof removeEventListener === 'function') {
			removeEventListener('error', this.onerror);
			removeEventListener('unhandledrejection', this.onrejection);
		}
		const s = this.socket;
		this.socket = null;
		try { s?.close(); } catch { /* it's going anyway */ }
	}
}
