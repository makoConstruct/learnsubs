import { createWriteStream, mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { parseCommand } from '../src/lib/cowatch/tap';

const MAX_MESSAGE = 8 << 20, MAX_COMMAND = 1 << 16;

export type Tapped = { kind: string; at: number; data: unknown; dropped?: number };
type Client = { id: number; send: (text: string) => void; connected: number; counts: Record<string, number>; last: Record<string, Tapped> };

/** What the tabs send, to `<out>/tap.jsonl`, and each one's latest of each kind. A tab comes over a socket (startTap) or
 * through the bench's pages (cowatch-bench.ts); `client` 0 is the collector's own. */
export function collector(out: string) {
	mkdirSync(out, { recursive: true });
	const file = createWriteStream(join(out, 'tap.jsonl'), { flags: 'a' });
	let ended = false; // a socket's last events can come after the file is closed
	const write = (client: number, kind: string, at: number, data: unknown, dropped?: number) => { if (!ended) file.write(`${JSON.stringify({ client, kind, at, data, ...(dropped && { dropped }) })}\n`); };
	const clients = new Map<number, Client>();
	let next = 1;
	return {
		clients,
		write,
		/** A tab has connected: what it sends goes to `message`, and `leave` when it has gone. */
		add(send: (text: string) => void, about: unknown) {
			const c: Client = { id: next++, send, connected: Date.now(), counts: {}, last: {} };
			clients.set(c.id, c);
			write(c.id, 'connect', c.connected, about);
			return {
				message(raw: string) {
					let m: Tapped;
					try { m = JSON.parse(raw); } catch { return; }
					if (typeof m?.kind !== 'string') return;
					c.counts[m.kind] = (c.counts[m.kind] ?? 0) + 1;
					c.last[m.kind] = m;
					write(c.id, m.kind, m.at, m.data, m.dropped);
				},
				leave() { clients.delete(c.id); write(c.id, 'disconnect', Date.now(), null); }
			};
		},
		end: () => new Promise<void>((resolve) => { ended = true; file.end(resolve); })
	};
}

/** The collector the tap (src/lib/cowatch/tap.ts) connects to: on this machine only, for whoever has its token. Every
 * message goes to `<out>/tap.jsonl`. HTTP: GET /state, GET /last?kind=, POST /cmd (with x-tap-token, which a web page can't
 * send here: nothing answers its preflight). */
export async function startTap(o: { port: number; token: string; out: string }) {
	const log = collector(o.out), { clients } = log;
	const send = (res: import('node:http').ServerResponse, status: number, body: unknown) => {
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(`${JSON.stringify(body)}\n`);
	};
	const read = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
		let body = '';
		req.on('data', (d) => { body += d; if (body.length > MAX_COMMAND) reject(new Error('too long')); });
		req.on('end', () => resolve(body));
		req.on('error', reject);
	});
	const server = createServer(async (req, res) => {
		if (req.headers['x-tap-token'] !== o.token) return send(res, 401, { error: 'token' });
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (req.method === 'GET' && url.pathname === '/state')
			return send(res, 200, { out: o.out, clients: [...clients.values()].map((c) => ({ id: c.id, connected: c.connected, counts: c.counts, hello: c.last.hello?.data, sampleAt: c.last.sample?.at })) });
		if (req.method === 'GET' && url.pathname === '/last') {
			const kind = url.searchParams.get('kind') ?? 'sample';
			return send(res, 200, [...clients.values()].map((c) => ({ id: c.id, ...c.last[kind] })));
		}
		if (req.method === 'POST' && url.pathname === '/cmd') {
			let command;
			try { command = parseCommand(JSON.parse(await read(req))); } catch { /* below */ }
			if (!command) return send(res, 400, { error: 'not a command' });
			for (const c of clients.values()) c.send(JSON.stringify(command));
			log.write(0, 'command', Date.now(), command);
			return send(res, 200, { sent: clients.size });
		}
		send(res, 404, { error: 'unknown' });
	});
	const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
	server.on('upgrade', (req, socket, head) => {
		if (new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('token') !== o.token) {
			socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
			return socket.destroy();
		}
		sockets.handleUpgrade(req, socket, head, (ws) => {
			const c = log.add((text) => ws.send(text), { origin: req.headers.origin });
			ws.on('message', (raw) => c.message(String(raw)));
			ws.on('close', () => c.leave());
			ws.on('error', () => ws.close());
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(o.port, '127.0.0.1', resolve);
	});
	const address = server.address();
	return {
		port: typeof address === 'object' && address ? address.port : o.port,
		close: () => new Promise<void>((resolve) => {
			for (const ws of sockets.clients) ws.terminate();
			sockets.close();
			server.close(() => void log.end().then(resolve));
		})
	};
}
