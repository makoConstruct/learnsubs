import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCommand, Tap, type TapSource } from './tap';

function fakeSockets() {
	const made: { url: string; readyState: number; bufferedAmount: number; sent: { kind: string; data: unknown; dropped?: number }[]; send(m: string): void; close(): void;
		onopen: (() => void) | null; onclose: (() => void) | null; onmessage: ((e: { data: string }) => void) | null }[] = [];
	const make = (url: string) => {
		const s: (typeof made)[number] = { url, readyState: 1, bufferedAmount: 0, sent: [], send: (m) => { s.sent.push(JSON.parse(m)); }, close: () => {}, onopen: null, onclose: null, onmessage: null };
		made.push(s);
		return s as unknown as WebSocket;
	};
	return { made, make };
}
const source = (): TapSource & { sample: ReturnType<typeof vi.fn> } => ({ hello: () => ({ me: 'p' }), sample: vi.fn((measure: boolean) => ({ measure })), snapshot: () => ({ all: true }) });
const kinds = (s: { sent: { kind: string }[] }) => s.sent.map((m) => m.kind);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the tap', () => {
	it('connects to this machine only, with its token, and says hello and all it knows', () => {
		const { made, make } = fakeSockets(), tap = new Tap({ port: 5290, token: 'a b' }, source(), make);
		expect(made[0].url).toBe('ws://127.0.0.1:5290/?token=a%20b');
		made[0].onopen!();
		expect(kinds(made[0])).toEqual(['hello', 'snapshot']);
		tap.close();
	});
	it('samples every 2 s, measuring every other time, until told another interval', () => {
		const { made, make } = fakeSockets(), src = source(), tap = new Tap({ port: 1, token: 't' }, src, make);
		made[0].onopen!();
		vi.advanceTimersByTime(4000);
		expect(src.sample.mock.calls.map((c) => c[0])).toEqual([true, false]);
		made[0].onmessage!({ data: JSON.stringify({ cmd: 'interval', ms: 500 }) });
		vi.advanceTimersByTime(1000);
		expect(src.sample).toHaveBeenCalledTimes(4);
		expect(kinds(made[0]).at(-1)).toBe('sample');
		expect(kinds(made[0])).toContain('ack');
		tap.close();
	});
	it('reconnects, 1 s doubling to 10 s, and sends nothing meanwhile', () => {
		const { made, make } = fakeSockets(), tap = new Tap({ port: 1, token: 't' }, source(), make);
		made[0].onclose!();
		tap.emit('log', {});
		expect(made[0].sent).toEqual([]);
		vi.advanceTimersByTime(999);
		expect(made.length).toBe(1);
		vi.advanceTimersByTime(1);
		expect(made.length).toBe(2);
		made[1].onclose!();
		vi.advanceTimersByTime(2000);
		expect(made.length).toBe(3);
		for (let k = 3; k < 8; k++) { made[k - 1].onclose!(); vi.advanceTimersByTime(10_000); }
		expect(made.length).toBe(8);
		tap.close();
		vi.advanceTimersByTime(60_000);
		expect(made.length).toBe(8);
	});
	it('drops what comes while the collector falls behind, and says how many', () => {
		const { made, make } = fakeSockets(), tap = new Tap({ port: 1, token: 't' }, source(), make);
		made[0].bufferedAmount = 2 << 20;
		tap.emit('media', 1);
		tap.emit('media', 2);
		expect(made[0].sent).toEqual([]);
		made[0].bufferedAmount = 0;
		tap.emit('media', 3);
		expect(made[0].sent[0]).toMatchObject({ data: 3, dropped: 2 });
		tap.close();
	});
	it('leaves out kinds it is told to, takes a snapshot when asked, and ignores anything else', () => {
		const { made, make } = fakeSockets(), tap = new Tap({ port: 1, token: 't' }, source(), make);
		const say = (v: unknown) => made[0].onmessage!({ data: JSON.stringify(v) });
		say({ cmd: 'kinds', off: ['media'] });
		tap.emit('media', 1);
		expect(kinds(made[0])).toEqual(['ack']);
		say({ cmd: 'snapshot' });
		expect(kinds(made[0])).toEqual(['ack', 'snapshot', 'ack']);
		say({ cmd: 'eval', code: 'x' });
		made[0].onmessage!({ data: 'not json' });
		expect(made[0].sent.length).toBe(3);
		tap.close();
	});
	it('survives a source that throws', () => {
		const { made, make } = fakeSockets(), tap = new Tap({ port: 1, token: 't' }, { ...source(), snapshot: () => { throw new Error('no'); } }, make);
		made[0].onopen!();
		expect(kinds(made[0])).toEqual(['hello', 'log']);
		tap.close();
	});
});

describe('tap commands', () => {
	it('are a fixed list, within bounds', () => {
		expect(parseCommand({ cmd: 'interval', ms: 250 })).toEqual({ cmd: 'interval', ms: 250 });
		for (const bad of [{ cmd: 'interval', ms: 1 }, { cmd: 'interval', ms: 1e9 }, { cmd: 'interval' }, { cmd: 'kinds', off: ['nope'] }, { cmd: 'kinds' }, { cmd: 'eval' }, null, 'snapshot'])
			expect(parseCommand(bad)).toBeNull();
		expect(parseCommand({ cmd: 'kinds', off: ['media', 'sample'] })).toEqual({ cmd: 'kinds', off: ['media', 'sample'] });
		expect(parseCommand({ cmd: 'snapshot', extra: 1 })).toEqual({ cmd: 'snapshot' });
	});
});
