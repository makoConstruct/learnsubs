import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import dgram from 'node:dgram';
import { cargoFound, LinkProxy } from './cowatch-proxy';
import { WIRE_OVERHEAD, type Net } from './cowatch-bench-lib';

const net = (o: Partial<Net> = {}): Net => ({ rtt: 0, loss: 0, up: 0, down: 0, queue: 100, ...o });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Not on CI: its runners have cargo, and a deploy shouldn't wait to compile a bench's helper.
describe.skipIf(!cargoFound() || !!process.env.CI)('the link proxy, over real sockets', () => {
	let proxy: LinkProxy, owner: dgram.Socket, viewer: dgram.Socket, ownerPort: number;
	const socket = () => new Promise<dgram.Socket>((resolve) => { const s = dgram.createSocket('udp4'); s.bind(0, '127.0.0.1', () => resolve(s)); });
	beforeEach(async () => {
		proxy = new LinkProxy();
		[owner, viewer] = [await socket(), await socket()];
		ownerPort = owner.address().port;
	});
	afterEach(() => { proxy.close(); owner.close(); viewer.close(); });
	const through = async (o: Partial<Net>, v: Partial<Net>) => {
		proxy.link('owner', net(o));
		proxy.link('viewer', net(v));
		return proxy.proxied('owner', 'viewer', '127.0.0.1', ownerPort);
	};

	it('carries both ways, a quarter of each end\'s rtt late, and in order', async () => {
		const port = await through({ rtt: 40 }, { rtt: 40 }), got: number[] = [], at: number[] = [];
		const start = performance.now();
		owner.on('message', (m, from) => { got.push(m[0]); at.push(performance.now() - start); owner.send(m, from.port, from.address); });
		const back: number[] = [];
		viewer.on('message', (m) => back.push(m[0]));
		for (let k = 0; k < 50; k++) viewer.send(Buffer.from([k]), port, '127.0.0.1');
		await sleep(150);
		expect(got).toEqual(Array.from({ length: 50 }, (_, k) => k));
		expect(back).toEqual(got);
		expect(at[0]).toBeGreaterThanOrEqual(18);
		expect(at[0]).toBeLessThan(40);
		const s = await proxy.stats();
		expect(s.forwarded).toBe(100);
		expect(s.lateness.n).toBe(100);
		// Each way: 50 one-byte payloads, counted on the socket that took them.
		const bytes = (from: string) => s.sockets.filter((k) => k[1] === from).reduce((n, k) => n + k[5], 0);
		expect([bytes('viewer'), bytes('owner')]).toEqual([50, 50]);
	});
	it('holds a sender to its uplink\'s wire rate, tail-dropping past its queue', async () => {
		const port = await through({}, { up: 8, queue: 50 }), size = 1158; // 1200 B on the wire: 1.2 ms each at 8 Mbit/s
		expect(size + WIRE_OVERHEAD).toBe(1200);
		let n = 0;
		owner.on('message', () => n++);
		const burst = Buffer.alloc(size);
		for (let k = 0; k < 200; k++) viewer.send(burst, port, '127.0.0.1');
		await sleep(300);
		const s = await proxy.stats();
		expect(n).toBeGreaterThanOrEqual(40); // 50 ms of queue: about 42 fit
		expect(n).toBeLessThanOrEqual(45);
		expect(s.queued).toBe(200 - n);
	});
	it('drops every packet between two symmetric peers, and counts them', async () => {
		proxy.link('owner', net(), true);
		proxy.link('viewer', net(), true);
		const port = await proxy.proxied('owner', 'viewer', '127.0.0.1', ownerPort);
		let n = 0;
		owner.on('message', () => n++);
		viewer.send(Buffer.from([1]), port, '127.0.0.1');
		await sleep(50);
		const s = await proxy.stats();
		expect(n).toBe(0);
		expect(s.pairs).toEqual([['owner', 'viewer', 1]]);
	});
});
