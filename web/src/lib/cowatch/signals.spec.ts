import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROOM_CHANNEL } from './room/links';
import { newKeys, roomHash, sign, type Key, type Rec } from './room/wire';
import { sealSignal, SignalInbox } from './signals';
import type { Signal } from './webrtc';

const FILM = { film: 'film', link: 'link', k: 'offer', sdp: 'fixture' } as Signal;
let room: Uint8Array, host: Awaited<ReturnType<typeof newKeys>>, me: Key;
const rec = (signal: string, { to = me, author = host, on = room } = {}) => sign(on, author.pair.privateKey, { author: author.key, seq: 1, at: 1000, body: { kind: 'signal', to, signal } });
const row = async (_id: string, signal: Signal | string = FILM, o = {}) => ({ _id, from: host.key, data: sealSignal(await rec(typeof signal === 'string' ? signal : JSON.stringify(signal), o)) });
const inbox = (deliver: (from: string, s: Signal) => Promise<boolean>, ack: (ids: string[]) => Promise<void>, { onRoom = vi.fn(), invalid = vi.fn() } = {}) =>
	new SignalInbox({ room, me }, deliver, onRoom, ack, invalid);

beforeAll(async () => {
	room = await roomHash('token');
	host = await newKeys();
	me = (await newKeys()).key;
});
afterEach(() => vi.useRealTimers());

describe('signal delivery', () => {
	it('retains an offer until its film is ready, including room updates during delivery', async () => {
		let ready = false;
		const delivered = vi.fn(async () => ready), ack = vi.fn(async () => {});
		const box = inbox(delivered, ack);
		box.update([await row('signal1')]); await box.drain();
		await vi.waitFor(() => expect(delivered).toHaveBeenCalled());
		expect(ack).not.toHaveBeenCalled();
		ready = true; void box.drain();
		await vi.waitFor(() => expect(ack).toHaveBeenCalledWith(['signal1']));
		expect(delivered).toHaveBeenLastCalledWith(host.key, FILM);
		box.close();
	});
	it('does not redeliver signals when acknowledgements fail or notifications repeat', async () => {
		const offer = await row('signal1');
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const delivered = vi.fn(async () => true), ack = vi.fn(async () => { if (ack.mock.calls.length === 1) throw new Error('offline'); });
		const box = inbox(delivered, ack);
		box.update([offer]);
		await vi.waitFor(() => expect(ack).toHaveBeenCalledTimes(1));
		box.update([offer]);
		await vi.waitFor(() => expect(ack.mock.calls.length).toBeGreaterThanOrEqual(2));
		await vi.advanceTimersByTimeAsync(2000);
		expect(delivered).toHaveBeenCalledTimes(1);
		box.close(); expect(vi.getTimerCount()).toBe(0);
	});
	it('a signed signal that is not one says so, without blocking later offers', async () => {
		const delivered = vi.fn(async () => true), ack = vi.fn(async () => {}), invalid = vi.fn();
		const box = inbox(delivered, ack, { invalid });
		box.update([await row('bad', '{'), await row('signal1')]);
		await vi.waitFor(() => expect(ack).toHaveBeenCalledWith(['bad', 'signal1']));
		expect(invalid).toHaveBeenCalledTimes(1); expect(delivered).toHaveBeenCalledTimes(1); box.close();
	});
	it('a room link\'s goes to the links, verified, and is acknowledged', async () => {
		const delivered = vi.fn(async () => false), ack = vi.fn(async () => {}), onRoom = vi.fn();
		const box = inbox(delivered, ack, { onRoom });
		const r = await row('room', { film: ROOM_CHANNEL, link: 'l', k: 'cancel' });
		box.update([r]);
		await vi.waitFor(() => expect(ack).toHaveBeenCalledWith(['room']));
		expect(delivered).not.toHaveBeenCalled();
		const [from, got] = onRoom.mock.calls[0] as [Key, Rec];
		expect(from).toBe(host.key);
		expect(got.body).toEqual({ kind: 'signal', to: me, signal: JSON.stringify({ film: ROOM_CHANNEL, link: 'l', k: 'cancel' }) });
		box.close();
	});
	it('what fails verification is acknowledged and dropped, shown to nobody', async () => {
		const delivered = vi.fn(async () => true), ack = vi.fn(async () => {}), onRoom = vi.fn(), invalid = vi.fn();
		const box = inbox(delivered, ack, { onRoom, invalid });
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
		box.update(bad);
		await vi.waitFor(() => expect(ack).toHaveBeenCalledWith(bad.map((b) => b._id)));
		expect(delivered).not.toHaveBeenCalled(); expect(onRoom).not.toHaveBeenCalled(); expect(invalid).not.toHaveBeenCalled();
		box.close();
	});
});
