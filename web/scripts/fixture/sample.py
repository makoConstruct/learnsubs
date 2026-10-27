#!/usr/bin/env python3
"""The kernel fixture's host-side sampler (guest root; the PoC's cpu.py, per run). Every second it appends one HostRow
(scripts/fixture-validity.ts) to D/host.jsonl: softirq per core (/proc/stat, % of that core); the run's cores' ksoftirqd
threads (cores); per container of the run its cgroup's cpu.stat usage_usec and nr_throttled and cpu.pressure some total
(cumulative) and its busiest thread over that second (cgroup.procs -> /proc/{pid}/task/*/stat, [comm, cores]). It writes
D/before.json at start and D/after.json once D/done exists (per peer its netns's Udp InDatagrams and RcvbufErrors, per
modem `tc -s -j qdisc show`), then exits; it also exits if run.sh dies (its parent changes). It runs on core 0, the guest's.
   sample.py <host run dir>"""
import json, os, subprocess, sys, time

D = sys.argv[1]
T = json.load(open(f'{D}/topology.json'))
HZ = os.sysconf('SC_CLK_TCK')
PPID = os.getppid()
os.sched_setaffinity(0, {0})

def cpuset(s):
    out = set()
    for part in s.split(','):
        a, _, b = part.partition('-')
        out.update(range(int(a), int(b or a) + 1))
    return out

CORES = cpuset(T['cores']) | cpuset(T['ctl']['core'])
NAMES = [T['ctl']['container']] + [p['container'] for p in T['peers']]
try:  # as run() below: over 10 s, no cgroups (the judge then names each container's missing samples)
    ids = subprocess.run(['docker', 'inspect', '--format', '{{.Name}} {{.Id}}', *NAMES], capture_output=True, text=True, timeout=10).stdout.split()
except subprocess.TimeoutExpired:
    ids = []
CG = {name.lstrip('/'): f'/sys/fs/cgroup/system.slice/docker-{cid}.scope' for name, cid in zip(ids[::2], ids[1::2])}

def ticks(stat):  # utime + stime of a /proc/.../stat line, and its comm
    head, _, tail = stat.rpartition(')')
    f = tail.split()
    return head.partition('(')[2], int(f[11]) + int(f[12])

KSOFTIRQD = []
for pid in os.listdir('/proc'):
    try:
        if pid.isdigit() and open(f'/proc/{pid}/comm').read().strip() in {f'ksoftirqd/{c}' for c in CORES}:
            KSOFTIRQD.append(pid)
    except OSError:
        pass

def soft():
    r = {}
    for line in open('/proc/stat'):
        f = line.split()
        if f[0].startswith('cpu') and f[0] != 'cpu':
            r[f[0][3:]] = int(f[7])  # user nice system idle iowait irq softirq
    return r

def ksoftirqd():
    t = 0
    for pid in KSOFTIRQD:
        try:
            t += ticks(open(f'/proc/{pid}/stat').read())[1]
        except OSError:
            pass
    return t

def cgroup(d):
    try:
        st = dict(l.split() for l in open(f'{d}/cpu.stat'))
        some = next(l for l in open(f'{d}/cpu.pressure') if l.startswith('some'))
        return {'usageUs': int(st['usage_usec']), 'throttled': int(st['nr_throttled']), 'psiSomeUs': int(some.rsplit('total=', 1)[1])}
    except (OSError, KeyError, StopIteration, ValueError):
        return None

def threads(d):  # tid -> (comm, ticks) of every thread in the cgroup
    r = {}
    try:
        pids = open(f'{d}/cgroup.procs').read().split()
    except OSError:
        return r
    for pid in pids:
        try:
            tids = os.listdir(f'/proc/{pid}/task')
        except OSError:
            continue
        for tid in tids:
            try:
                r[tid] = ticks(open(f'/proc/{pid}/task/{tid}/stat').read())
            except OSError:
                pass
    return r

def run(*cmd):  # its output; '' if it takes over 10 s (that peer's or modem's entry is then missing, the rest stand)
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=10).stdout
    except subprocess.TimeoutExpired:
        return ''

def snapshot():
    udp, tc = {}, {}
    for p in T['peers']:
        rows = [l.split() for l in run('ip', 'netns', 'exec', p['container'], 'cat', '/proc/net/snmp').splitlines() if l.startswith('Udp:')]
        if len(rows) == 2:
            u = dict(zip(rows[0][1:], rows[1][1:]))
            udp[p['container']] = {'in': int(u['InDatagrams']), 'rcvbufErrors': int(u['RcvbufErrors'])}
        ns = f"{T['prefix']}-m{p['k']}"
        try:
            tc[ns] = json.loads(run('tc', '-n', ns, '-s', '-j', 'qdisc', 'show'))
        except ValueError:
            pass
    return {'udp': udp, 'tc': tc}

def write(name, x):
    with open(f'{D}/{name}.tmp', 'w') as o:
        json.dump(x, o)
    os.rename(f'{D}/{name}.tmp', f'{D}/{name}')

with open(f'{D}/host.jsonl', 'w') as o:
    s0, k0, th0, t0 = soft(), ksoftirqd(), {n: threads(d) for n, d in CG.items()}, time.time()
    write('before.json', snapshot())
    while True:
        time.sleep(1)
        if os.getppid() != PPID:
            sys.exit(1)  # run.sh is gone: nobody to write after.json for
        s1, k1, th1, t1 = soft(), ksoftirqd(), {n: threads(d) for n, d in CG.items()}, time.time()
        dt = t1 - t0
        row = {'t': round(t1, 3), 'soft': {c: round((v - s0.get(c, v)) / HZ / dt * 100, 1) for c, v in s1.items()},
               'ksoftirqd': round((k1 - k0) / HZ / dt, 3), 'containers': {}, 'busiest': {}}
        for n, d in CG.items():
            c = cgroup(d)
            if c:
                row['containers'][n] = c
            use = [(comm, (t - th0[n].get(tid, (comm, 0))[1]) / HZ / dt) for tid, (comm, t) in th1[n].items()]
            comm, cores = max(use, key=lambda x: x[1], default=('', 0))
            row['busiest'][n] = [comm, round(cores, 2)]
        o.write(json.dumps(row) + '\n'); o.flush()
        s0, k0, th0, t0 = s1, k1, th1, t1
        if os.path.exists(f'{D}/done'):
            write('after.json', snapshot())
            break
