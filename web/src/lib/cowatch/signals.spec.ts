import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOM_CHANNEL } from './room/links';
import { newKeys, roomHash, sign, type Key, type Rec } from './room/wire';
import { sealSignal, SignalInbox } from './signals';
import type { Signal } from './webrtc';

const FILM = { film: 'film', link: 'link', k: 'offer', sdp: 'fixture' } as Signal;
let room: Uint8Array, host: Awaited<ReturnType<typeof newKeys>>, me: Key;
const rec = (signal: string, { to = me, author = host, on = room } = {}) => sign(on, author.pair.privateKey, { author: author.key, seq: 1, at: 1000, body: { kind: 'signal', to, signal } });
const row = async (_id: string, signal: Signal | string = FILM, o = {}) => ({ _id, from: host.key, data: sealSignal(await rec(typeof signal === 'string' ? signal : JSON.stringify(signal), o)) });
let now = 1000; // the signals' `at`
const inbox = (deliver: (from: string, s: Signal) => Promise<boolean>, { onRoom = vi.fn(), invalid = vi.fn() } = {}) =>
	new SignalInbox({ room, me, now: () => now }, deliver, onRoom, invalid);

beforeAll(async () => {
	room = await roomHash('token');
	host = await newKeys();
	me = (await newKeys()).key;
});

describe('signal delivery', () => {
	beforeEach(() => { now = 1000; });
	// A reloaded page sees what Convex still keeps for its row: the page before's film offers aren't for it.
	it('drops a signal over 30 s old by its signed time, or as far ahead, and one held for its film once it gets that old', async () => {
		const delivered = vi.fn(async () => false), onRoom = vi.fn();
		const box = inbox(delivered, { onRoom });
		now = 1000 + 30_001;
		box.update([await row('stale film'), await row('stale room', { film: ROOM_CHANNEL, link: 'l', k: 'cancel' })]);
		now = 1000 - 30_001;
		box.update([await row('early')]);
		now = 1000 + 20_000;
		box.update([await row('held'), await row('good')]); // after them, so it shows they're done with
		await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(2));
		expect(onRoom).not.toHaveBeenCalled();
		now = 1000 + 30_001;
		await box.drain();
		expect(delivered).toHaveBeenCalledTimes(2); // neither offered again
		box.close();
	});
	it('retains an offer until its film is ready, including room updates during delivery', async () => {
		let ready = false;
		const delivered = vi.fn(async () => ready);
		const box = inbox(delivered), offer = await row('signal1');
		box.update([offer]); await box.drain();
		await vi.waitFor(() => expect(delivered).toHaveBeenCalled());
		box.update([offer]);
		ready = true; await box.drain();
		await vi.waitFor(() => expect(delivered.mock.results.at(-1)?.value).resolves.toBe(true));
		const calls = delivered.mock.calls.length;
		box.update([offer]); await box.drain();
		expect(delivered).toHaveBeenCalledTimes(calls);
		expect(delivered).toHaveBeenLastCalledWith(host.key, FILM, 1); // with its place among the sender's signals
		box.close();
	});
	// Convex keeps a signal a while after it's handled (cowatch.ts signal): it comes again with every change to the inbox.
	it('handles each signal once, however often the inbox lists it, until it leaves the list', async () => {
		const delivered = vi.fn(async () => true), offer = await row('signal1'), other = await row('signal2');
		const box = inbox(delivered);
		box.update([offer]);
		await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(1));
		box.update([offer, other]);
		box.update([offer, other]);
		await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(2));
		await box.drain();
		expect(delivered).toHaveBeenCalledTimes(2);
		box.close();
	});
	it('a signed signal that is not one says so, without blocking later offers', async () => {
		const delivered = vi.fn(async () => true), invalid = vi.fn();
		const box = inbox(delivered, { invalid });
		box.update([await row('bad', '{'), await row('signal1')]);
		await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(1));
		expect(invalid).toHaveBeenCalledTimes(1); box.close();
	});
	it('a room link\'s goes to the links, verified, once', async () => {
		const delivered = vi.fn(async () => false), onRoom = vi.fn();
		const box = inbox(delivered, { onRoom });
		const r = await row('room', { film: ROOM_CHANNEL, link: 'l', k: 'cancel' });
		box.update([r]);
		await vi.waitFor(() => expect(onRoom).toHaveBeenCalledTimes(1));
		box.update([r]); await box.drain();
		expect(onRoom).toHaveBeenCalledTimes(1);
		expect(delivered).not.toHaveBeenCalled();
		const [from, got] = onRoom.mock.calls[0] as [Key, Rec];
		expect(from).toBe(host.key);
		expect(got.body).toEqual({ kind: 'signal', to: me, signal: JSON.stringify({ film: ROOM_CHANNEL, link: 'l', k: 'cancel' }) });
		box.close();
	});
	it('what fails verification is dropped, shown to nobody, without holding up what comes after', async () => {
		const delivered = vi.fn(async () => true), onRoom = vi.fn(), invalid = vi.fn();
		const box = inbox(delivered, { onRoom, invalid });
		const someone = await newKeys(), good = await rec(JSON.stringify(FILM));
		const altered = { ...good, sig: good.sig.map((b, i) => (i ? b : b ^ 1)) };
		const chat = await sign(room, host.pair.privateKey, { author: host.key, seq: 1, at: 1000, body: { kind: 'chat', text: 'hi' } });
		const bad = [
			await row('other room', FILM, { on: await roomHash('another') }),
			await row('someone else\'s', FILM, { author: someone }),
			await row('not for me', FILM, { to: someone.key }),
			{ _id: 'altered', from: host.key, data: sealSignal(altered) },
			{ _id: 'not a signal', from: host.key, data: sealSignal(chat) },
			{ _id: 'not a record', from: host.key, data: btoa('junk') },
			{ _id: 'not base64', from: host.key, data: '{' },
			{ _id: 'plain', from: host.key, data: JSON.stringify(FILM) }
		];
		box.update([...bad, await row('good')]); // after them, so it shows they're done with
		await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(1));
		expect(delivered).toHaveBeenCalledWith(host.key, FILM, 1);
		expect(onRoom).not.toHaveBeenCalled(); expect(invalid).not.toHaveBeenCalled();
		box.close();
	});
});
