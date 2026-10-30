import { expect, it, vi } from 'vitest';
import { ANGLES, generatedLook } from './look';

it('makes the same look from the same seed, and looks that vary between seeds', () => {
	expect(generatedLook('seed-a')).toEqual(generatedLook('seed-a'));
	const looks = Array.from({ length: 200 }, (_, i) => generatedLook(`seed-${i}`));
	for (const l of looks) {
		expect(l.name).toMatch(/^\w+ \w+$/);
		expect(Number.isInteger(l.hue) && l.hue >= 0 && l.hue < 360).toBe(true);
		expect(ANGLES.map((a) => a.angle)).toContain(l.angle);
	}
	expect(new Set(looks.map((l) => l.name)).size).toBeGreaterThan(100);
	expect(new Set(looks.map((l) => l.hue)).size).toBeGreaterThan(100);
	expect(new Set(looks.map((l) => l.angle)).size).toBe(ANGLES.length);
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
