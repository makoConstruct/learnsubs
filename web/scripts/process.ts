import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/** npx/uv spawn deployment descendants: cancellation must stop their entire Unix process group. */
export async function runCommand(program: string, args: string[], cwd: string, signal: AbortSignal, graceMs = 2000) {
	signal.throwIfAborted();
	const child = spawn(program, args, { cwd, stdio: 'inherit', env: process.env, detached: true });
	let failed = false;
	const closed = new Promise<number | null>(resolve => {
		child.once('error', () => { failed = true; });
		child.once('close', resolve);
	});
	const group = (killSignal: NodeJS.Signals | 0) => {
		if (!child.pid) return false;
		try { process.kill(-child.pid, killSignal); return true; }
		catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
	};
	let terminating: Promise<void> | undefined;
	const abort = () => {
		terminating ??= (async () => {
			if (!group('SIGTERM')) return;
			const deadline = Date.now() + graceMs;
			while (group(0) && Date.now() < deadline) await sleep(50);
			// Even if the wrapper has exited, a descendant can still hold its process group.
			group('SIGKILL');
		})();
	};
	signal.addEventListener('abort', abort, { once: true });
	if (signal.aborted) abort();
	try {
		const code = await closed;
		await terminating;
		signal.throwIfAborted();
		if (failed || code !== 0) throw new Error(`${program} failed (${code}).`);
	} finally {
		signal.removeEventListener('abort', abort);
	}
}
