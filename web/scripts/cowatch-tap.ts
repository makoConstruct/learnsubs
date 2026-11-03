// The collector for a live cowatch session in this machine's browser: see docs/cowatch-tap.md.
//   node --import tsx scripts/cowatch-tap.ts [--port 5290] [--out dir]
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { startTap } from './cowatch-tap-lib';
import { TAP_KEY } from '../src/lib/cowatch/tap-setting';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
const home = join(homedir(), '.cowatch-tap'), tokenFile = join(home, 'token');
mkdirSync(home, { recursive: true, mode: 0o700 });
// Kept, so a browser's setting holds across restarts.
if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString('hex'), { mode: 0o600 });
const token = readFileSync(tokenFile, 'utf8').trim();
const out = arg('out') ?? join(home, new Date().toISOString().replace(/[:.]/g, '-'));
const tap = await startTap({ port: Number(arg('port') ?? 5290), token, out });

console.log(`collecting to ${join(out, 'tap.jsonl')}

in the session's tab, in the console, once:
  localStorage.setItem('${TAP_KEY}', '${JSON.stringify({ port: tap.port, token })}'); location.reload()
to turn it off:
  localStorage.removeItem('${TAP_KEY}'); location.reload()

  curl -s -H 'x-tap-token: ${token}' localhost:${tap.port}/state
  curl -s -H 'x-tap-token: ${token}' 'localhost:${tap.port}/last?kind=snapshot'
  curl -s -H 'x-tap-token: ${token}' localhost:${tap.port}/cmd -d '{"cmd":"snapshot"}'
`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void tap.close().then(() => process.exit(0)));
