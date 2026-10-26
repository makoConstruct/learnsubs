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
});
