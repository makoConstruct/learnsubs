// The kernel fixture's CLI (design note §3). It writes a run's scripts; guest root runs them (scripts/fixture/run.sh).
//
//   node --import tsx scripts/fixture.ts plan --run 0 --cores 2-5 --ctl-core 1 --dir /work/out/fx/smoke \
//     --peers "src@local[up=20,rtt=40] a@local[rtt=40]" [--seed 1] -- --seconds 30 --mb 32 --bitrate 4
//
// plan: renders the peers (fixture-net.ts) into `dir` (as the containers see it, under /work): topology.json, up.sh,
// down.sh, probe.sh and bench.sh, the bench in the run's controller with `--peers` and the arguments after `--`. On the
// guest, scripts/fixture/plan.sh runs this in the bench image as uid 10000.
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parsePeers } from './cowatch-bench-lib';
import { render } from './fixture-net';

/** Where the fixture lives on the guest (mounted at /work in its containers), and the image its containers run. */
const WORKSPACE = '/var/lib/hermes-swarm/workspace/learnsubs-fixture', IMAGE = 'learnsubs-bench:local';

const [cmd, ...rest] = process.argv.slice(2);
if (cmd !== 'plan') throw new Error(`usage: fixture.ts plan --run R --cores C --ctl-core K --dir /work/… --peers "…" [--seed 1] -- <bench args>`);
const { values: opt, positionals: benchArgs } = parseArgs({ args: rest, allowPositionals: true, options: {
	run: { type: 'string' }, cores: { type: 'string' }, 'ctl-core': { type: 'string' }, dir: { type: 'string' }, peers: { type: 'string' },
	seed: { type: 'string', default: '1' }
} });
for (const k of ['run', 'cores', 'ctl-core', 'dir', 'peers'] as const) if (!opt[k]) throw new Error(`plan needs --${k}`);
const dir = opt.dir!.replace(/\/+$/, '');
if (!/^\/work\/[\w./-]+$/.test(dir) || dir.split('/').includes('..')) throw new Error(`--dir ${opt.dir}: a path under /work, as the containers see it`);
if (!/^\d+$/.test(opt.run!) || !/^\d+$/.test(opt.seed!)) throw new Error('--run and --seed are whole numbers');
// The bench's peers are the plan's: the topology is rendered from them, and the bench checks the two agree.
if (benchArgs.some((a) => /^--(peers|net|topology|backend|json)(=|$)/.test(a))) throw new Error('the bench arguments take no --peers, --net, --topology, --backend or --json: plan sets them');

const r = render(parsePeers(opt.peers!), { run: Number(opt.run), cores: opt.cores!, ctlCore: opt['ctl-core']!, image: IMAGE, workspace: WORKSPACE, dir, seed: Number(opt.seed) });
mkdirSync(dir, { recursive: true });
const write = (name: string, text: string) => writeFileSync(`${dir}/${name}`, text);
write('topology.json', JSON.stringify(r.topology, null, 1) + '\n');
write('up.sh', r.up);
write('down.sh', r.down);
write('probe.sh', `#!/bin/sh\n${r.probe}\n`);
write('bench.sh', `#!/bin/sh\n${r.bench(['--peers', opt.peers!, ...benchArgs])}\n`);
console.log(`${dir}: ${r.topology.peers.length} peers, run ${r.topology.run} (${r.topology.prefix}-*), cores ${r.topology.cores}, controller on ${r.topology.ctl.core}`);
