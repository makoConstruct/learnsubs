import { expect, it, vi } from 'vitest';
import { facing, generatedLook, randomMark, unfacing } from './look';
import { cleanAngle, cleanHue, cleanSat, cleanShift } from '../../../convex/cowatchRules';

it('makes the same look from the same seed, and looks that vary between seeds', () => {
	expect(generatedLook('seed-a')).toEqual(generatedLook('seed-a'));
	const looks = Array.from({ length: 200 }, (_, i) => generatedLook(`seed-${i}`));
	for (const l of looks) {
		expect(l.name).toMatch(/^\w+ \w+$/);
		expect(Number.isInteger(l.hue) && l.hue >= 0 && l.hue < 360).toBe(true);
		expect(l.angle >= 0 && l.angle < 360 && Number.isInteger(l.angle * 10)).toBe(true);
	}
	expect(new Set(looks.map((l) => l.name)).size).toBeGreaterThan(100);
	expect(new Set(looks.map((l) => l.hue)).size).toBeGreaterThan(100);
	expect(new Set(looks.map((l) => l.angle)).size).toBeGreaterThan(100);
});

it('holds to a compass direction within 2.5 degrees of it, and stretches the rest over the whole way between', () => {
	expect([44, 42.5, 47.5, -2.5, 357.6, 360, 719.5, -92.4].map((a) => facing(a, 2.5))).toEqual([45, 45, 45, 0, 0, 0, 0, 270]);
	expect([47.6, 42.4, 22.5, 67.5, 12.5, -12.5].map((a) => facing(a, 2.5))).toEqual([45.1, 44.9, 22.5, 67.5, 11.3, 348.8]);
	// A drag starts from where the mark faces: facing undoes unfacing.
	for (let i = 0; i < 3600; i++) expect(facing(unfacing(i / 10, 2.5), 2.5)).toBeCloseTo(i / 10, 5);
	// Without a jump: a tenth of a degree of pointer never turns it more than a little over that.
	for (let i = 0; i < 3600; i++) {
		const d = Math.abs(facing((i + 1) / 10, 2.5) - facing(i / 10, 2.5));
		expect(Math.min(d, 360 - d)).toBeLessThanOrEqual(0.2 + 1e-9);
	}
});

it('reads a look a browser kept before local identities as it was, and merges only what was set', async () => {
	const { keptLook, setFields } = await import('./look');
	const before = { name: 'Ana', hue: 200, angle: 135, generated: 'Quiet Heron', chosen: true }; // as browsers kept it until now
	const store = new Map([['cowatch-identity', JSON.stringify(before)]]);
	vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
	try {
		expect(keptLook()).toEqual(before);
		expect(setFields(keptLook())).toEqual({ name: 'Ana', hue: 200, angle: 135 });
		expect(setFields({ name: '  ', chosen: true })).toEqual({});
	} finally { vi.unstubAllGlobals(); }
});

it('randomizes every part of a mark within what it can be', () => {
	const marks = Array.from({ length: 300 }, randomMark);
	for (const m of marks) expect(m).toEqual({ hue: cleanHue(m.hue), angle: cleanAngle(m.angle), sat: cleanSat(m.sat), shift: cleanShift(m.shift) });
	for (const k of ['hue', 'angle', 'sat', 'shift'] as const) expect(new Set(marks.map((m) => m[k])).size).toBeGreaterThan(30);
});
