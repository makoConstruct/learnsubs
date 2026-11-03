// The bench's side of its link proxy, scripts/cowatch-proxy (Rust): every candidate a peer sends is replaced by a port
// there, and what crosses it is shaped by both ends' links. Node's one thread took about 61 µs a packet, a ceiling near
// 157 Mbit/s; it runs on several.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { WIRE_OVERHEAD, type Net, type Quantiles } from './cowatch-bench-lib';

const CRATE = fileURLToPath(new URL('./cowatch-proxy', import.meta.url));
const WORKERS = 4;

export type ProxyStats = { forwarded: number; dropped: number; queued: number; downDrops?: number; blocked: number; failed: number; lateness: Quantiles;
	/** Each pair of symmetric peers, and the packets dropped between them. */
	pairs: [string, string, number][];
	/** Each socket: its port, whose packets it takes and who to, how many it forwarded and dropped, and the UDP payload
	 * bytes it forwarded. */
	sockets: [number, string, string, number, number, number][] };
export const noStats: ProxyStats = { forwarded: 0, dropped: 0, queued: 0, blocked: 0, failed: 0, lateness: { n: 0, p50: 0, p99: 0, max: 0 }, pairs: [], sockets: [] };

/** Cargo is on PATH or where rustup puts it. */
const env = () => ({ ...process.env, PATH: `${process.env.PATH}:${join(homedir(), '.cargo/bin')}` });
export function cargoFound(): boolean {
	try { execFileSync('cargo', ['--version'], { env: env(), stdio: 'ignore' }); return true; } catch { return false; }
}

export class LinkProxy {
	private child: ChildProcess;
	private waiting = new Map<string, (v: Record<string, unknown>) => void>();
	private next = 0;

	/** Builds it if its sources changed (a moment if they didn't) and starts it. */
	constructor() {
		if (!cargoFound()) throw new Error('impaired links need the Rust proxy, and cargo was not found: install Rust from https://rustup.rs');
		execFileSync('cargo', ['build', '--release', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { env: env(), stdio: 'inherit' });
		this.child = spawn(join(CRATE, 'target/release/cowatch-proxy'), ['--overhead', String(WIRE_OVERHEAD), '--workers', String(WORKERS)], { stdio: ['pipe', 'pipe', 'inherit'] });
		createInterface({ input: this.child.stdout! }).on('line', (line) => {
			const m = JSON.parse(line) as Record<string, unknown>, done = this.waiting.get(String(m.id));
			this.waiting.delete(String(m.id));
			done?.(m);
		});
	}
	private send(...words: (string | number)[]) { this.child.stdin!.write(`${words.join(' ')}\n`); }
	private ask(words: (string | number)[]): Promise<Record<string, unknown>> {
		const id = `q${this.next++}`;
		return new Promise((resolve) => {
			this.waiting.set(id, resolve);
			this.send(words[0], id, ...words.slice(1));
		});
	}
	/** Set or change a peer's link; what its queues hold stays. */
	link(name: string, n: Net, symmetric = false) { this.send('link', name, n.rtt, n.loss, n.up, n.down, n.queue, symmetric ? 1 : 0); }
	/** The port standing for `owner`'s candidate at address:port, as `viewer` is to use it. */
	async proxied(owner: string, viewer: string, address: string, port: number): Promise<number> {
		const m = await this.ask(['proxy', owner, viewer, address, port]);
		if (!m.port) throw new Error(`no proxy port for ${owner} at ${address}:${port}`);
		return m.port as number;
	}
	stats(): Promise<ProxyStats> { return this.ask(['stats']) as unknown as Promise<ProxyStats>; }
	resetLateness() { this.send('reset-lateness'); }
	close() { this.child.stdin!.end(); this.child.kill(); }
}
