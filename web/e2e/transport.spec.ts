import { test, expect } from '@playwright/test';

const base = () => process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://127.0.0.1:5173';

test('real swarms transfer exact bytes with a 64 KiB receive limit and late trickled ICE, in both directions', async ({ page }) => {
	test.setTimeout(45_000);
	await page.goto(`${base()}/watch`);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/cowatch/swarm.ts';
		const { Swarm, META, VIDEO } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
		type Signal = import('../src/lib/cowatch/webrtc').Signal;
		const outcomes = [];
		for (const reverse of [false, true]) {
			const bytes = new Uint8Array((1 << 20) + 123).map((_, i) => i % 251);
			const source = { meta: new TextEncoder().encode('{"fixture":true}'), file: new File([bytes], 'fixture.mp4') };
			let a: InstanceType<typeof Swarm>, b: InstanceType<typeof Swarm>;
			const tasks: Promise<void>[] = [], errors: string[] = [], sentAt: number[] = [], start = performance.now();
			const send = async (from: string, s: Signal): Promise<void> => {
				let signal = s;
				if (s.k === 'offer' || s.k === 'answer') {
					// Require trickle ICE, not candidates that happened to reach the initial SDP.
					signal = { ...s, sdp: s.sdp.replace(/^a=candidate:.*\r?\n/gm, '').replace(/^a=end-of-candidates\r?\n/gm, '')
						.replace(/a=max-message-size:\d+/, 'a=max-message-size:65536') };
				}
				const deliver = async () => {
					if (s.k === 'ice') { await new Promise((resolve) => setTimeout(resolve, 3500)); sentAt.push(Math.round(performance.now() - start)); }
					await (from === 'a' ? b : a).onSignal(from, signal);
				};
				// Real signalling acknowledges storage, not remote processing.
				tasks.push(deliver().catch((e: unknown) => { errors.push(e instanceof Error ? e.name : 'unknown'); }));
			};
			a = new Swarm(`fixture-${crypto.randomUUID()}`, 'a', (_to, s) => send('a', s), reverse ? null : source, async () => ({ iceServers: [] }));
			b = new Swarm(a.film, 'b', (_to, s) => send('b', s), reverse ? source : null, async () => ({ iceServers: [] }));
			const guest = reverse ? a : b, host = reverse ? 'b' : 'a';
			try {
				if (!await guest.join([host])) throw new Error(JSON.stringify([...guest.diagnostics.values()]));
				const link = guest.neighbours.get(host)!.link;
				const meta = await guest.piece(META, 0);
				const first = await guest.piece(VIDEO, 0), last = await guest.piece(VIDEO, 1);
				const received = new Uint8Array(first.length + last.length); received.set(first); received.set(last, first.length);
				outcomes.push({ exact: received.every((v, i) => v === bytes[i]), length: received.length,
					meta: new TextDecoder().decode(meta), max: link.pc.sctp?.maxMessageSize,
					late: sentAt.some((ms) => ms >= 3000), stage: [...guest.diagnostics.values()].at(-1)?.stage, errors });
			} finally { a.close(); b.close(); await Promise.all(tasks); }
		}
		return outcomes;
	});
	for (const r of result) {
		expect(r).toMatchObject({ exact: true, length: (1 << 20) + 123, meta: '{"fixture":true}', max: 65536, late: true, stage: 'transfer', errors: [] });
	}
});

test('a candidate arriving before its offer is retained and applied', async ({ page }) => {
	await page.goto(`${base()}/watch`);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/cowatch/swarm.ts';
		const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
		const pc = new RTCPeerConnection({ iceServers: [] });
		pc.createDataChannel('film');
		const found = new Promise<RTCIceCandidateInit>((resolve) => { pc.onicecandidate = (e) => { if (e.candidate) resolve(e.candidate.toJSON()); }; });
		await pc.setLocalDescription(await pc.createOffer());
		const candidate = await found;
		const swarm = new Swarm('early-fixture', 'host', async () => {}, { meta: new Uint8Array([1]), file: new File(['fixture'], 'fixture') }, async () => ({ iceServers: [] }));
		try {
			await swarm.onSignal('peer', { k: 'ice', link: 'early', film: swarm.film, candidates: [candidate] });
			await swarm.onSignal('peer', { k: 'offer', link: 'early', film: swarm.film, sdp: pc.localDescription!.sdp.replace(/^a=candidate:.*\r?\n/gm, '') });
			return [...swarm.diagnostics.values()].at(-1)?.remote.host;
		} finally { pc.close(); swarm.close(); }
	});
	expect(result).toBeGreaterThan(0);
});

test('a failed binary send reports a transfer failure to both ends instead of stalling silently', async ({ page }) => {
	await page.goto(`${base()}/watch`);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/cowatch/swarm.ts';
		const { Swarm, META } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
		type Signal = import('../src/lib/cowatch/webrtc').Signal;
		let host: InstanceType<typeof Swarm>, guest: InstanceType<typeof Swarm>;
		const send = async (from: string, s: Signal) => { void (from === 'host' ? guest : host).onSignal(from, s); };
		host = new Swarm('failure-fixture', 'host', (_to, s) => send('host', s), { meta: new Uint8Array([1, 2, 3]), file: new File(['fixture'], 'fixture') }, async () => ({ iceServers: [] }));
		guest = new Swarm(host.film, 'guest', (_to, s) => send('guest', s), null, async () => ({ iceServers: [] }));
		const original = RTCDataChannel.prototype.send;
		RTCDataChannel.prototype.send = function (data: Parameters<RTCDataChannel['send']>[0]) {
			if (typeof data !== 'string') throw new TypeError('fixture binary send failure');
			original.call(this, data as never);
		};
		try {
			// The first binary send can come as the link opens, before the join returns: listen from the start.
			const stopped = new Promise<void>((resolve) => { guest.onisolated = resolve; });
			await guest.join(['host']);
			void guest.piece(META, 0).catch(() => {});
			await stopped;
			const failure = (s: InstanceType<typeof Swarm>) => [...s.diagnostics.values()].at(-1)?.failure?.stage;
			return { stage: failure(guest), hostFailure: failure(host) };
		} finally { RTCDataChannel.prototype.send = original; guest.close(); host.close(); }
	});
	expect(result).toEqual({ stage: 'transfer', hostFailure: 'transfer' });
});
