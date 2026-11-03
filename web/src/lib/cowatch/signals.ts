import { ROOM_CHANNEL } from './room/links';
import { Packer, verify, type Key, type Rec } from './room/wire';
import { parseSignal, type Signal } from './webrtc';

/** A signed `signal` record as Convex carries it. */
export const sealSignal = (r: Rec) => btoa(String.fromCharCode(...new Packer().pack(r)));
function openSignal(data: string): Rec | null {
	try {
		const m = new Packer().unpack(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer);
		return m && 'body' in m ? m : null;
	} catch { return null; }
}

type Envelope = Readonly<{ _id: string; from: string; data: string }>;
/** Signals through Convex, each a signed record: one that doesn't verify is acknowledged and dropped. A room link's go to
 * `onRoom` at once; a film's are kept until a matching swarm accepts them. Re-run drain when the film becomes ready. */
export class SignalInbox {
	private pending = new Map<string, Envelope>();
	private handled = new Set<string>();
	private running = false;
	private again = false;
	private closed = false;
	private retry: ReturnType<typeof setTimeout> | undefined;

	constructor(private to: { room: Uint8Array; me: Key }, private deliver: (from: string, signal: Signal) => Promise<boolean>,
		private onRoom: (from: Key, r: Rec) => void, private ack: (ids: string[]) => Promise<unknown>, private invalid: () => void) {}

	update(list: readonly Envelope[]): void {
		const ids = new Set(list.map((s) => s._id));
		for (const id of this.pending.keys()) if (!ids.has(id)) this.pending.delete(id);
		for (const id of this.handled) if (!ids.has(id)) this.handled.delete(id);
		for (const s of list) if (!this.handled.has(s._id)) this.pending.set(s._id, s);
		void this.drain();
	}
	async drain(): Promise<void> {
		if (this.closed) return;
		if (this.running) { this.again = true; return; }
		this.running = true;
		try {
			for (const [id, row] of this.pending) {
				if (this.closed) return;
				if (this.handled.has(id)) continue;
				const r = openSignal(row.data);
				if (!r || r.author !== row.from || r.body.kind !== 'signal' || r.body.to !== this.to.me || !(await verify(this.to.room, r))) { this.handled.add(id); continue; }
				if (this.closed) return;
				let signal: Signal;
				try { signal = parseSignal(r.body.signal); }
				catch { this.invalid(); this.handled.add(id); continue; }
				if (signal.film === ROOM_CHANNEL) {
					this.onRoom(row.from, r);
					this.handled.add(id);
				}
				else if (await this.deliver(row.from, signal)) this.handled.add(id);
			}
			const ids = [...this.handled];
			if (ids.length && !this.closed) {
				try {
					await this.ack(ids);
					clearTimeout(this.retry);
					for (const id of ids) this.pending.delete(id);
				} catch {
					// Already delivered: retry only acknowledgement, never the offer or answer.
					clearTimeout(this.retry);
					this.retry = setTimeout(() => { void this.drain(); }, 2000);
				}
			}
		} finally {
			this.running = false;
			if (this.again) { this.again = false; void this.drain(); }
		}
	}
	close(): void { this.closed = true; clearTimeout(this.retry); this.pending.clear(); this.handled.clear(); }
}
