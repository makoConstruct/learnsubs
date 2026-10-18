import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runCommand } from '../../../scripts/process';

it('stops a publishing descendant even when its npx-like wrapper exits on termination', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'learnsubs-process-'));
	const ready = join(directory, 'ready'), published = join(directory, 'published');
	try {
		await writeFile(join(directory, 'publisher.cjs'), `
			const fs = require('node:fs');
			process.on('SIGTERM', () => {});
			fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
			setTimeout(() => fs.writeFileSync(${JSON.stringify(published)}, 'published'), 1000);
		`);
		await writeFile(join(directory, 'wrapper.cjs'), `
			require('node:child_process').spawn(process.execPath, ['publisher.cjs'], {stdio:'inherit'});
		`);
		const controller = new AbortController();
		const result = runCommand(process.execPath, ['wrapper.cjs'], directory, controller.signal, 50).then(() => 'completed', () => 'interrupted');
		const deadline = Date.now() + 3000;
		while (await readFile(ready, 'utf8').catch(() => '') !== 'ready') {
			if (Date.now() >= deadline) { controller.abort(); throw new Error('Child did not start.'); }
			await sleep(20);
		}
		controller.abort();
		expect(await result).toBe('interrupted');
		await sleep(1100);
		expect(await readFile(published, 'utf8').catch(() => null)).toBeNull();
	} finally { await rm(directory, { recursive: true, force: true }); }
});
