import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignalInbox } from './signals';
const offer = { _id: 'signal1', from: 'host', data: JSON.stringify({ k: 'offer', film: 'film', link: 'link', sdp: 'fixture' }) };
afterEach(() => vi.useRealTimers());

describe('signal delivery', () => {
	it('retains an offer until its film is ready, including room updates during delivery', async () => {
		let ready = false;
		const delivered = vi.fn(async () => ready), ack = vi.fn(async () => {});
		const inbox = new SignalInbox(delivered, ack, vi.fn());
		inbox.update([offer]); await inbox.drain();
		expect(ack).not.toHaveBeenCalled();
		ready = true; void inbox.drain();
		await vi.waitFor(() => expect(ack).toHaveBeenCalledWith(['signal1']));
		inbox.close();
	});
	it('does not redeliver signals when acknowledgements fail or notifications repeat', async () => {
		vi.useFakeTimers();
		const delivered = vi.fn(async () => true), ack = vi.fn(async () => { if (ack.mock.calls.length === 1) throw new Error('offline'); });
		const inbox = new SignalInbox(delivered, ack, vi.fn());
		inbox.update([offer]); await vi.advanceTimersByTimeAsync(0);
		inbox.update([offer]); await vi.advanceTimersByTimeAsync(2000);
		expect(delivered).toHaveBeenCalledTimes(1);
		expect(ack.mock.calls.length).toBeGreaterThanOrEqual(2);
		inbox.close(); expect(vi.getTimerCount()).toBe(0);
	});
	it('discards malformed signals without blocking later offers', async () => {
		const delivered = vi.fn(async () => true), ack = vi.fn(async () => {}), invalid = vi.fn();
		const inbox = new SignalInbox(delivered, ack, invalid);
		inbox.update([{ ...offer, _id: 'bad', data: '{' }, offer]);
		await vi.waitFor(() => expect(ack).toHaveBeenCalledWith(['bad', 'signal1']));
		expect(invalid).toHaveBeenCalledTimes(1); expect(delivered).toHaveBeenCalledTimes(1); inbox.close();
	});
});
