// `npm run debug`: the learnsub debugger's server (python -m learnsubs.debug serve, on 127.0.0.1:3298) and the site in
// admin mode (vite dev on 127.0.0.1:5173), opening /debug. Either stopping, or ctrl-C, stops both. The page needs no
// Convex deployment of its own and no deploy key: the site's layout only needs PUBLIC_CONVEX_URL to be some URL.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

const web = join(import.meta.dirname, '..'), repo = join(web, '..');
const SERVER_PORT = 3298, VITE_PORT = 5173;
// The main checkout, which a worktree's untracked files (.env, web/.env.local) are in.
const main = (() => {
	try { return join(execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim(), '..'); } catch { return repo; }
})();
const first = (paths: string[]) => paths.find((p) => existsSync(p));
// PUBLIC_CONVEX_URL as web/.env.local has it (this checkout's, else the main one's).
const localConvex = () => {
	const file = first([join(web, '.env.local'), join(main, 'web', '.env.local')]);
	const line = file && readFileSync(file, 'utf8').match(/^\s*PUBLIC_CONVEX_URL\s*=\s*['"]?([^'"\s#]+)/m);
	return line ? line[1] : undefined;
};

const free = (port: number) => new Promise<boolean>((done) => {
	const s = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true)));
});
const taken = [[SERVER_PORT, 'the debugger’s server (python -m learnsubs.debug serve)'], [VITE_PORT, 'the dev server (vite)']] as const;
for (const [port, what] of taken) if (!(await free(port))) {
	console.error(`npm run debug: port ${port}, for ${what}, is taken by another process (lsof -nP -iTCP:${port} -sTCP:LISTEN says which).`);
	process.exit(1);
}

// Each in its own process group, so stopping one stops what it started; stdin is left alone so vite doesn't read the
// terminal from a background group.
const start = (name: string, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) => {
	const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], detached: true });
	child.once('error', (e) => { console.error(`npm run debug: ${name} didn’t start: ${e.message}`); stop(1); });
	child.once('exit', (code, signal) => {
		if (!stopping) console.error(`npm run debug: ${name} stopped (${signal ?? `exit ${code}`}); stopping the rest.`);
		stop(code ?? 1);
	});
	return child;
};
const children: ChildProcess[] = [];
let stopping = false, result = 0;
function stop(code: number) {
	if (!stopping) {
		stopping = true; result = code;
		for (const c of children) if (c.pid && c.exitCode === null && c.signalCode === null) try { process.kill(-c.pid, 'SIGTERM'); } catch { /* gone */ }
		setTimeout(() => {
			for (const c of children) if (c.pid) try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ }
			process.exit(result);
		}, 3000).unref();
	}
	if (children.every((c) => c.exitCode !== null || c.signalCode !== null)) process.exit(result);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// .env holds the provider key a run spends with (this checkout's, else the main one's); without it the server still lists
// runs and probes films, but a run fails at its first paid call.
const dotenv = first([join(repo, '.env'), join(main, '.env')]);
if (!dotenv) console.error(`npm run debug: no .env in ${repo} or ${main}: runs will fail at their first paid call.`);
const envFile = dotenv ? ['--env-file', dotenv] : [];
children.push(start('the debugger’s server', 'uv', ['run', ...envFile, 'python', '-m', 'learnsubs.debug', 'serve', `--port=${SERVER_PORT}`], repo));
children.push(start('vite', join(web, 'node_modules/.bin/vite'),
	['dev', '--mode', 'admin', '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort', '--open', '/debug'], web,
	{ ...process.env, PUBLIC_CONVEX_URL: process.env.PUBLIC_CONVEX_URL || localConvex() || 'https://usable-guineapig-437.convex.cloud', LEARNSUBS_DEBUGGER: '1' }));
