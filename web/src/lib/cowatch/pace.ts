/** What one peer writes to one neighbour, over all its lanes, paced under what the path carries (D1).
 *
 * Each lane is its own SCTP association, and each grows its window on its own: on a long path behind a short tail-drop
 * queue, eight of them in slow start overshoot it together, by as much as they grew in the last round trip, and an
 * association that loses hundreds of packets at once repairs about one a round trip, with its window shut, for tens of
 * seconds (Q4). Running at what the path carries is no better: with eight associations the queue fills now and then,
 * and the losses set off retransmissions that fill it again. So the peer writes frames to the neighbour, over all its
 * lanes, at a rate (`rate`) under what the path carries, learnt from the neighbour's `got` reports (the bytes it has
 * received so far over all lanes, every REPORT_MS on its own clock), and keeps each lane's queue lean
 * (transport.ts), so its association sends what the rate lets through as it comes, not a backlog in a burst.
 *
 * - Starting: START_GAIN × what arrives (over a few round trips), so the rate grows by START_GAIN a round trip while
 *   the path has room, and past it the queue grows by only a quarter of what the path carries (a 100 ms queue takes
 *   400 ms to fill). It ends once, in FLAT_ROUNDS round trips in which it wrote all the rate let through (else the
 *   neighbour asked for no more: that says nothing of the path), what arrives grew less than GROWING: what arrived at
 *   most is then what the path carries (`cap`).
 * - Then CRUISE × cap; every PROBE_EVERY_MS, a probe: `probe` × cap for a second, then DRAIN × cap for a second to
 *   drain what that queued. Whatever arrives over a second, at most, raises cap. A probe is judged a round trip after
 *   its second ends, on what arrived over the second its frames came in: one that all arrived (the path had room:
 *   starting ended early, or what it carries grew) is followed by one a STEP larger after SOON_MS, up to PROBE_MAX;
 *   one that didn't, by the least (PROBE) after PROBE_EVERY_MS.
 * - A second in which it wrote all the rate let through and under SHORT of that arrived: the path carries less now
 *   (a stuck association, cross traffic), and cap is what arrived.
 *
 * Only on a path of at least PACE_RTT_MS (`rtt`: the least its lanes' ICE checks measured, as the neighbour gates its
 * reports on: a queue's delay doesn't make a short path long), and only while reports come: once none has come for
 * SILENT_MS (and 4 round trips) since it last wrote, it writes unpaced, as before pacing, and starts afresh when they
 * come again. On a short path an association repairs a burst's losses in moments.
 *
 * In a hidden tab its timers come once a second, so its sends are woken by the neighbour's reports (which a hidden
 * receiver sends as frames come: network events aren't throttled) and its lanes' queues running low. What a wake may
 * write is then what the rate let through since the report before (at least BURST_MS of it): with both tabs hidden,
 * reports come as the frames of the last wake's burst do, a burst a round trip at a low rate, and a wake that could
 * write only BURST_MS of a round trip's rate would hold it there, under what playback needs. A burst stays under about
 * BURST_MS of what the path carries: the nearer the rate is to it, the more its frames spread, and the closer the
 * reports. Reports later than LATE_MS (and 2 round trips), as a hidden receiver's timer sends them (a peer from before
 * frame-driven reports), and a hidden sender writes unpaced (`late`), as it did before wake, and paces afresh from
 * starting once they come on time again. */

/** Mechanisms the bench compares on the same code (arms), on or off. */
export const tuning = {
	/** Pace what is written to a neighbour (Pacer); off, it writes as fast as its lanes' associations take it. */
	pace: true,
	/** A send waiting for the pacer is woken by the neighbour's reports and its lanes' queues running low too, not only
	 * by its timer, and may then write BURST_MS of the rate, so it paces on in a hidden tab; off, by its timer alone,
	 * and TIMER_BURST_MS, and a hidden tab doesn't pace (neighbour.ts). */
	wake: true
};
export const REPORT_MS = 50;
export const PACE_RTT_MS = 80;
const START_GAIN = 1.25, GROWING = 1.15, FLAT_ROUNDS = 2;
const CRUISE = 0.9, PROBE = 1.05, PROBE_MAX = 1.1, STEP = 1.05, DRAIN = 0.8, PROBE_EVERY_MS = 8000, SOON_MS = 2000, PHASE_MS = 1000;
const ALL = 0.97; // a probe of which this share arrived all arrived
const LIMITED = 0.9; // a span in which it wrote this share of what the rate let through was held back by the rate
const SHORT = 0.8; // a second held back by the rate that brought under this share of it: the path carries less
const FLOOR = 256 << 10; // B a round trip: the least rate
// What goes at once after a pause: this much of the rate (and two frames). A send waiting for it is woken by a timer, and
// by the neighbour's reports and its lanes' queues running low, which come on time in a hidden tab, where timers come
// once a second: so at least a report's worth, and a late wake-up can't burst more than that.
const BURST_MS = 60, TIMER_BURST_MS = 20;
const RATE_MS = 400; // what arrives is measured over at least this, and two round trips, while starting; then over
const SECOND_MS = 1000; // ... this
const SILENT_MS = 1500; // (a hidden receiver reports once a second)
const LATE_MS = 250;

export class Pacer {
	/** The path's round trip, ms: the least measured (Infinity until then). */
	rtt = Infinity;
	/** What arrives at the neighbour over all lanes, B/ms, over the latest span. */
	bw = 0;
	/** What the path carries, B/ms (0 while starting). */
	cap = 0;
	private last = -Infinity; // the latest report's time, on the neighbour's clock
	private totals: [number, number][] = []; // [its time, bytes it received over all lanes]
	private top = 0; // what arrived at most while starting
	// The span what arrives is judged over: when it began (on the neighbour's clock, and this peer's), what arrived
	// then, flat rounds while starting, the bytes written in it.
	private span = { at: -Infinity, mine: 0, bw: 0, flat: 0, wrote: 0 };
	// Cruising: since when, where in [cruise, probe, drain], the next probe, and when the last is judged (a round trip
	// after its second ends, when what it sent has arrived and been reported).
	private phase = { at: 0, k: 0, probe: PROBE, every: PROBE_EVERY_MS, judge: 0 };
	private heard = performance.now(); // when the latest report came (this peer's clock), how long after the one before ...
	private gap = 0;
	private behind = false; // ... and whether they come too late to pace a hidden tab by (late)
	private wrote = -Infinity; // ... and when it last wrote
	private tokens = 0;
	private filled = -Infinity;

	get starting(): boolean { return !this.cap; }
	/** The path's round trip as an ICE check measured it, ms. */
	rttSample(ms: number | undefined): void { if (ms !== undefined && ms > 0) this.rtt = Math.min(this.rtt, ms); }
	/** A report: by `at` on its clock the neighbour had received `n` bytes over all lanes. */
	got(n: number, at: number): void {
		if (at <= this.last) return; // an earlier report, overtaken on another lane
		const now = performance.now();
		this.gap = now - this.heard;
		if (this.silent(now)) this.restart(); // reports came back: as at first
		this.heard = now;
		this.last = at;
		this.measure(at, n);
	}
	/** Afresh from starting, its round trip kept: reports came back after a silence, or its tab is visible again. */
	restart(): void {
		this.bw = this.cap = this.top = this.tokens = 0;
		this.totals = [];
		this.span = { at: -Infinity, mine: 0, bw: 0, flat: 0, wrote: 0 };
		this.filled = -Infinity;
		this.heard = performance.now();
		this.wrote = -Infinity;
	}
	/** It has written since the latest report, and none has come for SILENT_MS and 4 round trips. */
	private silent(now: number): boolean {
		return this.wrote > this.heard && now - this.heard > Math.max(SILENT_MS, 4 * (Number.isFinite(this.rtt) ? this.rtt : 0));
	}
	/** In a hidden tab: whether reports come too late to pace by, so it writes unpaced. Late once it has written since the
	 * latest report and none came for LATE_MS and 2 round trips; on time again once the latest two came within that. */
	late(now = performance.now()): boolean {
		const limit = this.lateMs();
		if (this.behind) this.behind = !(now - this.heard <= limit && this.gap <= limit);
		else this.behind = this.wrote > this.heard && now - this.heard > limit;
		return this.behind;
	}
	private lateMs(): number { return Math.max(LATE_MS, 2 * (Number.isFinite(this.rtt) ? this.rtt : 0)); }
	/** Whether the path is long enough to pace. */
	get active(): boolean { return Number.isFinite(this.rtt) && this.rtt >= PACE_RTT_MS && !this.silent(performance.now()); }
	/** The rate frames may be written at, B/ms: Infinity on a short or unmeasured path. */
	rate(now = performance.now()): number {
		if (!this.active) return Infinity;
		if (this.starting) return START_GAIN * Math.max(this.bw, FLOOR / this.rtt);
		const p = this.phase;
		if (p.k === 0 && now - p.at >= p.every) { p.k = 1; p.at = now; }
		else if (p.k > 0 && now - p.at >= PHASE_MS) {
			p.k = (p.k + 1) % 3;
			p.at = now;
			if (p.k === 2) p.judge = now + this.rtt; // the probe's second has ended
		}
		return [CRUISE, p.probe, DRAIN][p.k] * this.cap;
	}
	/** Whether `bytes` may be written at `now`: 0 if so, else the ms until they may. `hidden`: its tab is, and its sends
	 * are woken by reports more than by timers. */
	take(now: number, bytes: number, hidden = false): number {
		const rate = this.rate(now);
		if (rate === Infinity) return 0;
		const burst = !tuning.wake ? TIMER_BURST_MS : hidden ? Math.max(BURST_MS, Math.min(this.gap, this.lateMs())) : BURST_MS;
		const cap = Math.max(rate * burst, 2 * bytes);
		this.tokens = Math.min(cap, this.tokens + rate * Math.max(0, now - this.filled));
		this.filled = now;
		if (this.tokens < bytes) return (bytes - this.tokens) / rate;
		this.tokens -= bytes;
		this.span.wrote += bytes;
		this.wrote = now;
		return 0;
	}

	/** What arrives, from the neighbour's reports on its own clock (their way here jitters). */
	private measure(at: number, total: number) {
		const rtt = Number.isFinite(this.rtt) ? this.rtt : 0, length = this.starting ? Math.max(RATE_MS, 2 * rtt) : SECOND_MS;
		this.totals.push([at, total]);
		while (this.totals.length > 2 && this.totals[1][0] <= at - length) this.totals.shift();
		const [t0, g0] = this.totals[0];
		if (at - t0 >= length) this.bw = (total - g0) / (at - t0);
		const s = this.span, mine = performance.now(), close = this.starting ? Math.max(RATE_MS, 2 * rtt) : SECOND_MS;
		const p = this.phase;
		if (!this.starting && p.judge && mine >= p.judge) { // what arrived over the second the probe's frames came in: did they all?
			p.judge = 0;
			const all = this.bw >= ALL * p.probe * this.cap;
			this.cap = Math.max(this.cap, this.bw);
			p.probe = all ? Math.min(PROBE_MAX, p.probe * STEP) : PROBE;
			p.every = all ? SOON_MS : PROBE_EVERY_MS;
		}
		// A span is as long as what arrives is measured over (a shorter one sees its own lag as growth slowing), on both
		// clocks: reports that came together say nothing of whether it wrote all the rate let through between them.
		if (!this.bw || at - s.at < close || mine - s.mine < close / 2) return;
		const held = s.wrote >= LIMITED * this.rate(mine) * (mine - s.mine); // it wrote all the rate let through
		if (this.starting) {
			this.top = Math.max(this.top, this.bw);
			if (held) s.flat = this.bw < GROWING * s.bw ? s.flat + 1 : 0;
			if (s.flat >= FLAT_ROUNDS) {
				this.cap = this.top;
				this.phase = { at: mine, k: 0, probe: PROBE, every: PROBE_EVERY_MS, judge: 0 };
			}
		} else {
			this.cap = Math.max(this.cap, this.bw);
			if (held && this.bw < SHORT * this.rate(mine)) this.cap = Math.max(this.bw, FLOOR / rtt);
		}
		s.at = at;
		s.mine = mine;
		s.bw = this.bw;
		s.wrote = 0;
	}
}
