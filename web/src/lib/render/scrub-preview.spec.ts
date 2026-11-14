import { describe, expect, it } from 'vitest';
import { fit, Kept, latest, ScrubPreview } from './scrub-preview';

describe('the pictures asked for over a scrub', () => {
	it('are worked on one at a time, and of those asked for meanwhile only the last', async () => {
		const done: number[] = [], gates: (() => void)[] = [];
		let running = 0, most = 0;
		const want = latest(async (t: number) => {
			most = Math.max(most, ++running);
			await new Promise<void>((r) => gates.push(r));
			running--;
			done.push(t);
		});
		want(1); want(2); want(3); // 1 starts at once; 2 is overtaken by 3 while it runs
		await Promise.resolve();
		expect(gates.length).toBe(1);
		gates.shift()!();
		await new Promise((r) => setTimeout(r));
		expect(done).toEqual([1]);
		want(4); // 3 is running by now: 4 waits for it
		gates.shift()!();
		await new Promise((r) => setTimeout(r));
		gates.shift()!();
		await new Promise((r) => setTimeout(r));
		expect(done).toEqual([1, 3, 4]);
		expect(most).toBe(1);
	});
	it('go on after one that failed', async () => {
		const done: number[] = [];
		const want = latest(async (t: number) => { if (t === 1) throw new Error('no'); done.push(t); });
		want(1);
		await new Promise((r) => setTimeout(r));
		want(2);
		await new Promise((r) => setTimeout(r));
		expect(done).toEqual([2]);
	});
});

describe('the pictures kept', () => {
	it('are the last used, and each that leaves is dropped once', () => {
		const dropped: string[] = [], kept = new Kept<string>(2, (v) => dropped.push(v));
		kept.set(1, 'a'); kept.set(2, 'b');
		expect(kept.get(1)).toBe('a'); // used: 2 is now the oldest
		kept.set(3, 'c');
		expect(dropped).toEqual(['b']);
		expect([kept.get(1), kept.get(2), kept.get(3)]).toEqual(['a', undefined, 'c']);
		kept.set(3, 'c2'); // the same keyframe drawn again
		expect(dropped).toEqual(['b', 'c']);
		expect(kept.size).toBe(2);
		kept.clear();
		expect(dropped).toEqual(['b', 'c', 'a', 'c2']);
		expect(kept.size).toBe(0);
	});
});

describe('a browser without a video decoder', () => {
	it('is shown no picture, and the film is not read', async () => {
		const shown: [number, unknown][] = [];
		let read = 0;
		const preview = new ScrubPreview({ size: 100, covers: () => true, read: async () => { read++; return null; } }, 352, (seconds, picture) => shown.push([seconds, picture]));
		preview.want(12);
		await new Promise((r) => setTimeout(r));
		expect(shown).toEqual([[12, null]]);
		expect([read, preview.state.off]).toEqual([0, 'no decoder']);
		preview.close();
	});
});

describe('a picture’s size', () => {
	it('fits the box’s width, or three quarters of it in height', () => {
		expect(fit(1920, 1080, 352)).toEqual({ width: 352, height: 198 });
		expect(fit(1440, 1080, 352)).toEqual({ width: 352, height: 264 });
		expect(fit(1080, 1920, 352)).toEqual({ width: 149, height: 264 }); // a phone's upright video
		expect(fit(1920, 804, 352)).toEqual({ width: 352, height: 147 });
	});
});
