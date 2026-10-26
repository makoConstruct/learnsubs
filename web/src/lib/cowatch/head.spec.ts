import { describe, expect, it } from 'vitest';
import { Head } from './head';

const MIB = 1 << 20, SIZE = 100 * MIB, DURATION = 100; // 1 MiB a second on average

describe('the playhead in the film’s bytes', () => {
	it('is the average-bitrate estimate until the video reads after a jump, then follows that read', () => {
		const h = new Head();
		expect(h.byte(DURATION, SIZE)).toBeNull();
		h.move(40, 0);
		expect(h.byte(DURATION, SIZE)).toBe(40 * MIB);
		h.read(70 * MIB, 71 * MIB - 1); // where the video's bytes for 40 s really are
		expect(h.byte(DURATION, SIZE)).toBe(70 * MIB);
		h.move(42, 2000); // playing on: 2 s later, 2 s further
		expect(h.byte(DURATION, SIZE)).toBe(72 * MIB);
		expect(h.byte(DURATION, SIZE, 60)).toBe(90 * MIB);
	});

	it('takes a new anchor at a jump, from the first read that starts a request of its own', () => {
		const h = new Head();
		h.move(40, 0);
		h.read(70 * MIB, 71 * MIB - 1);
		h.move(10, 500); // a seek back
		expect(h.byte(DURATION, SIZE)).toBe(10 * MIB);
		h.read(71 * MIB, 72 * MIB - 1); // the old request reading on
		expect(h.byte(DURATION, SIZE)).toBe(10 * MIB);
		h.read(20 * MIB, 21 * MIB - 1);
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		h.move(80, 1000); // a seek on, further than playing could take it
		h.read(95 * MIB, 96 * MIB - 1);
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
		h.read(10 * MIB, 11 * MIB - 1); // the keyframe before 15 s, where the index has it
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		h.move(25, 500);
		h.read(31 * MIB, 32 * MIB - 1); // between the keyframes at 20 s and 30 s: an index that is right needs no anchor
		expect(h.byte(DURATION, SIZE)).toBe(35 * MIB);
	});

	it('takes the anchor from a read outside those keyframes as an offset on the index: the index is wrong there', () => {
		const h = new Head();
		h.index = index;
		h.move(15, 0);
		h.read(36 * MIB, 37 * MIB - 1); // past the keyframe after 15 s (30 MiB): 16 MiB after where the index puts 15 s
		expect(h.byte(DURATION, SIZE)).toBe(36 * MIB);
		h.move(17, 2000);
		expect(h.byte(DURATION, SIZE)).toBe(40 * MIB);
		expect(h.bytes(DURATION, SIZE, 10)).toBe(13 * MIB); // the span doesn't move with the anchor: 17 s to 27 s
		expect(h.time(DURATION, SIZE, 40 * MIB)).toBe(17);
		h.move(5, 3000);
		h.read(MIB, 2 * MIB - 1); // before the first keyframe (5 MiB): outside too
		expect(h.byte(DURATION, SIZE)).toBe(MIB);
	});

	it('at the average bitrate without an index, spans and times too', () => {
		const h = new Head();
		h.move(40, 0);
		h.read(70 * MIB, 71 * MIB - 1);
		expect(h.bytes(DURATION, SIZE, 20)).toBe(20 * MIB);
		expect(h.time(DURATION, SIZE, 75 * MIB)).toBe(45);
		expect(new Head().bytes(DURATION, SIZE, 20)).toBeNull(); // no playhead
	});

	it('trusts the index for a read a little before the keyframe: the sound a demuxer reads first', () => {
		const h = new Head();
		h.index = index;
		h.move(15, 0);
		h.read(10 * MIB - 4096, 11 * MIB - 1); // within a second (1 MiB) below the keyframe at 10 s
		expect(h.byte(DURATION, SIZE)).toBe(20 * MIB);
		h.move(25, 500);
		h.read(28 * MIB, 29 * MIB - 1); // 2 MiB below the keyframe at 20 s: more than a second's worth, so the index is off
		expect(h.byte(DURATION, SIZE)).toBe(28 * MIB);
		h.index = [[0, 5 * MIB], [10, 10 * MIB], [10.2, 10.1 * MIB], [30, 40 * MIB]];
		h.move(11, 1000);
		h.read(10 * MIB - 4096, 11 * MIB - 1); // below the keyframe at 10.2 s, and below the entry before it: off too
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
});
