import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startTap } from './cowatch-tap-lib';

let out: string, tap: Awaited<ReturnType<typeof startTap>>;
beforeEach(async () => { out = mkdtempSync(join(tmpdir(), 'cowatch-tap-')); tap = await startTap({ port: 0, token: 'secret', out }); });
afterEach(async () => { await tap.close(); rmSync(out, { recursive: true, force: true }); });

const http = (path: string, init: RequestInit = {}, token = 'secret') => fetch(`http://127.0.0.1:${tap.port}${path}`, { ...init, headers: { 'x-tap-token': token } });
const connect = (token = 'secret') => new Promise<WebSocket>((resolve, reject) => {
	const ws = new WebSocket(`ws://127.0.0.1:${tap.port}/?token=${token}`);
	ws.once('open', () => resolve(ws));
	ws.once('error', reject);
});
const until = async (f: () => Promise<boolean> | boolean) => { for (let k = 0; k < 200; k++) { if (await f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('never'); };

describe('the tap collector', () => {
	it('refuses a wrong token, on the socket and over HTTP', async () => {
		await expect(connect('wrong')).rejects.toThrow();
		expect((await http('/state', {}, 'wrong')).status).toBe(401);
	});
	it('keeps what it is sent, and tells it back', async () => {
		const ws = await connect();
		ws.send(JSON.stringify({ kind: 'hello', at: 1, data: { me: 'p' } }));
		ws.send(JSON.stringify({ kind: 'sample', at: 2, data: { n: 1 } }));
		await until(async () => (await (await http('/state')).json()).clients[0]?.sampleAt === 2);
		const state = await (await http('/state')).json();
		expect(state.clients[0]).toMatchObject({ hello: { me: 'p' }, counts: { hello: 1, sample: 1 } });
		expect((await (await http('/last?kind=sample')).json())[0]).toMatchObject({ data: { n: 1 } });
		ws.close();
		await until(() => readFileSync(join(out, 'tap.jsonl'), 'utf8').includes('"disconnect"'));
		const lines = readFileSync(join(out, 'tap.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
		expect(lines.map((l) => l.kind)).toEqual(['connect', 'hello', 'sample', 'disconnect']);
	});
	it('closes with a client still connected, whose last events come after the file is closed', async () => {
		const ws = await connect();
		ws.send(JSON.stringify({ kind: 'sample', at: 1, data: {} }));
		await until(async () => (await (await http('/state')).json()).clients[0]?.sampleAt === 1);
		await tap.close();
		await new Promise((r) => setTimeout(r, 50));
		expect(readFileSync(join(out, 'tap.jsonl'), 'utf8')).toContain('"sample"');
		tap = await startTap({ port: 0, token: 'secret', out });
	});
	it('passes on commands from its list only', async () => {
		const ws = await connect(), got: unknown[] = [];
		ws.on('message', (m) => got.push(JSON.parse(String(m))));
		expect((await http('/cmd', { method: 'POST', body: '{"cmd":"eval","code":"x"}' })).status).toBe(400);
		expect(await (await http('/cmd', { method: 'POST', body: '{"cmd":"snapshot"}' })).json()).toEqual({ sent: 1 });
		await until(() => got.length === 1);
		expect(got).toEqual([{ cmd: 'snapshot' }]);
		ws.close();
	});
});
