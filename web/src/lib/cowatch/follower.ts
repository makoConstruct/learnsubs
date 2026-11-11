import { follow, JOIN_BUFFER, lag, position, type Playback } from '../../../convex/cowatchRules';
import { Aim } from './aim';
import { Stall } from './stall';

/** A video that follows a room's playback (cowatchRules.ts): it comes in at the room's position (Aim), plays and
 * pauses with it, comes in again when it has fallen behind or stopped, and tells its host what the viewer does on the
 * player, apart from what it did to the video itself. No session, no Svelte: the session is its host (session.svelte.ts)
 * with a `<video>`, and the bench (scripts/cowatch-bench.ts) another, with a video it simulates, so what the bench
 * measures is what a viewer's page does. */

export const CATCH_UP = 3; // s: a peer this far behind a playing room comes in again at its position
// ms: a video this long still, with the film's next seconds here, as it falls CATCH_UP behind is stuck, not starved. At
// the room's speed it is that far behind before the stall's own wait (stall.ts) is over.
const STUCK_BEHIND = 2000;
const HAVE_METADATA = 1, HAVE_FUTURE_DATA = 3;

/** What it uses of a video: an HTMLVideoElement is one. */
export interface FollowedVideo {
	currentTime: number;
	playbackRate: number;
	readonly duration: number;
	readonly paused: boolean;
	readonly ended: boolean;
	readonly seeking: boolean;
	readonly readyState: number;
	readonly error: unknown;
	readonly buffered: { readonly length: number; start(i: number): number; end(i: number): number };
	play(): Promise<void>;
	pause(): void;
	addEventListener(type: string, f: () => void): void;
	removeEventListener(type: string, f: () => void): void;
	requestVideoFrameCallback?(f: () => void): number;
	cancelVideoFrameCallback?(handle: number): void;
}
/** Why a video comes in at the room's position: the `room` is somewhere it wasn't (it arrived, the room seeked, another
 * film went on), it fell `behind` by CATCH_UP, it was `stuck` with its data here, or the viewer's own change was
 * `refused`. The first is the room's doing and everyone's; the others are this viewer's interruption. */
export type JoinReason = 'room' | 'behind' | 'stuck' | 'refused';
/** The room's playback, and the time of the seek or film change it follows from: a new one is joined afresh. */
export type FollowedRoom = Playback & { epoch: number };
/** What it asks the film's swarm, and tells it. */
export interface FollowSwarm {
	/** Whether it holds `seconds` of film from `at`. */
	covers(at: number, seconds: number): boolean;
	/** Whether the video may seek (it holds a Matroska film's Cues, which the first seek reads). */
	holdsCues(): boolean;
	/** Where the video is, whether it buffers to start, and whether it is starved. */
	playhead(at: number, buffering: boolean, starved: boolean): void;
	duration(seconds: number): void;
	/** The film's bytes it has received so far, never less than before: a join tells a dead path from a slow one by
	 * whether it moves (aim.ts). */
	received?(): number;
}
export interface FollowHost<V extends FollowedVideo = FollowedVideo> {
	/** The room's playback now; null while there is no room or no film on. */
	room(): FollowedRoom | null;
	/** The room's clock, ms. */
	now(): number;
	swarm(): FollowSwarm | null;
	/** Whether this peer is the film's source: it has the whole film, and aims with no lead. */
	source(): boolean;
	/** Whether the video is to be left as it is: this peer's own command is on its way to the room. */
	held(): boolean;
	/** Whether the player is restoring the video itself (media-recovery.ts): nobody's doing. */
	recovering(video: V): boolean;
	/** Whether anyone can see the picture: a hidden tab is presented no frames. */
	visible(): boolean;
	/** A play, pause, seek or speed change made on the player, by the viewer. */
	input(kind: 'play' | 'pause' | 'seek' | 'rate'): void;
	/** The video was brought in line with the room. */
	followed(): void;
	/** `why`: what it comes in for, or came in for. Told again, still joining, when the room moves during a join that
	 * was this viewer's own: from there it is the room's. */
	joiningChanged(joining: boolean, why: JoinReason): void;
	/** The browser refused to start the video without a gesture (true), or started it (false). */
	gesture(needed: boolean): void;
	/** A video stuck with its data here, or a frozen picture, for the log. */
	stuck(message: string, video: V): void;
}

export class Follower<V extends FollowedVideo = FollowedVideo> {
	video: V | null = null;
	/** Coming in at the room's position: not yet playing with it. */
	joining = false;
	/** Frames presented since the video was bound (NaN where the browser doesn't say). */
	frames = 0;
	/** The video's last events about its data, with when (performance.now()), for the log of a stuck video. */
	events: [string, number][] = [];
	private ours = { play: false, pause: false, seekTo: NaN, rate: NaN };
	private epoch = -1; // the room epoch this peer last joined in: its own seek's, it stays where it seeked
	private aim = new Aim(); // where a join aims, and when it seeks there
	private stopTimer: ReturnType<typeof setTimeout> | undefined;
	private stall = new Stall();
	// The picture, by frames presented (requestVideoFrameCallback): WebKit on iOS can stop drawing them while the sound
	// plays on, its time moving, until it seeks.
	private frozen = new Stall();

	constructor(private host: FollowHost<V>) {}

	/** Make `video` follow the room. Returns the cleanup. */
	bind(video: V): () => void {
		this.video = video;
		const v = video, o = this.ours;
		const on = (type: string, f: () => void) => { v.addEventListener(type, f); return () => v.removeEventListener(type, f); };
		const offs = [
			on('play', () => { if (o.play) o.play = false; else this.host.input('play'); }),
			on('pause', () => { if (o.pause) o.pause = false; else if (!v.ended) this.host.input('pause'); }),
			on('seeking', () => { if (Math.abs(v.currentTime - o.seekTo) < 0.01) o.seekTo = NaN; else this.host.input('seek'); }),
			on('ratechange', () => { if (v.playbackRate !== o.rate) this.host.input('rate'); }),
			on('loadedmetadata', () => this.timed()),
			...['stalled', 'suspend', 'abort', 'error', 'emptied', 'waiting', 'playing', 'seeked'].map((type) => on(type, () => { this.events = [...this.events, [type, performance.now()] as [string, number]].slice(-12); })),
			...['timeupdate', 'seeking', 'seeked', 'playing', 'pause', 'waiting', 'canplay'].map((type) => on(type, () => this.tell()))
		];
		let frame = 0;
		const counted = typeof v.requestVideoFrameCallback === 'function';
		const count = () => { this.frames++; frame = v.requestVideoFrameCallback!(count); };
		if (counted) frame = v.requestVideoFrameCallback!(count);
		this.frames = counted ? 0 : NaN;
		this.timed();
		this.startJoin();
		const tick = setInterval(() => this.reconcile(), 250);
		return () => {
			offs.forEach((f) => f());
			clearInterval(tick);
			if (counted) v.cancelVideoFrameCallback?.(frame);
			clearTimeout(this.stopTimer);
			if (this.video === v) this.video = null;
		};
	}

	private why: JoinReason = 'room';
	private setJoining(joining: boolean) {
		if (this.joining === joining) return;
		this.joining = joining;
		this.host.joiningChanged(joining, this.why);
	}

	/** Where the video is, whether it buffers to start, and whether it is starved (it should play, and has no data to
	 * go on with; or it seeks, whatever the room does: mediabunny's reads for a seek join its read-ahead's request, so
	 * they aren't a request's first, which goes first anyway), for the swarm's windows ahead of it and what is extra
	 * critical. */
	tell(): void {
		const v = this.video, r = this.host.room(), swarm = this.host.swarm();
		if (!v) return;
		// Buffering to start: joining, or in a paused room without what it takes to start. Someone is about to press play.
		// Joining, the playhead is where it waits to seek to, if it waits (Aim).
		const at = this.joining ? this.aim.waiting ?? v.currentTime : v.currentTime;
		const waiting = !!r && r.paused && !swarm?.covers(at, Math.min(JOIN_BUFFER, (v.duration || Infinity) - at - 0.1));
		swarm?.playhead(at, this.joining || waiting, v.seeking || (!this.joining && !!r && !r.paused && !v.ended && v.readyState < HAVE_FUTURE_DATA));
	}
	/** The film's duration, for the swarm's windows ahead of the video, once the video knows it. */
	private timed() {
		const v = this.video;
		if (v && v.readyState >= HAVE_METADATA && Number.isFinite(v.duration)) this.host.swarm()?.duration(v.duration);
	}

	/** Come in at the room's position: aim a little ahead, start when the room gets there. Also how a peer that fell
	 * behind catches up. */
	startJoin(why: JoinReason = 'room'): void {
		// One it is already in keeps its reason, unless the room moves meanwhile: then it is the room's from there on,
		// and the host is told again.
		const retold = this.joining && why === 'room' && this.why !== 'room';
		if (!this.joining || why === 'room') this.why = why;
		if (retold) this.host.joiningChanged(true, why);
		this.setJoining(true);
		this.tell();
		this.aim.reset();
		if (this.host.source()) this.aim.lead = 0;
		this.reconcile();
	}

	/** The viewer's own seek is the room's, from `epoch` on: the video stays where they put it. */
	sought(epoch: number): void {
		this.epoch = epoch;
		this.setJoining(false);
	}

	/** Seconds the video is behind the room (0 while it comes in, or with no room). */
	lag(): number {
		const v = this.video, r = this.host.room();
		return !v || !r || this.joining ? 0 : lag(r, this.host.now(), v.currentTime, v.duration || Infinity);
	}

	private seekTo(t: number) {
		const v = this.video!;
		if (Math.abs(v.currentTime - t) < 0.01) return;
		this.ours.seekTo = t;
		v.currentTime = t;
	}
	private setPlaying(play: boolean) {
		const v = this.video!, o = this.ours;
		if (play && v.paused && !v.ended) {
			o.play = true;
			v.play().then(() => this.host.gesture(false), (e: DOMException) => {
				o.play = false;
				if (e.name === 'NotAllowedError') this.host.gesture(true);
			});
		} else if (!play && !v.paused) {
			o.pause = true;
			v.pause();
		}
	}
	/** Seconds buffered from `t` on. */
	bufferedFrom(t: number): number {
		const b = this.video!.buffered;
		for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.1 && b.end(i) >= t) return b.end(i) - t;
		return 0;
	}

	/** Bring the video in line with the room. `refused`: undo an input this peer may not make. */
	reconcile(refused = false): void {
		const v = this.video, r = this.host.room(), swarm = this.host.swarm();
		if (!v || !r || this.host.held() || v.readyState < HAVE_METADATA || v.error || this.host.recovering(v)) return;
		const now = this.host.now(), dur = v.duration || Infinity;
		if (v.playbackRate !== r.rate) { this.ours.rate = r.rate; v.playbackRate = r.rate; }
		if (r.epoch !== this.epoch) {
			this.epoch = r.epoch;
			return this.startJoin();
		}
		if (refused && !this.joining && Math.abs(v.currentTime - position(r, now)) > 0.5) return this.startJoin('refused');
		if (this.joining) {
			// The video seeks where it aims once the swarm holds a Matroska film's Cues (the first seek reads them, and a seek
			// meanwhile would cut that short), the swarm buffering there while it waits (tell). A seek of its own, given
			// control, isn't held back.
			const waited = this.aim.waiting;
			const step = this.aim.step(r, now, dur, swarm?.holdsCues() ?? true, (at) => this.bufferedFrom(at) > 0 && v.readyState >= HAVE_FUTURE_DATA, swarm?.received?.());
			if (step.seek !== undefined) this.seekTo(step.seek);
			if (this.aim.waiting !== waited) this.tell();
			if (step.in) {
				this.setJoining(false);
				this.tell();
				if (!r.paused) this.seekTo(Math.min(position(r, now), dur));
			} else {
				this.setPlaying(false);
				return this.done();
			}
		}
		// Fallen behind a playing room: catch up. Behind a pause point it plays on up to it (follow). One that fell behind
		// standing still with its data here is stuck: the same remedy, and it is said.
		if (!r.paused && lag(r, now, v.currentTime, dur) >= CATCH_UP)
			return this.stall.still(v.currentTime, performance.now()) >= STUCK_BEHIND ? this.restart(v) : this.startJoin('behind');
		const f = follow(r, now, v.currentTime);
		this.setPlaying(f.play);
		// Stopped with the film's next seconds held here, so not for want of them: catching up gets it going.
		const moving = f.play && !r.paused && r.rate > 0 && !v.paused && !v.seeking && !v.ended && !!swarm?.covers(v.currentTime, Math.min(JOIN_BUFFER, dur - v.currentTime - 0.1));
		if (this.stall.stuck(v.currentTime, moving, performance.now())) return this.restart(v);
		if (!Number.isNaN(this.frames) && this.frozen.stuck(this.frames, moving && this.host.visible(), performance.now())) {
			this.host.stuck('picture frozen while the video plays', v);
			this.ours.seekTo = v.currentTime;
			v.currentTime = v.currentTime; // a seek where it is sets the picture going again
		}
		clearTimeout(this.stopTimer);
		if (f.stopAt !== undefined) {
			// Stop at the pause point exactly, not at the next tick.
			const stopAt = f.stopAt;
			this.stopTimer = setTimeout(() => {
				const s = this.host.room();
				if (this.video === v && !v.error && !this.host.recovering(v) && s?.paused && s.pos === stopAt) { this.setPlaying(false); this.seekTo(stopAt); }
			}, Math.max(0, ((stopAt - v.currentTime) / r.rate) * 1000));
		}
		this.done();
	}

	/** A video stuck with its data here: said, now and five seconds on, and it comes in again, which gets it going. */
	private restart(v: V) {
		this.host.stuck('video stuck with its data here', v);
		setTimeout(() => { if (this.video === v) this.host.stuck('5 s after catching up', v); }, 5000);
		this.startJoin('stuck');
	}

	/** After each step: the swarm knows where the video is, then the host does what it does with that. */
	private done() {
		this.tell();
		this.host.followed();
	}
}
