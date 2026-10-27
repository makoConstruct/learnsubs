// The kernel backend's channel model as code (design note §3): a run's peers rendered into straight-line shell
// scripts that guest root runs as they are, and the topology the bench reads. Pure: nothing here touches the machine.
//
//   peer netns (container lbfx{r}-p{k})   modem netns lbfx{r}-m{k}                    router netns lbfx{r}-r
//   data0 10.77.k.2  <-veth->  mp 10.77.k.1 | mr 10.78.k.2  <-veth->  r{k} 10.78.k.1  (routes 10.77.k.0/24 via 10.78.k.2)
//
// The modem holds the peer's shaping, never the peer's own netns (no backpressure on its sockets, as behind a real
// modem): mr egress is the peer's uplink, mp egress its downlink, each netem delay rtt/4 loss loss/2 at the root with
// tbf at the rate under it. So A→B is A.up, (A.rtt + B.rtt)/4, B.down: the proxy backend's model, packet for packet.
// Containers talk to the controller on an internal docker network (CDP, the dev server), unshaped; ICE sees data0 only.
import type { Net, Spec } from './cowatch-bench-lib';

/** dir: the run directory as the containers see it (under /work); the host path is workspace + dir.slice(5). */
export type Layout = { run: number; cores: string; ctlCore: string; image: string; workspace: string; dir: string; seed: number };
export type Topology = {
	run: number; prefix: string; dir: string; cores: string; ctl: { container: string; ip: string; core: string };
	peers: { name: string; k: number; container: string; ctlIp: string; dataIp: string; cdp: string; net: Net; nat: string | null }[];
	/** The source and each viewer, both ways: one-way delay (rtt_from + rtt_to) / 4. */
	paths: { from: string; to: string; owdMs: number }[];
};
/** Scripts for guest root: up.sh, down.sh, probe.sh and the selftest's bench.sh whole (from #!); `bench` and `judge`, one
 * line each. */
export type Rendered = { topology: Topology; up: string; down: string; probe: string; selftest: string; bench: (args: string[]) => string;
	judge: (args: string[]) => string };
/** One shaped direction of a modem, as up.sh sets it. Rate 0: no tbf (and no burst or limit). */
export type Qdisc = { netns: string; dev: 'mr' | 'mp'; delayMs: number; lossPct: number; rateMbit: number; limitB: number; burstB: number };

/** Runs at once and peers per run the names and subnets have room for (constraints: 172.31.{77+r}, .{10+k}). */
export const MAX_RUNS = 20, MAX_PEERS = 200;
/** The delay probe of every path (design note §3): 100 packets/s of 200 B (0.19 Mbit/s on the wire), under any cap the matrix
 * uses, so it queues nowhere: tbf's 16 kB burst covers it. The source's uplink carries one per viewer (29 in m30: 5.6
 * Mbit/s). Each sender first sends 1 s of warm-up that the receiver drops (probe.mjs), so each hop's neighbour resolution,
 * whose replies cross the shaped links, isn't measured. A receiver listens `recvSeconds` (startup, warm-up and probe). */
export const PROBE = { port: 7000, mbit: 0.16, size: 200, seconds: 1, recvSeconds: 8 };
/** Chromium as the PoC ran it: ICE on the default route's interface (data0) only, timers unthrottled as Playwright
 * launches it, autoplay for the <video>. CDP on loopback 9222; the peer's forwarder exposes it on 9223. */
const CHROMIUM = 'chromium --headless=new --no-sandbox --remote-debugging-port=9222 --user-data-dir=/tmp/chrome --no-first-run '
	+ '--no-default-browser-check --disable-features=WebRtcHideLocalIpsWithMdns --force-webrtc-ip-handling-policy=default_public_and_private_interfaces '
	+ '--disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding '
	+ '--autoplay-policy=no-user-gesture-required --mute-audio --disable-gpu --disable-dev-shm-usage about:blank';

/** A word for sh: bare when it can't be read otherwise, else single-quoted. */
const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/** A number as tc reads it: no float noise, no trailing zeros. */
const num = (x: number) => String(+x.toFixed(4));

/** A cpuset ("2-3,6") as its cores ([2, 3, 6]). */
export function cpus(cores: string): number[] {
	const out: number[] = [];
	for (const part of cores.split(',')) {
		const m = /^(\d+)(?:-(\d+))?$/.exec(part);
		const a = Number(m?.[1]), b = Number(m?.[2] ?? m?.[1]);
		if (!m || b < a) throw new Error(`bad cpuset ${cores}`);
		for (let c = a; c <= b; c++) out.push(c);
	}
	return out;
}

/** Cores ([2, 3, 6], ascending) as a cpuset ("2-3,6"). */
export function cpuset(cores: number[]): string {
	const parts: string[] = [];
	for (let i = 0; i < cores.length;) {
		let j = i;
		while (j + 1 < cores.length && cores[j + 1] === cores[j] + 1) j++;
		parts.push(j > i ? `${cores[i]}-${cores[j]}` : String(cores[i]));
		i = j + 1;
	}
	return parts.join(',');
}

/** A cpuset ("2-3,6") as the hex mask rps_cpus takes ("4c"), in 32-bit groups past 32 cores. */
export function rpsMask(cores: string): string {
	let mask = 0n;
	for (const c of cpus(cores)) mask |= 1n << BigInt(c);
	const hex = mask.toString(16), groups: string[] = [];
	for (let end = hex.length; end > 0; end -= 8) groups.unshift(hex.slice(Math.max(0, end - 8), end));
	return groups.join(',');
}

/** Each modem's two shaped directions: mr egress = up, mp egress = down. tbf's burst is 1 ms at the rate, at least
 * 16 kB (~10 packets); its limit is `queue` ms at the rate, at least the burst and two packets. */
export function qdiscs(t: Topology): Qdisc[] {
	return t.peers.flatMap((p) => (['mr', 'mp'] as const).map((dev): Qdisc => {
		const rate = dev === 'mr' ? p.net.up : p.net.down, perMs = rate * 125;
		const burstB = rate ? Math.round(Math.max(perMs, 16000)) : 0;
		return { netns: `${t.prefix}-m${p.k}`, dev, delayMs: p.net.rtt / 4, lossPct: p.net.loss / 2, rateMbit: rate, burstB,
			limitB: rate ? Math.round(Math.max(perMs * p.net.queue, burstB + 3000)) : 0 };
	}));
}

/** What `tc -raw -j qdisc show dev {dev}` in each modem (`shown`, by `${netns}/${dev}`) has that `want` doesn't, as
 * "lbfx0-m0/mr rate 40 ≠ 50" (shown ≠ set, in Qdisc's units). Read as the VM's tc (iproute2 7.0.0) prints it: netem
 * `options.delay.delay` in seconds and `options['loss-random'].loss` as a fraction of 1 (0.01 is 1 %); tbf
 * `options.rate` in bytes/s, `burst` and `limit` in bytes. tc prints tbf's limit only with -raw (else `lat` alone), so
 * the readback runs `tc -raw -j`; without it the limit is "not shown". Tolerances: delay 1 µs, loss 0.001 points, rate
 * 0.1 %, burst and limit 1 % (burst goes through ticks, loss through a u32). */
export function qdiscMismatches(want: Qdisc[], shown: Record<string, unknown>): string[] {
	type Shown = { kind?: string; options?: { delay?: { delay?: number }; 'loss-random'?: { loss?: number }; rate?: number; burst?: number; limit?: number } };
	const out: string[] = [];
	const near = (a: number, b: number, abs: number, rel = 0) => Math.abs(a - b) <= Math.max(abs, rel * Math.abs(b));
	for (const w of want) {
		const key = `${w.netns}/${w.dev}`, list = shown[key];
		if (list === undefined) { out.push(`${key} not shown`); continue; }
		const qs: Shown[] = Array.isArray(list) ? list : [];
		const netem = qs.find((q) => q.kind === 'netem')?.options, tbf = qs.find((q) => q.kind === 'tbf')?.options;
		if (!netem) { out.push(`${key} no netem`); continue; }
		const check = (what: string, got: unknown, set: number, abs: number, rel = 0) => {
			if (typeof got !== 'number') out.push(`${key} ${what} not shown`);
			else if (!near(got, set, abs, rel)) out.push(`${key} ${what} ${num(got)} ≠ ${num(set)}`);
		};
		check('delay', (netem.delay?.delay ?? 0) * 1000, w.delayMs, 0.001);
		check('loss', (netem['loss-random']?.loss ?? 0) * 100, w.lossPct, 0.001);
		check('rate', tbf ? Number(tbf.rate) * 8 / 1e6 : 0, w.rateMbit, 1e-6, 0.001);
		if (w.rateMbit && tbf) {
			check('burst', tbf.burst, w.burstB, 1, 0.01);
			check('limit', tbf.limit, w.limitB, 1, 0.01);
		}
	}
	return out;
}

/** The topology of run `layout.run` for these peers (local ones only: each is a container on this machine). */
function topology(peers: Spec[], layout: Layout): Topology {
	const { run } = layout, prefix = `lbfx${run}`, ctlNet = `172.31.${77 + run}`;
	if (!Number.isInteger(run) || run < 0 || run >= MAX_RUNS) throw new Error(`run ${run}: 0 to ${MAX_RUNS - 1}`);
	if (peers.length > MAX_PEERS) throw new Error(`${peers.length} peers: at most ${MAX_PEERS} per run`);
	for (const p of peers) if (p.machine !== 'local') throw new Error(`${p.name} is not local: the kernel backend runs every peer here`);
	const source = peers.find((p) => p.source)!;
	return {
		run, prefix, dir: layout.dir, cores: layout.cores, ctl: { container: `${prefix}-ctl`, ip: `${ctlNet}.2`, core: layout.ctlCore },
		peers: peers.map((p, k) => ({ name: p.name, k, container: `${prefix}-p${k}`, ctlIp: `${ctlNet}.${10 + k}`, dataIp: `10.77.${k}.2`,
			cdp: `${ctlNet}.${10 + k}:9223`, net: p.net, nat: p.nat })),
		paths: peers.filter((p) => !p.source).flatMap((v) => [
			{ from: source.name, to: v.name, owdMs: (source.net.rtt + v.net.rtt) / 4 },
			{ from: v.name, to: source.name, owdMs: (v.net.rtt + source.net.rtt) / 4 }
		])
	};
}

/** A run's peers as scripts for guest root: `up` (containers, links, shaping, NAT blackholes, then each peer's forwarder and
 * Chromium; stops at the first failure), `down` (everything of the run, past any failure, so it also clears a run that
 * died half way), `probe` (every path's delay, then the shaping read back), `selftest` (the selftest's bench.sh), `bench(args)`,
 * the bench in the controller on this topology, and `judge(args)`, fixture.ts judge on the run's directory. */
export function render(peers: Spec[], layout: Layout): Rendered {
	const t = topology(peers, layout), { prefix: x, ctl } = t, R = `${x}-r`, mask = rpsMask(layout.cores);
	const ws = layout.workspace, img = quote(layout.image), ctlNet = `172.31.${77 + t.run}`;
	const rps = (ns: string, dev: string) => `ip netns exec ${ns} sh -c 'echo ${mask} > /sys/class/net/${dev}/queues/rx-0/rps_cpus'`;
	const up = [
		'#!/bin/sh',
		`# ${x}: ${t.peers.length} peers on cores ${t.cores}, controller on core ${ctl.core}. Rendered by scripts/fixture-net.ts; guest root runs it.`,
		...t.peers.map((p) => `#   p${p.k} ${p.name}: up ${p.net.up || '∞'} down ${p.net.down || '∞'} Mbit/s, rtt ${p.net.rtt} ms, loss ${p.net.loss} %, queue ${p.net.queue} ms${p.nat ? `, nat ${p.nat}` : ''}`),
		'set -e',
		'# Containers: the controller (dev server, bench) and one per peer, on an internal network that carries control only.',
		`docker network create --internal --subnet ${ctlNet}.0/24 ${ctl.container} >/dev/null`,
		`docker run -d --name ${ctl.container} --network ${ctl.container} --ip ${ctl.ip} --cpuset-cpus ${quote(ctl.core)} --memory 4g --pids-limit 1024 `
			+ '--security-opt no-new-privileges --user 10000:10000 -e HOME=/work/home -e PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 '
			+ `-e PUBLIC_CONVEX_URL=http://127.0.0.1:3999 -v ${quote(`${ws}:/work`)} -w /work/web ${img} sleep infinity >/dev/null`,
		...t.peers.map((p) => `docker run -d --name ${p.container} --network ${ctl.container} --ip ${p.ctlIp} --cpuset-cpus ${quote(t.cores)} --memory 3g --shm-size 1g `
			+ `--pids-limit 1024 --security-opt no-new-privileges --user 10000:10000 -e HOME=/tmp -v ${quote(`${ws}/web/scripts/fixture:/fx:ro`)} ${img} sleep infinity >/dev/null`),
		'# The router: plain forwarding between the peers\' subnets.',
		`ip netns add ${R}`,
		`ip netns exec ${R} sysctl -qw net.ipv4.ip_forward=1`,
		`ip -n ${R} link set lo up`,
		...t.peers.flatMap((p) => {
			const { k, container: P } = p, M = `${x}-m${k}`;
			return [
				`# p${k} ${p.name}: its netns by name, its modem, modem <-> router, then data0 into the peer (RPS set on fxd${k} before the move: the container's sysfs is read-only).`,
				`ln -sfT /proc/$(docker inspect -f '{{.State.Pid}}' ${P})/ns/net /run/netns/${P}`,
				`ip netns add ${M}`,
				`ip netns exec ${M} sysctl -qw net.ipv4.ip_forward=1`,
				`ip -n ${M} link set lo up`,
				`ip link add mr netns ${M} type veth peer name r${k} netns ${R}`,
				`ip -n ${M} addr add 10.78.${k}.2/24 dev mr`,
				`ip -n ${M} link set mr up`,
				`ip -n ${R} addr add 10.78.${k}.1/24 dev r${k}`,
				`ip -n ${R} link set r${k} up`,
				`ip -n ${R} route add 10.77.${k}.0/24 via 10.78.${k}.2`,
				`ip -n ${M} route add default via 10.78.${k}.1`,
				`ip link add mp netns ${M} type veth peer name fxd${k} netns ${M}`,
				rps(M, `fxd${k}`),
				`ip -n ${M} link set fxd${k} netns ${P}`,
				`ip -n ${P} link set fxd${k} name data0`,
				`ip -n ${P} addr add ${p.dataIp}/24 dev data0`,
				`ip -n ${P} link set data0 up`,
				`ip -n ${M} addr add 10.77.${k}.1/24 dev mp`,
				`ip -n ${M} link set mp up`,
				`ip -n ${P} route replace default via 10.77.${k}.1 dev data0`,
				rps(M, 'mp'), rps(M, 'mr'), rps(R, `r${k}`)
			];
		}),
		'# Shaping: per modem, mr egress = up, mp egress = down; netem at the root (seeded per modem and direction), tbf under it at a rate.',
		...qdiscs(t).flatMap((q, i) => [
			`tc -n ${q.netns} qdisc add dev ${q.dev} root handle 1: netem delay ${num(q.delayMs)}ms${q.lossPct ? ` loss ${num(q.lossPct)}%` : ''} limit 1000000 seed ${layout.seed * 1000 + i}`,
			...(q.rateMbit ? [`tc -n ${q.netns} qdisc add dev ${q.dev} parent 1:1 handle 10: tbf rate ${num(q.rateMbit)}mbit burst ${q.burstB} limit ${q.limitB}`] : [])
		]),
		...nat(t, R),
		'# Each peer\'s forwarder (CDP out, the dev server in) and browser, now that its link is up.',
		...t.peers.flatMap((p) => [`docker exec -d ${p.container} node /fx/fwd.mjs ${ctl.ip}`, `docker exec -d ${p.container} ${CHROMIUM}`]),
		''
	].join('\n');
	const quiet = (cmd: string) => `${cmd} >/dev/null 2>&1 || true`;
	const down = [
		'#!/bin/sh',
		`# ${x}: removes every container, netns and network of the run. Each line goes on past a failure (it may not exist).`,
		...[ctl.container, ...t.peers.map((p) => p.container)].map((c) => quiet(`docker rm -f ${c}`)),
		...t.peers.map((p) => quiet(`ip netns del ${x}-m${p.k}`)),
		quiet(`ip netns del ${R}`),
		...t.peers.map((p) => quiet(`rm -f /run/netns/${p.container}`)),
		quiet(`docker network rm ${ctl.container}`),
		''
	].join('\n');
	const bench = (args: string[]) => [`docker exec ${ctl.container} node --import tsx scripts/cowatch-bench.ts --backend kernel`,
		`--topology ${quote(`${t.dir}/topology.json`)}`, ...args.map(quote), `--json ${quote(`${t.dir}/bench.json`)}`].join(' ');
	const judge = (args: string[]) => [`docker exec ${ctl.container} node --import tsx scripts/fixture.ts judge`, ...args.map(quote), quote(t.dir)].join(' ');
	return { topology: t, up, down, probe: probe(t), selftest: selftest(t), bench, judge };
}

/** probe.sh: every peer receives (probe-{k}.json: one-way delay per sender), then the source sends to each viewer and each
 * viewer to the source, all at once; after them, each modem's shaping as tc shows it (qdisc-{k}-{dev}.json, for
 * qdiscMismatches). Files land next to the script; senders' and tc's errors go to its output (run.sh: probe.log). */
function probe(t: Topology): string {
	const { port, mbit, size, seconds, recvSeconds } = PROBE, byName = new Map(t.peers.map((p) => [p.name, p]));
	return [
		'#!/bin/sh',
		`# ${t.prefix}: a ${seconds} s delay probe of every path (${mbit} Mbit/s of ${size} B, after probe.mjs's 1 s warm-up), all at once. Rendered by scripts/fixture-net.ts.`,
		'cd "$(dirname "$0")"',
		...t.peers.map((p) => `docker exec ${p.container} node /fx/probe.mjs recv ${port} ${recvSeconds} > probe-${p.k}.json &`),
		'sleep 1',
		...t.paths.map(({ from, to }) => {
			const f = byName.get(from)!, d = byName.get(to)!;
			return `docker exec ${f.container} node /fx/probe.mjs send ${d.dataIp} ${port} ${mbit} ${seconds} ${size} ${f.k} &`;
		}),
		'wait',
		...qdiscs(t).map((q) => `tc -n ${q.netns} -raw -j qdisc show dev ${q.dev} > qdisc-${q.netns.slice(t.prefix.length + 2)}-${q.dev}.json`),
		''
	].join('\n');
}

/** The selftest's bench.sh (design note §7, once per machine and kernel), from the source to the first viewer, one after
 * the other: A1, the delay at 0.16 Mbit/s of 200 B; R1, 80 Mbit/s of 1200 B offered, which saturates the source's cap and
 * fills its queue. `fixture.ts judge --selftest` reads selftest-a1.json and selftest-r1.json. */
function selftest(t: Topology): string {
	const [src, a] = t.peers, port = PROBE.port + 1;
	const one = (name: string, mbit: number, size: number) => [
		`docker exec ${a.container} node /fx/probe.mjs recv ${port} 9 > selftest-${name}.json &`,
		'sleep 1',
		`docker exec ${src.container} node /fx/probe.mjs send ${a.dataIp} ${port} ${mbit} 5 ${size} ${src.k}`,
		'wait'
	];
	return ['#!/bin/sh', `# ${t.prefix} selftest: A1 then R1, ${src.name} to ${a.name}. Rendered by scripts/fixture-net.ts.`, 'cd "$(dirname "$0")"',
		...one('a1', PROBE.mbit, PROBE.size), ...one('r1', 80, 1200), ''].join('\n');
}

/** The router's blocks between each pair of nat=symmetric peers, both ways, as the proxy backend blocks them: a policy
 * routing rule that blackholes one subnet's packets to the other (the router routes what it forwards, so the rule
 * drops them there; the guest has no nft). */
function nat(t: Topology, R: string): string[] {
	const sym = t.peers.filter((p) => p.nat === 'symmetric');
	const rules = sym.flatMap((a, i) => sym.slice(i + 1).flatMap((b) => [[a, b], [b, a]]))
		.map(([a, b]) => `ip -n ${R} rule add from 10.77.${a.k}.0/24 to 10.77.${b.k}.0/24 blackhole`);
	return rules.length ? ['# Symmetric NAT on both ends: no path between them.', ...rules] : [];
}
