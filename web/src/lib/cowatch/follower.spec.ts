import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JOIN_LEAD } from '../../../convex/cowatchRules';
import { CATCH_UP, Follower, type FollowedRoom, type FollowedVideo, type FollowHost } from './follower';

/** A video that plays when it has data: time moves by `run`, seeks land at once, and every change says so as a
 * `<video>` does. `data`: the seconds of film it holds, from 0 (Infinity: all of it). */
class FakeVideo implements FollowedVideo {
	private at = 0;
	private listeners = new Map<string, Set<() => void>>();
	private frameCallbacks = new Map<number, () => void>();
	duration = 600; paused = true; ended = false; seeking = false; error: unknown = null; rate = 1;
	data = Infinity; metadata = true;
	refuses = false; // the browser won't autoplay
	drawing = true; // frames are presented while it plays
	withFrames = false;
	requestVideoFrameCallback?: (f: () => void) => number;
	cancelVideoFrameCallback?: (handle: number) => void;
	constructor(o: Partial<Pick<FakeVideo, 'data' | 'metadata' | 'withFrames'>> = {}) {
		Object.assign(this, o);
		if (this.withFrames) {
			let n = 0;
			this.requestVideoFrameCallback = (f) => { this.frameCallbacks.set(++n, f); return n; };
			this.cancelVideoFrameCallback = (handle) => { this.frameCallbacks.delete(handle); };
		}
	}
	get currentTime() { return this.at; }
	set currentTime(t: number) { this.at = t; this.emit('seeking'); this.emit('seeked'); }
	get playbackRate() { return this.rate; }
	set playbackRate(r: number) { this.rate = r; this.emit('ratechange'); }
	get readyState() { return !this.metadata ? 0 : this.data >= Math.min(this.duration, this.at + 1) ? 4 : 2; }
	get buffered() {
		const end = Math.min(this.data, this.duration), has = this.metadata && end > 0;
		return { length: has ? 1 : 0, start: () => 0, end: () => end };
	}
	play() {
		if (this.refuses) return Promise.reject(Object.assign(new Error('no gesture'), { name: 'NotAllowedError' }));
		if (this.paused) { this.paused = false; this.emit('play'); }
		return Promise.resolve();
	}
	pause() { if (!this.paused) { this.paused = true; this.emit('pause'); } }
	addEventListener(type: string, f: () => void) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(f); }
	removeEventListener(type: string, f: () => void) { this.listeners.get(type)?.delete(f); }
	emit(type: string) { for (const f of [...(this.listeners.get(type) ?? [])]) f(); }
	listening() { return [...this.listeners.values()].reduce((n, s) => n + s.size, 0); }
	/** `seconds` of wall time pass. `stuck`: it has the data and doesn't move (a decoder gone wrong). */
	run(seconds: number, stuck = false) {
		if (this.paused || stuck) return;
		const to = Math.min(this.at + seconds * this.rate, this.data, this.duration);
		if (to > this.at) { this.at = to; this.emit('timeupdate'); }
		if (this.drawing) for (const [n, f] of [...this.frameCallbacks]) { this.frameCallbacks.delete(n); f(); }
	}
	/** The viewer's own seek, on the player's controls. */
	scrub(t: number) { this.currentTime = t; }
}

type Told = { at: number; buffering: boolean; starved: boolean };
function setup(video = new FakeVideo(), room: FollowedRoom | null = { paused: false, pos: 100, at: Date.now(), rate: 1, epoch: 1 }) {
	const state = { room, source: false, held: false, recovering: false, visible: true, cues: true, covers: true, received: 0 };
	const inputs: string[] = [], joining: boolean[] = [], whys: string[] = [], stuck: string[] = [], gestures: boolean[] = [], told: Told[] = [], durations: number[] = [];
	let followed = 0;
	const host: FollowHost<FakeVideo> = {
		room: () => state.room, now: () => Date.now(), source: () => state.source, held: () => state.held,
		recovering: () => state.recovering, visible: () => state.visible,
		swarm: () => ({ covers: () => state.covers, holdsCues: () => state.cues, received: () => state.received, duration: (s) => { durations.push(s); },
			playhead: (at, buffering, starved) => { told.push({ at, buffering, starved }); } }),
		input: (kind) => { inputs.push(kind); }, followed: () => { followed++; }, joiningChanged: (j, why) => { joining.push(j); if (j) whys.push(why); },
		gesture: (needed) => { gestures.push(needed); }, stuck: (message) => { stuck.push(message); }
	};
	const follower = new Follower(host);
	const unbind = follower.bind(video);
	/** Time passes, the video playing as it can and the follower's tick running. */
	const pass = async (seconds: number, stuckVideo = false) => {
		for (let t = 0; t < seconds * 1000; t += 50) {
			video.run(0.05, stuckVideo);
			await vi.advanceTimersByTimeAsync(50);
		}
	};
	const roomAt = () => (state.room!.paused ? state.room!.pos : state.room!.pos + (Date.now() - state.room!.at) / 1000);
	return { follower, video, state, host, unbind, pass, roomAt, inputs, joining, whys, stuck, gestures, told, durations, followed: () => followed };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); });

describe('a video following a playing room', () => {
	it('aims a little ahead, waits there, and comes in when the room gets there', async () => {
		const s = setup();
		expect(s.follower.joining).toBe(true);
		expect(s.video.currentTime).toBeCloseTo(100 + JOIN_LEAD, 1);
		expect(s.video.paused).toBe(true);
		await s.pass(JOIN_LEAD - 0.5);
		expect(s.follower.joining).toBe(true);
		await s.pass(1);
		expect(s.follower.joining).toBe(false);
		expect(s.video.paused).toBe(false);
		expect(Math.abs(s.video.currentTime - s.roomAt())).toBeLessThan(0.3);
		expect(s.joining).toEqual([true, false]);
		expect(s.whys).toEqual(['room']); // why it came in: the room was somewhere it wasn't
		expect(s.inputs).toEqual([]); // its own seeks and its own play aren't the viewer's
		expect(s.followed()).toBeGreaterThan(0);
	});

	it('waits to seek until the swarm holds what the first seek reads, buffering where it aims meanwhile', async () => {
		// with no room yet, so the first step is made once the swarm is known not to hold them
		const waiting = new FakeVideo(), w = setup(waiting, null);
		w.state.cues = false;
		w.state.room = { paused: false, pos: 100, at: Date.now(), rate: 1, epoch: 1 };
		await w.pass(0.5);
		expect(waiting.currentTime).toBe(0);
		expect(w.follower.joining).toBe(true);
		expect(w.told.at(-1)).toMatchObject({ buffering: true });
		expect(w.told.at(-1)!.at).toBeGreaterThan(100); // where it will seek to, not where the video is
		w.state.cues = true;
		await w.pass(0.5);
		expect(waiting.currentTime).toBeGreaterThan(100);
	});

	it('comes in again at the room when it has fallen behind by the catch-up distance', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		expect(s.follower.joining).toBe(false);
		s.video.data = s.video.currentTime + 0.2; // its link stops: it plays out what it has and waits
		s.state.covers = false;
		await s.pass(CATCH_UP - 1);
		expect(s.follower.joining).toBe(false);
		await s.pass(1.5);
		expect(s.follower.joining).toBe(true);
		expect(s.whys).toEqual(['room', 'behind']);
		s.video.data = Infinity; s.state.covers = true;
		await s.pass(JOIN_LEAD * 4 + 4);
		expect(s.follower.joining).toBe(false);
		expect(s.follower.lag()).toBeLessThan(0.5);
		expect(s.inputs).toEqual([]);
	});

	it('says what it came in for when it is in: a seek by the room while it catches up makes it the room\'s', async () => {
		const s = setup();
		const came: string[] = [];
		const told = s.host.joiningChanged;
		s.host.joiningChanged = (joining, why) => { told(joining, why); if (!joining) came.push(why); };
		await s.pass(JOIN_LEAD + 1);
		const starve = (yes: boolean) => { s.video.data = yes ? s.video.currentTime + 0.2 : Infinity; s.state.covers = !yes; };
		starve(true);
		await s.pass(CATCH_UP + 0.5);
		expect(s.whys.at(-1)).toBe('behind');
		starve(false);
		await s.pass(JOIN_LEAD * 4 + 4);
		expect(came).toEqual(['room', 'behind']);
		starve(true);
		await s.pass(CATCH_UP + 0.5);
		expect(s.follower.joining).toBe(true);
		const before = s.whys.length;
		s.state.room = { paused: false, pos: 300, at: Date.now(), rate: 1, epoch: 2 }; // someone seeks meanwhile
		await s.pass(0.5);
		expect(s.whys.slice(before)).toEqual(['room']); // told at once, still joining: from here it is the room's doing
		expect(s.follower.joining).toBe(true);
		starve(false);
		await s.pass(JOIN_LEAD * 4 + 4);
		expect(came).toEqual(['room', 'behind', 'room']);
		expect(s.whys.slice(before)).toEqual(['room']); // and only once
	});

	it('comes back in within seconds of its path returning after a long outage, not when the room reaches where it aimed in the dark', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		// the path dies: the video runs out, nothing more arrives, and each aim it takes is missed
		s.video.data = s.video.currentTime + 0.2; s.state.covers = false;
		await s.pass(45);
		expect(s.follower.joining).toBe(true);
		expect(s.video.currentTime - s.roomAt()).toBeGreaterThan(8); // aiming far ahead by now
		// it returns: bytes arrive, and the film is there again
		s.video.data = Infinity; s.state.covers = true;
		const back = Date.now();
		for (let k = 0; k < 40 && s.follower.joining; k++) { s.state.received += 100_000; await s.pass(0.25); }
		expect(s.follower.joining).toBe(false);
		expect((Date.now() - back) / 1000).toBeLessThan(3 * JOIN_LEAD);
		expect(s.follower.lag()).toBeLessThan(0.5);
	});

	it('takes the room\'s speed without that being the viewer\'s change', async () => {
		const s = setup(new FakeVideo(), { paused: false, pos: 100, at: Date.now(), rate: 1.5, epoch: 1 });
		await s.pass(0.5);
		expect(s.video.playbackRate).toBe(1.5);
		expect(s.inputs).toEqual([]);
		s.video.playbackRate = 2; // the viewer's
		expect(s.inputs).toEqual(['rate']);
	});

	it('joins again when someone seeks, and stays where its own seek put it', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		s.state.room = { paused: false, pos: 300, at: Date.now(), rate: 1, epoch: 2 };
		await s.pass(0.5);
		expect(s.follower.joining).toBe(true);
		expect(s.whys).toEqual(['room', 'room']);
		expect(s.video.currentTime).toBeGreaterThan(300);
		await s.pass(JOIN_LEAD * 3);
		expect(s.follower.joining).toBe(false);
		// its own: the session publishes the seek with this epoch, and the video is already there
		s.video.scrub(400);
		expect(s.inputs).toEqual(['seek']);
		s.follower.sought(3);
		s.state.room = { paused: false, pos: 400, at: Date.now(), rate: 1, epoch: 3 };
		await s.pass(1);
		expect(s.follower.joining).toBe(false);
		expect(Math.abs(s.video.currentTime - s.roomAt())).toBeLessThan(0.3);
	});

	it('undoes a change the viewer may not make', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		s.video.scrub(500);
		s.follower.reconcile(true); // the session refused it
		expect(s.follower.joining).toBe(true);
		expect(s.whys.at(-1)).toBe('refused');
		await s.pass(JOIN_LEAD * 3);
		expect(Math.abs(s.video.currentTime - s.roomAt())).toBeLessThan(0.3);
		s.video.pause(); // and a pause
		expect(s.inputs.at(-1)).toBe('pause');
		s.follower.reconcile(true);
		expect(s.video.paused).toBe(false);
	});
});

describe('a video following a paused room', () => {
	const paused = (pos: number): FollowedRoom => ({ paused: true, pos, at: Date.now(), rate: 1, epoch: 1 });

	it('goes to the pause point and waits, buffering to start until it holds enough', async () => {
		const s = setup(new FakeVideo(), paused(50));
		s.state.covers = false;
		await s.pass(0.5);
		expect(s.video.currentTime).toBe(50);
		expect(s.video.paused).toBe(true);
		expect(s.follower.joining).toBe(false);
		expect(s.told.at(-1)).toEqual({ at: 50, buffering: true, starved: false });
		s.state.covers = true;
		await s.pass(0.5);
		expect(s.told.at(-1)).toEqual({ at: 50, buffering: false, starved: false });
	});

	it('starts with the room, and stops at the pause point exactly when the room pauses ahead of it', async () => {
		const s = setup(new FakeVideo(), paused(50));
		await s.pass(0.5);
		s.state.room = { paused: false, pos: 50, at: Date.now() + 250, rate: 1, epoch: 1 }; // a play, scheduled
		await s.pass(0.1);
		expect(s.video.paused).toBe(true); // not before its time
		await s.pass(1);
		expect(s.video.paused).toBe(false);
		s.state.room = paused(s.video.currentTime + 0.4);
		const stop = s.state.room.pos;
		await s.pass(1);
		expect(s.video.paused).toBe(true);
		expect(s.video.currentTime).toBeCloseTo(stop, 2); // a seek under a hundredth of a second isn't made
		expect(s.inputs).toEqual([]);
	});
});

describe('a video that should play and doesn\'t', () => {
	it('is reported and comes in again when it stops with the film\'s next seconds here', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		await s.pass(2.5, true); // under the catch-up distance, and not moving
		expect(s.stuck).toEqual([]);
		s.state.room = { ...s.state.room!, pos: s.video.currentTime, at: Date.now() - 100 }; // the room is where it is, so it isn't behind
		await s.pass(4.5, true);
		expect(s.stuck).toContain('video stuck with its data here');
		expect(s.whys.at(-1)).toBe('stuck');
	});

	it('at the room\'s speed, is found stuck as it falls behind, before the stall\'s own wait is over: a restart, not a catch-up', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		const joins = s.whys.length;
		await s.pass(CATCH_UP + 0.5, true); // it has every second of the film and doesn't move
		expect(s.stuck).toEqual(['video stuck with its data here']);
		expect(s.whys.slice(joins)).toEqual(['stuck']);
		await s.pass(JOIN_LEAD * 4 + 4);
		expect(s.follower.joining).toBe(false);
		expect(s.stuck.filter((m) => m === 'video stuck with its data here').length).toBe(1);
	});

	it('is only behind, not stuck, when it stopped for want of data', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		const joins = s.whys.length;
		s.state.covers = false; // the swarm doesn't hold the film's next seconds
		s.video.data = s.video.currentTime + 0.2;
		await s.pass(CATCH_UP + 1);
		expect(s.whys.slice(joins)).toEqual(['behind']);
		expect(s.stuck).toEqual([]);
	});

	it('has its picture set going again by a seek where it is, when frames stop while it plays', async () => {
		const video = new FakeVideo({ withFrames: true });
		const s = setup(video);
		await s.pass(JOIN_LEAD + 1);
		const seeks: number[] = [];
		video.addEventListener('seeking', () => seeks.push(video.currentTime));
		video.drawing = false;
		await s.pass(4.5);
		expect(s.stuck).toEqual(['picture frozen while the video plays']);
		expect(seeks.length).toBe(1);
		expect(s.inputs).toEqual([]); // that seek is its own
		// not in a tab nobody sees: browsers stop presenting frames there
		s.state.visible = false;
		await s.pass(6);
		expect(s.stuck.length).toBe(1);
	});

	it('asks for a gesture when the browser won\'t start it, and starts once it is given', async () => {
		const video = new FakeVideo();
		video.refuses = true;
		const s = setup(video);
		await s.pass(JOIN_LEAD + 1);
		expect(s.gestures.at(-1)).toBe(true);
		expect(video.paused).toBe(true);
		video.refuses = false;
		s.follower.reconcile();
		await s.pass(0.1);
		expect(video.paused).toBe(false);
		expect(s.gestures.at(-1)).toBe(false);
	});
});

describe('when the video is left alone', () => {
	it('is, before it knows the film, while the session signs this peer\'s own command, and while the player restores it', async () => {
		const video = new FakeVideo({ metadata: false });
		const s = setup(video);
		await s.pass(1);
		expect(video.currentTime).toBe(0);
		video.metadata = true;
		video.emit('loadedmetadata');
		expect(s.durations).toEqual([600]);
		s.state.held = true;
		await s.pass(1);
		expect(video.currentTime).toBe(0);
		s.state.held = false;
		s.state.recovering = true;
		await s.pass(1);
		expect(video.currentTime).toBe(0);
		s.state.recovering = false;
		await s.pass(0.5);
		expect(video.currentTime).toBeGreaterThan(100);
	});

	it('is, with no room or no film on', async () => {
		const s = setup(new FakeVideo(), null);
		await s.pass(1);
		expect(s.video.currentTime).toBe(0);
		expect(s.followed()).toBe(0);
	});

	it('is, once it is let go: no tick, no listeners', async () => {
		const s = setup();
		await s.pass(JOIN_LEAD + 1);
		s.unbind();
		expect(s.video.listening()).toBe(0);
		expect(s.follower.video).toBeNull();
		const at = s.video.currentTime;
		s.video.pause();
		s.state.room = { paused: false, pos: 300, at: Date.now(), rate: 1, epoch: 9 };
		await s.pass(1);
		expect(s.video.currentTime).toBe(at);
		expect(s.inputs).toEqual([]);
	});

	it('the source of the film aims where the room is, with no lead', async () => {
		const s = setup(new FakeVideo(), null);
		s.state.source = true;
		s.state.room = { paused: false, pos: 100, at: Date.now(), rate: 1, epoch: 1 };
		s.follower.startJoin();
		expect(s.video.currentTime).toBeCloseTo(100, 1);
	});
});
