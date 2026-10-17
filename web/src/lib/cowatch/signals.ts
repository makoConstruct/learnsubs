import { parseSignal, type Signal } from './transport';

type Envelope = Readonly<{ _id: string; from: string; data: string }>;
/** Keep server-owned signals until a matching swarm accepts them. Re-run drain when the film becomes ready. */
export class SignalInbox {
	private pending = new Map<string, Envelope>();
	private handled = new Set<string>();
	private running = false;
	private again = false;
	private closed = false;
	private retry: ReturnType<typeof setTimeout> | undefined;

	constructor(private deliver: (from: string, signal: Signal) => Promise<boolean>,
		private ack: (ids: string[]) => Promise<unknown>, private invalid: () => void) {}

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
				let signal: Signal;
				try { signal = parseSignal(row.data); }
				catch { this.invalid(); this.handled.add(id); continue; }
				if (await this.deliver(row.from, signal)) this.handled.add(id);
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
