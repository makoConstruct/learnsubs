import { describe, expect, it } from 'vitest';
import { Head } from './head';

const MIB = 1 << 20, SIZE = 100 * MIB, DURATION = 100; // 1 MiB a second on average

describe('the playhead in the film’s bytes', () => {
	it('is the average-bitrate estimate until the video reads after a jump, then follows that read', () => {
		const h = new Head();
		expect(h.byte(DURATION, SIZE)).toBeNull();
		h.move(40, 0);
		expect(h.byte(DURATION, SIZE)).toBe(40 * MIB);
		h.read(70 * MIB, 71 * MIB - 1, true, DURATION, SIZE); // where the video's bytes for 40 s really are
		expect(h.byte(DURATION, SIZE)).toBe(70 * MIB);
		h.move(42, 2000); // playing on: 2 s later, 2 s further
		expect(h.byte(DURATION, SIZE)).toBe(72 * MIB);
		expect(h.byte(DURATION, SIZE, 60)).toBe(90 * MIB);
	});

	it('takes a new anchor at a jump, from the first read that starts a request of its own', () => {
		const h = new Head();
		h.move(40, 0);
		h.read(70 * MIB, 71 * MIB - 1, true, DURATION, SIZE);
		h.move(10, 500); // a seek back
		expect(h.byte(DURATION, SIZE)).toBe(10 * MIB);
		h.read(71 * MIB, 72 * MIB - 1, false, DURATION, SIZE); // the old request reading on
		expect(h.byte(DURATION, SIZE)).toBe(10 * MIB);
		h.read(20 * MIB, 21 * MIB - 1, true, DURATION, SIZE);
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		h.move(80, 1000); // a seek on, further than playing could take it
		h.read(95 * MIB, 96 * MIB - 1, true, DURATION, SIZE);
		expect(h.byte(DURATION, SIZE)).toBe(95 * MIB);
		expect(h.byte(DURATION, SIZE, 200)).toBe(SIZE - 1); // within the film
	});

	// A VBR film: a 5 MiB header, then 10 s at 0.5 MiB/s, 10 s at 2 MiB/s, 80 s at 1 MiB/s ... to the end (100 s, 100 MiB).
	const index = [[0, 5 * MIB], [10, 10 * MIB], [20, 30 * MIB], [30, 40 * MIB]] as const;
	it('maps time to bytes through the film’s index, piecewise, and at the average bitrate past it', () => {
		const h = new Head();
		h.index = index;
		h.move(15, 0);
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		expect(h.byte(DURATION, SIZE, 0)).toBe(5 * MIB); // the header is before the first frame
		expect(h.byte(DURATION, SIZE, 5)).toBe(7.5 * MIB);
		expect(h.byte(DURATION, SIZE, 65)).toBe(70 * MIB); // from the last entry to the film's end
		expect(h.byte(DURATION, SIZE, 200)).toBe(SIZE - 1);
		// Spans of seconds are the bytes they take there, not seconds at the average bitrate.
		expect(h.bytes(DURATION, SIZE, 10)).toBe(15 * MIB); // 15 s to 25 s
		expect(h.bytes(DURATION, SIZE, 10, 0)).toBe(5 * MIB);
		expect(h.time(DURATION, SIZE, 25 * MIB)).toBe(17.5);
		expect(h.time(DURATION, SIZE, 0)).toBe(0); // the header: before the first frame
		expect(h.time(DURATION, SIZE, 70 * MIB)).toBe(65);
	});

	it('trusts the index while the video’s first read after a jump is between the keyframes around it', () => {
		const h = new Head();
		h.index = index;
		h.move(15, 0);
		h.read(10 * MIB, 11 * MIB - 1, true, DURATION, SIZE); // the keyframe before 15 s, where the index has it
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		h.move(25, 500);
		h.read(31 * MIB, 32 * MIB - 1, true, DURATION, SIZE); // between the keyframes at 20 s and 30 s: an index that is right needs no anchor
		expect(h.byte(DURATION, SIZE)).toBe(35 * MIB);
	});

	it('takes the anchor from a read outside those keyframes as an offset on the index: the index is wrong there', () => {
		const h = new Head();
		h.index = index;
		h.move(15, 0);
		h.read(36 * MIB, 37 * MIB - 1, true, DURATION, SIZE); // past the keyframe after 15 s (30 MiB): 16 MiB after where the index puts 15 s
		expect(h.byte(DURATION, SIZE)).toBe(36 * MIB);
		h.move(17, 2000);
		expect(h.byte(DURATION, SIZE)).toBe(40 * MIB);
		expect(h.bytes(DURATION, SIZE, 10)).toBe(13 * MIB); // the span doesn't move with the anchor: 17 s to 27 s
		expect(h.time(DURATION, SIZE, 40 * MIB)).toBe(17);
		h.move(5, 3000);
		h.read(MIB, 2 * MIB - 1, true, DURATION, SIZE); // before the first keyframe (5 MiB): outside too
		expect(h.byte(DURATION, SIZE)).toBe(MIB);
	});

	it('at the average bitrate without an index, spans and times too', () => {
		const h = new Head();
		h.move(40, 0);
		h.read(70 * MIB, 71 * MIB - 1, true, DURATION, SIZE);
		expect(h.bytes(DURATION, SIZE, 20)).toBe(20 * MIB);
		expect(h.time(DURATION, SIZE, 75 * MIB)).toBe(45);
		expect(new Head().bytes(DURATION, SIZE, 20)).toBeNull(); // no playhead
	});

	it('trusts the index for a read a little before the keyframe: the sound a demuxer reads first', () => {
		const h = new Head();
		h.index = index;
		h.move(15, 0);
		h.read(10 * MIB - 4096, 10 * MIB - 4096 + MIB - 1, true, DURATION, SIZE); // within a second (1 MiB) below the keyframe at 10 s
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		h.move(25, 500);
		h.read(28 * MIB, 29 * MIB - 1, true, DURATION, SIZE); // 2 MiB below the keyframe at 20 s: more than a second's worth, so the index is off
		expect(h.byte(DURATION, SIZE)).toBe(28 * MIB);
		h.index = [[0, 5 * MIB], [10, 10 * MIB], [10.2, 10.1 * MIB], [30, 40 * MIB]];
		h.move(11, 1000);
		h.read(10 * MIB - 4096, 10 * MIB - 4096 + MIB - 1, true, DURATION, SIZE); // below the keyframe at 10.2 s, and below the entry before it: off too
		expect(h.byte(DURATION, SIZE)).toBe(10 * MIB - 4096);
	});

	it('leaves out an index not on the video’s timeline', () => {
		const h = new Head();
		h.move(40, 0);
		for (const x of [[[10, 0], [40, 20 * MIB]], [[0, 0], [1e6, 20 * MIB]]] as const) {
			h.index = x; // starting 10 s in; ending far past the film's 100 s
			expect(h.indexed(DURATION, SIZE)).toBe(false);
			expect(h.byte(DURATION, SIZE)).toBe(40 * MIB);
		}
		h.index = [[1, 0], [104, 20 * MIB]];
		expect(h.indexed(DURATION, SIZE)).toBe(true);
	});

	it('leaves out an index that reaches past the film’s end: it isn’t this film’s', () => {
		const h = new Head();
		h.index = [[0, 0], [40, SIZE]];
		h.move(40, 0);
		expect(h.byte(DURATION, SIZE)).toBe(40 * MIB);
	});

	it('isn’t anchored by a read past the index’s last keyframe after a jump before it: Matroska’s Cues, read to seek; the read after is', () => {
		const h = new Head();
		h.index = Array.from({ length: 10 }, (_, k) => [k * 10, (k * 10 + 1) * MIB] as const); // a keyframe each 10 s, to 90 s at 91 MiB
		h.move(0, 0);
		h.read(0, MIB - 1, true, DURATION, SIZE);
		h.move(42, 500); // the join seek
		h.read(SIZE - MIB / 2, SIZE - 1, true, DURATION, SIZE); // the Cues, after the last cluster
		expect(h.byte(DURATION, SIZE)).toBe(43 * MIB);
		h.read(41 * MIB, 42 * MIB - 1, true, DURATION, SIZE); // the keyframe at 40 s: the index is right
		expect(h.byte(DURATION, SIZE)).toBe(43 * MIB);
		h.move(20, 1000);
		h.read(SIZE - MIB / 2, SIZE - 1, true, DURATION, SIZE);
		h.read(33 * MIB, 34 * MIB - 1, true, DURATION, SIZE); // past the keyframe after 20 s: the index is off here, and this read says so
		expect(h.byte(DURATION, SIZE)).toBe(33 * MIB);
		h.move(95, 2000); // past the last keyframe: a read past it is the video's, and anchors the head (the index is right) ...
		h.read(97 * MIB, 98 * MIB - 1, true, DURATION, SIZE);
		h.read(50 * MIB, 51 * MIB - 1, true, DURATION, SIZE); // ... so this one, far off, doesn't
		expect(h.byte(DURATION, SIZE)).toBe(95.5 * MIB);
	});

	it('takes a request reopened where the video’s last read ended for the stream going on, after a seek within what it holds too', () => {
		const h = new Head();
		h.move(40, 0);
		expect(h.read(70 * MIB, 71 * MIB - 1, true, DURATION, SIZE)).toBe(true);
		h.move(20, 500); // a seek back into what the player holds: it reads nothing for it
		expect(h.read(71 * MIB, 72 * MIB - 1, true, DURATION, SIZE)).toBe(false); // its read-ahead, reopened
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		expect(h.read(15 * MIB, 16 * MIB - 1, true, DURATION, SIZE)).toBe(true);
		expect(h.byte(DURATION, SIZE)).toBe(15 * MIB);
	});
});

describe('the bytes a keyframe is in, for a picture of the film where it isn’t playing', () => {
	const INDEX = [[0, MIB], [10, 5 * MIB], [20, 6 * MIB], [30, 40 * MIB]] as const;
	it('run from the index’s entry at or before half a second earlier to the second entry after the time’s, whatever the video has read', () => {
		const h = new Head();
		h.index = INDEX;
		expect(h.span(DURATION, SIZE, 15)).toEqual([5 * MIB, 40 * MIB]); // the entry at 10 s, to the one at 30 s
		expect(h.span(DURATION, SIZE, 10.4)).toEqual([MIB, 40 * MIB]); // within half a second of an entry: from the one before
		expect(h.span(DURATION, SIZE, 0)).toEqual([MIB, 6 * MIB]);
		expect(h.span(DURATION, SIZE, 25)).toEqual([6 * MIB, SIZE]); // no second entry after: to the film's end
		expect(h.span(DURATION, SIZE, 99)).toEqual([40 * MIB, SIZE]);
		h.move(15, 0);
		h.read(80 * MIB, 81 * MIB - 1, true, DURATION, SIZE); // an anchor far from the index moves the head, not this
		expect(h.span(DURATION, SIZE, 15)).toEqual([5 * MIB, 40 * MIB]);
	});
	it('are unknown without an index, or with one that isn’t this film’s', () => {
		const h = new Head();
		expect(h.span(DURATION, SIZE, 25)).toBeNull();
		h.index = [[0, 0], [40, SIZE]]; // past the film's end
		expect(h.span(DURATION, SIZE, 25)).toBeNull();
	});
});
