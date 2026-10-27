import { describe, expect, it } from 'vitest';
import { parsePeers } from './cowatch-bench-lib';
import { qdiscMismatches, qdiscs, render, rpsMask, type Layout } from './fixture-net';

const layout: Layout = { run: 0, cores: '2-5', ctlCore: '1', image: 'learnsubs-bench:local', workspace: '/w', dir: '/work/out/x', seed: 1 };
const at = (peers: string, l: Partial<Layout> = {}) => render(parsePeers(peers), { ...layout, ...l });
const lines = (script: string) => script.split('\n').filter((l) => l && !l.startsWith('#'));

describe('the shaping (per modem: mr egress = up, mp egress = down)', () => {
	const t = at('src@local[up=50,rtt=40,queue=100] a@local[down=30,rtt=40,queue=50,loss=2]').topology;
	const q = (netns: string, dev: 'mr' | 'mp') => qdiscs(t).find((x) => x.netns === netns && x.dev === dev)!;
	it('the source\'s uplink: rtt/4, its rate, a 16 kB burst, queue 100 ms at the rate', () => {
		expect(q('lbfx0-m0', 'mr')).toEqual({ netns: 'lbfx0-m0', dev: 'mr', delayMs: 10, lossPct: 0, rateMbit: 50, burstB: 16000, limitB: 625000 });
	});
	it('a viewer\'s downlink: half the loss each way, queue 50 ms', () => {
		expect(q('lbfx0-m1', 'mp')).toMatchObject({ delayMs: 10, lossPct: 1, rateMbit: 30, burstB: 16000, limitB: 187500 });
	});
	it('no cap: no rate', () => {
		expect(q('lbfx0-m0', 'mp').rateMbit).toBe(0);
		expect(q('lbfx0-m1', 'mr').rateMbit).toBe(0);
	});
	it('one per modem and direction', () => {
		expect(qdiscs(t).map((x) => `${x.netns}/${x.dev}`)).toEqual(['lbfx0-m0/mr', 'lbfx0-m0/mp', 'lbfx0-m1/mr', 'lbfx0-m1/mp']);
	});
	it('at 400 Mbit/s the burst is 1 ms at the rate', () => {
		const fast = qdiscs(at('src@local[up=400,rtt=40] a@local').topology)[0];
		expect(fast.burstB).toBe(50000);
		expect(fast.limitB).toBe(5_000_000);
	});
	it('a short queue still holds the burst and two packets', () => {
		expect(qdiscs(at('src@local[up=1,queue=10] a@local').topology)[0].limitB).toBe(19000);
	});
	it('up.sh sets them: netem at the root (seeded per modem and direction), tbf under it where there is a rate', () => {
		const up = lines(at('src@local[up=50,rtt=40,queue=100] a@local[down=30,rtt=40,queue=50,loss=2]').up);
		expect(up.filter((l) => l.startsWith('tc '))).toEqual([
			'tc -n lbfx0-m0 qdisc add dev mr root handle 1: netem delay 10ms limit 1000000 seed 1000',
			'tc -n lbfx0-m0 qdisc add dev mr parent 1:1 handle 10: tbf rate 50mbit burst 16000 limit 625000',
			'tc -n lbfx0-m0 qdisc add dev mp root handle 1: netem delay 10ms limit 1000000 seed 1001',
			'tc -n lbfx0-m1 qdisc add dev mr root handle 1: netem delay 10ms loss 1% limit 1000000 seed 1002',
			'tc -n lbfx0-m1 qdisc add dev mp root handle 1: netem delay 10ms loss 1% limit 1000000 seed 1003',
			'tc -n lbfx0-m1 qdisc add dev mp parent 1:1 handle 10: tbf rate 30mbit burst 16000 limit 187500'
		]);
	});
	it('fractions print plainly', () => {
		const up = at('src@local[up=0.5,rtt=30,loss=0.3] a@local').up;
		expect(up).toContain('netem delay 7.5ms loss 0.15% limit 1000000');
		expect(up).toContain('tbf rate 0.5mbit burst 16000 limit 19000');
	});
});

describe('the topology', () => {
	const t = at('src@local[rtt=200] a@local[rtt=40] b@local[rtt=40,nat=symmetric]', { run: 2, ctlCore: '9' }).topology;
	it('names, addresses and CDP per run', () => {
		expect(t).toMatchObject({ run: 2, prefix: 'lbfx2', dir: '/work/out/x', cores: '2-5', ctl: { container: 'lbfx2-ctl', ip: '172.31.79.2', core: '9' } });
		expect(t.peers[2]).toEqual({ name: 'b', k: 2, container: 'lbfx2-p2', ctlIp: '172.31.79.12', dataIp: '10.77.2.2', cdp: '172.31.79.12:9223',
			net: { rtt: 40, loss: 0, up: 0, down: 0, queue: 100 }, nat: 'symmetric' });
	});
	it('paths: the source and each viewer, both ways, one-way delay (rtt_from + rtt_to) / 4', () => {
		expect(t.paths).toEqual([
			{ from: 'src', to: 'a', owdMs: 60 }, { from: 'a', to: 'src', owdMs: 60 },
			{ from: 'src', to: 'b', owdMs: 60 }, { from: 'b', to: 'src', owdMs: 60 }
		]);
		expect(at('src@local[rtt=40] a@local[rtt=40]').topology.paths.map((p) => p.owdMs)).toEqual([20, 20]);
	});
	it('refuses what the fixture can\'t name or run', () => {
		expect(() => at('src@local a@remote')).toThrow('a is not local');
		expect(() => at('src@local a@local', { run: 20 })).toThrow('run 20');
		expect(() => at(Array.from({ length: 201 }, (_, k) => `p${k}@local`).join(' '))).toThrow('201 peers');
	});
});

describe('RPS masks', () => {
	it('a cpuset as a hex mask', () => {
		expect(rpsMask('2-5')).toBe('3c');
		expect(rpsMask('2-3,6')).toBe('4c');
		expect(rpsMask('1-9')).toBe('3fe');
		expect(rpsMask('0')).toBe('1');
		expect(rpsMask('32-35')).toBe('f,00000000');
		expect(() => rpsMask('5-2')).toThrow('bad cpuset 5-2');
		expect(() => rpsMask('a')).toThrow('bad cpuset a');
	});
	it('every veth of the run (fxd before it moves, mp, mr, the router\'s end) gets the run\'s mask', () => {
		const up = at('src@local a@local').up;
		const rps = up.split('\n').filter((l) => l.includes('rps_cpus'));
		expect(rps).toHaveLength(8);
		for (const l of rps) expect(l).toMatch(/echo 3c > /);
		for (const dev of ['fxd0', 'mp', 'mr']) expect(up).toContain(`ip netns exec lbfx0-m0 sh -c 'echo 3c > /sys/class/net/${dev}/queues/rx-0/rps_cpus'`);
		expect(up).toContain(`ip netns exec lbfx0-r sh -c 'echo 3c > /sys/class/net/r1/queues/rx-0/rps_cpus'`);
		expect(up.indexOf('/fxd0/queues')).toBeLessThan(up.indexOf('link set fxd0 netns lbfx0-p0'));
	});
});

describe('two runs at once (Review Focus 2)', () => {
	const peers = 'src@local[up=20] a@local b@local[nat=symmetric] c@local[nat=symmetric]';
	// Core 0 stays the guest's: run 0 on 2-5 with its controller on 1, run 1 on 6-8 with its controller on 9.
	const r0 = at(peers, { run: 0, cores: '2-5', ctlCore: '1' }), r1 = at(peers, { run: 1, cores: '6-8', ctlCore: '9' });
	const names = (s: string) => new Set(s.match(/lbfx[\w-]*/g));
	const nets = (s: string) => new Set(s.match(/172\.31\.\d+\./g));
	const masks = (s: string) => new Set([...s.matchAll(/echo (\w+) > /g)].map((m) => m[1]));
	/** Every core a container of the run is pinned to, from its --cpuset-cpus. */
	const cores = (s: string) => new Set([...s.matchAll(/--cpuset-cpus (\S+)/g)].flatMap((m) => m[1].split(',').flatMap((part) => {
		const [a, b = a] = part.split('-').map(Number);
		return Array.from({ length: b - a + 1 }, (_, i) => a + i);
	})));
	it('share no name', () => {
		const a = names(r0.up + r0.down), b = names(r1.up + r1.down);
		expect(a.size).toBeGreaterThan(10);
		expect([...a].filter((x) => b.has(x))).toEqual([]);
	});
	it('share no control subnet', () => {
		expect([...nets(r0.up)]).toEqual(['172.31.77.']);
		expect([...nets(r1.up)]).toEqual(['172.31.78.']);
	});
	it('share no core (controller or peer), and neither uses the guest\'s core 0', () => {
		expect([...cores(r0.up)].sort()).toEqual([1, 2, 3, 4, 5]);
		expect([...cores(r1.up)].sort()).toEqual([6, 7, 8, 9]);
		expect([...cores(r0.up)].filter((c) => cores(r1.up).has(c))).toEqual([]);
	});
	it('share no RPS core', () => {
		const [m0, m1] = [[...masks(r0.up)], [...masks(r1.up)]];
		expect(m0).toEqual(['3c']);
		expect(m1).toEqual(['1c0']);
		expect(BigInt(`0x${m0[0]}`) & BigInt(`0x${m1[0]}`)).toBe(0n);
	});
});

describe('symmetric NAT (Review Focus 4)', () => {
	// The guest has no nft: the router's policy routing blackholes each pair's traffic (forwarded packets are routed too).
	const drops = (s: string) => lines(s).filter((l) => / rule /.test(l));
	it('two symmetric peers are blocked both ways, nobody else', () => {
		const up = at('src@local a@local[nat=symmetric] b@local[nat=symmetric] c@local').up;
		expect(drops(up)).toEqual([
			'ip -n lbfx0-r rule add from 10.77.1.0/24 to 10.77.2.0/24 blackhole',
			'ip -n lbfx0-r rule add from 10.77.2.0/24 to 10.77.1.0/24 blackhole'
		]);
		expect(up).not.toContain('nft');
	});
	it('one symmetric peer: no rules', () => {
		const up = at('src@local a@local[nat=symmetric] b@local c@local').up;
		expect(drops(up)).toEqual([]);
		expect(up).not.toContain('blackhole');
	});
	it('three: every pair, both ways', () => {
		expect(drops(at('src@local a@local[nat=symmetric] b@local[nat=symmetric] c@local[nat=symmetric]').up)).toHaveLength(6);
	});
});

describe('the scripts', () => {
	const r = at('src@local[up=20,rtt=40] a@local[rtt=40]');
	it('up.sh is straight-line, stops at the first failure', () => {
		expect(r.up.startsWith('#!/bin/sh\n')).toBe(true);
		expect(lines(r.up)[0]).toBe('set -e');
		for (const word of ['for ', 'if ', 'while ', 'case ', '&&', '||']) expect(r.up).not.toContain(word);
	});
	it('the containers as the PoC ran them, on the run\'s cores, network and image', () => {
		expect(r.up).toContain('docker network create --internal --subnet 172.31.77.0/24 lbfx0-ctl >/dev/null');
		expect(r.up).toContain('docker run -d --name lbfx0-ctl --network lbfx0-ctl --ip 172.31.77.2 --cpuset-cpus 1 --memory 4g --pids-limit 1024 '
			+ '--security-opt no-new-privileges --user 10000:10000 -e HOME=/work/home -e PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 '
			+ '-e PUBLIC_CONVEX_URL=http://127.0.0.1:3999 -v /w:/work -w /work/web learnsubs-bench:local sleep infinity >/dev/null');
		expect(r.up).toContain('docker run -d --name lbfx0-p1 --network lbfx0-ctl --ip 172.31.77.11 --cpuset-cpus 2-5 --memory 3g --shm-size 1g '
			+ '--pids-limit 1024 --security-opt no-new-privileges --user 10000:10000 -e HOME=/tmp -v /w/web/scripts/fixture:/fx:ro learnsubs-bench:local sleep infinity >/dev/null');
		for (const word of ['--privileged', '--cap-add', '--cpus ', 'docker.sock']) expect(r.up).not.toContain(word);
	});
	it('each peer\'s netns by name, its link, its default route on data0', () => {
		expect(r.up).toContain(`ln -sfT /proc/$(docker inspect -f '{{.State.Pid}}' lbfx0-p1)/ns/net /run/netns/lbfx0-p1`);
		for (const l of ['ip link add mr netns lbfx0-m1 type veth peer name r1 netns lbfx0-r', 'ip -n lbfx0-r route add 10.77.1.0/24 via 10.78.1.2',
			'ip -n lbfx0-m1 route add default via 10.78.1.1', 'ip -n lbfx0-p1 link set fxd1 name data0', 'ip -n lbfx0-p1 addr add 10.77.1.2/24 dev data0',
			'ip -n lbfx0-p1 route replace default via 10.77.1.1 dev data0', 'ip netns exec lbfx0-r sysctl -qw net.ipv4.ip_forward=1'])
			expect(lines(r.up)).toContain(l);
	});
	it('Chromium starts last, after the links and the shaping', () => {
		const chrome = r.up.indexOf('chromium');
		expect(r.up).toContain('docker exec -d lbfx0-p0 node /fx/fwd.mjs 172.31.77.2');
		expect(r.up).toContain('--force-webrtc-ip-handling-policy=default_public_and_private_interfaces');
		expect(r.up).toContain('--remote-debugging-port=9222 --user-data-dir=/tmp/chrome');
		expect(chrome).toBeGreaterThan(r.up.lastIndexOf('tc -n'));
		expect(chrome).toBeGreaterThan(r.up.lastIndexOf('route replace default'));
		expect(r.up.match(/docker exec -d lbfx0-p\d chromium /g)).toHaveLength(2);
	});
	it('down.sh removes every container, the network, every netns and symlink of the run, past any failure', () => {
		const down = lines(r.down);
		for (const want of ['docker rm -f lbfx0-ctl', 'docker rm -f lbfx0-p0', 'docker rm -f lbfx0-p1', 'docker network rm lbfx0-ctl',
			'ip netns del lbfx0-m0', 'ip netns del lbfx0-m1', 'ip netns del lbfx0-r', 'rm -f /run/netns/lbfx0-p0', 'rm -f /run/netns/lbfx0-p1'])
			expect(down.some((l) => l.startsWith(want + ' '))).toBe(true);
		for (const l of down) expect(l).toMatch(/ \|\| true$/);
		expect(r.down).not.toContain('set -e');
		expect(down.findIndex((l) => l.includes('network rm'))).toBeGreaterThan(down.findIndex((l) => l.includes('rm -f lbfx0-p1')));
	});
	it('bench: the bench in the controller on this topology, its arguments quoted', () => {
		expect(r.bench(['--seconds', '30', '--peers', "src@local[up=20] a@local", "it's $(x)", ''])).toBe(
			'docker exec lbfx0-ctl node --import tsx scripts/cowatch-bench.ts --backend kernel --topology /work/out/x/topology.json '
			+ `--seconds 30 --peers 'src@local[up=20] a@local' 'it'\\''s $(x)' '' --json /work/out/x/bench.json`);
	});
	it('judge: fixture.ts judge in the controller, on the run directory', () => {
		expect(r.judge([])).toBe('docker exec lbfx0-ctl node --import tsx scripts/fixture.ts judge /work/out/x');
		expect(r.judge(['--selftest'])).toBe('docker exec lbfx0-ctl node --import tsx scripts/fixture.ts judge --selftest /work/out/x');
	});
});

describe('the probe (a 1 s delay probe of every path, all at once)', () => {
	const r = at('src@local[up=20,rtt=40] a@local[rtt=40] b@local[rtt=200]');
	const probe = lines(r.probe);
	const recv = probe.filter((l) => / recv /.test(l)), send = probe.filter((l) => / send /.test(l));
	it('one receiver per peer, each writing probe-{k}.json in the run directory', () => {
		expect(recv).toEqual([0, 1, 2].map((k) => `docker exec lbfx0-p${k} node /fx/probe.mjs recv 7000 8 > probe-${k}.json &`));
		expect(probe).toContain('cd "$(dirname "$0")"');
	});
	it('one sender per path (the source to each viewer, each viewer to the source), 0.16 Mbit/s of 200 B for 1 s, its k as from', () => {
		expect(send).toEqual([
			'docker exec lbfx0-p0 node /fx/probe.mjs send 10.77.1.2 7000 0.16 1 200 0 &',
			'docker exec lbfx0-p1 node /fx/probe.mjs send 10.77.0.2 7000 0.16 1 200 1 &',
			'docker exec lbfx0-p0 node /fx/probe.mjs send 10.77.2.2 7000 0.16 1 200 0 &',
			'docker exec lbfx0-p2 node /fx/probe.mjs send 10.77.0.2 7000 0.16 1 200 2 &'
		]);
		expect(send).toHaveLength(r.topology.paths.length);
	});
	it('receivers first, then senders, wait, then every modem\'s shaping read back (tc -raw -j)', () => {
		const at = (re: RegExp) => probe.findIndex((l) => re.test(l));
		expect(at(/ recv /)).toBeLessThan(at(/^sleep 1$/));
		expect(at(/^sleep 1$/)).toBeLessThan(at(/ send /));
		expect(probe.lastIndexOf('wait')).toBeGreaterThan(probe.indexOf(send[send.length - 1]));
		const tc = probe.filter((l) => l.startsWith('tc '));
		expect(tc).toHaveLength(6);
		expect(tc).toContain('tc -n lbfx0-m2 -raw -j qdisc show dev mp > qdisc-2-mp.json');
		expect(probe.findIndex((l) => l.startsWith('tc '))).toBeGreaterThan(probe.lastIndexOf('wait'));
	});
	it('the selftest\'s bench: A1 (0.16 Mbit/s of 200 B, 5 s), then R1 (80 Mbit/s offered, 1200 B, 5 s), source to first viewer', () => {
		const st = lines(r.selftest);
		expect(st).toEqual([
			'cd "$(dirname "$0")"',
			'docker exec lbfx0-p1 node /fx/probe.mjs recv 7001 9 > selftest-a1.json &',
			'sleep 1',
			'docker exec lbfx0-p0 node /fx/probe.mjs send 10.77.1.2 7001 0.16 5 200 0',
			'wait',
			'docker exec lbfx0-p1 node /fx/probe.mjs recv 7001 9 > selftest-r1.json &',
			'sleep 1',
			'docker exec lbfx0-p0 node /fx/probe.mjs send 10.77.1.2 7001 80 5 1200 0',
			'wait'
		]);
	});
});

describe('the shaping read back (tc -raw -j qdisc show)', () => {
	const t = at('src@local[up=50,rtt=40] a@local[rtt=40,loss=2]').topology;
	// Real output of the VM's tc (iproute2 7.0.0), `tc -n … -raw -j qdisc show dev mr` after up.sh's two lines
	// `netem delay 10ms loss 1% limit 1000000 seed 1002` and `tbf rate 50mbit burst 16000 limit 625000`: netem's delay
	// in seconds and its loss as a fraction of 1 (0.01 is 1 %), tbf's rate in bytes/s, burst and limit in bytes (limit
	// only with -raw; without it tc prints `lat` alone).
	const real = '[{"kind":"netem","handle":"1:","root":true,"refcnt":11,"options":{"limit":1000000,"delay":{"delay":0.01,"jitter":0,"correlation":0},'
		+ '"loss-random":{"loss":0.01,"correlation":0},"seed":1002,"ecn":false,"gap":0}},{"kind":"tbf","handle":"10:","parent":"1:1",'
		+ '"options":{"rate":6250000,"burst":16000,"burst_raw":"9c40","lat":97440,"limit":625000}}]';
	type Q = { kind: string; options: Record<string, unknown> & { delay: { delay: number } } };
	const [netem0, tbf0] = JSON.parse(real) as Q[];
	const netem = (delay: number, loss = 0): Q => {
		const { 'loss-random': _, ...options } = netem0.options;
		return { ...netem0, options: { ...options, delay: { ...netem0.options.delay, delay }, ...(loss ? { 'loss-random': { loss, correlation: 0 } } : {}) } };
	};
	const tbf = (rate: number, burst: number, limit: number): Q => ({ ...tbf0, options: { ...tbf0.options, rate, burst, limit } });
	const shown = (): Record<string, unknown> => ({
		'lbfx0-m0/mr': [netem(0.01), tbf(6250000, 16000, 625000)],
		'lbfx0-m0/mp': [netem(0.01)],
		'lbfx0-m1/mr': [netem(0.01, 0.01)],
		'lbfx0-m1/mp': [netem(0.01, 0.01)]
	});
	it('the real output, as tc printed it, matches what up.sh set for it', () => {
		const want = qdiscs(at('src@local[up=50,rtt=40] a@local[rtt=40,loss=2]').topology).map((q) => ({ ...q, netns: 'x', dev: 'mr' as const }));
		expect(qdiscMismatches([{ ...want[0], lossPct: 1 }], { 'x/mr': JSON.parse(real) })).toEqual([]);
		expect(qdiscMismatches([want[0]], { 'x/mr': JSON.parse(real) })).toEqual(['x/mr loss 1 ≠ 0']);
	});
	it('the smoke run\'s source uplink (src@local[up=20,rtt=40]: no loss, so no loss-random), as tc printed it', () => {
		const smoke = '[{"kind":"netem","handle":"1:","root":true,"refcnt":11,"options":{"limit":1000000,"delay":{"delay":0.01,"jitter":0,"correlation":0},'
			+ '"seed":1000,"ecn":false,"gap":0}},{"kind":"tbf","handle":"10:","parent":"1:1","options":{"rate":2500000,"burst":16000,"burst_raw":"186a0",'
			+ '"lat":93600,"limit":250000}}]';
		const want = qdiscs(at('src@local[up=20,rtt=40] a@local[rtt=40]').topology);
		expect(qdiscMismatches([want[0]], { 'lbfx0-m0/mr': JSON.parse(smoke) })).toEqual([]);
		expect(qdiscMismatches([want[2]], { 'lbfx0-m1/mr': JSON.parse(smoke) })).toEqual(['lbfx0-m1/mr rate 20 ≠ 0']);
	});
	it('without -raw tc shows no limit: named, never passed', () => {
		const plain = JSON.parse(real) as Q[];
		delete plain[1].options.limit;
		expect(qdiscMismatches([{ ...qdiscs(t)[0], lossPct: 1 }], { 'lbfx0-m0/mr': plain })).toEqual(['lbfx0-m0/mr limit not shown']);
	});
	it('what up.sh set: no mismatch', () => {
		expect(qdiscMismatches(qdiscs(t), shown())).toEqual([]);
	});
	it('tolerates tc\'s rounding (burst through ticks, loss through a u32)', () => {
		const s = shown();
		s['lbfx0-m0/mr'] = [netem(0.010000001), tbf(6250000, 15999, 625000)];
		s['lbfx0-m1/mr'] = [netem(0.01, 0.0099999999)];
		expect(qdiscMismatches(qdiscs(t), s)).toEqual([]);
	});
	it('names what differs', () => {
		const s = shown();
		s['lbfx0-m0/mr'] = [netem(0.012), tbf(5000000, 16000, 500000)];
		s['lbfx0-m1/mp'] = [netem(0.01)];
		expect(qdiscMismatches(qdiscs(t), s)).toEqual([
			'lbfx0-m0/mr delay 12 ≠ 10', 'lbfx0-m0/mr rate 40 ≠ 50', 'lbfx0-m0/mr limit 500000 ≠ 625000', 'lbfx0-m1/mp loss 0 ≠ 1'
		]);
	});
	it('a rate where none was set, and what is missing', () => {
		const s = shown();
		s['lbfx0-m0/mp'] = [netem(0.01), tbf(6250000, 16000, 625000)];
		delete s['lbfx0-m1/mr'];
		s['lbfx0-m1/mp'] = 'garbage';
		expect(qdiscMismatches(qdiscs(t), s)).toEqual(['lbfx0-m0/mp rate 50 ≠ 0', 'lbfx0-m1/mr not shown', 'lbfx0-m1/mp no netem']);
	});
});
