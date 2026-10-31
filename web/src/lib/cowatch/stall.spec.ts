import { describe, expect, it } from 'vitest';
import { Stall } from './stall';

describe('a video that has stopped moving', () => {
	it('is stuck after 4 s at one time while it should move, and only again 4 s later', () => {
		const s = new Stall();
		expect(s.stuck(10, true, 0)).toBe(false);
		expect(s.stuck(10, true, 3999)).toBe(false);
		expect(s.stuck(10, true, 4000)).toBe(true);
		expect(s.stuck(10, true, 4250)).toBe(false);
		expect(s.stuck(10, true, 8000)).toBe(true);
	});
	it('starts over when it moves', () => {
		const s = new Stall();
		s.stuck(10, true, 0);
		s.stuck(10.25, true, 3000);
		expect(s.stuck(10.25, true, 6999)).toBe(false);
		expect(s.stuck(10.25, true, 7000)).toBe(true);
	});
	it('starts over while it shouldn\'t move', () => {
		const s = new Stall();
		s.stuck(10, true, 0);
		expect(s.stuck(10, false, 5000)).toBe(false);
		expect(s.stuck(10, true, 8999)).toBe(false);
		expect(s.stuck(10, true, 9000)).toBe(true);
	});
});
