import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { runCommand } from './process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { admin, waitIdle } from './admin';
import { deploymentConfig } from './deployment-config';
import { internal } from '../convex/_generated/api';
import { CURRENT_VERSION } from '../src/lib/learnsub/versions';
import { findUnopenable, runLibraryUpgrade, safeError } from '../src/lib/learnsub/upgrade-library';
import { release, type ReleaseTarget } from '../src/lib/learnsub/release';

const web = fileURLToPath(new URL('../', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const capture = promisify(execFile);
const termination = new AbortController();
const command = (program: string, args: string[], cwd = web) => runCommand(program, args, cwd, termination.signal);
async function ensureLibraryKey() {
	// Never stream this command's output or include its arguments in an exception.
	try {
		const { stdout } = await capture('npx', ['convex', 'env', 'get', 'LIBRARY_KEY_SECRET', '--prod'], { cwd: web });
		const key = stdout.trim();
		if (key && !/^[a-f0-9]{64}$/.test(key)) throw new Error('invalid');
		if (!key) {
			await capture('npx', ['convex', 'env', 'set', 'LIBRARY_KEY_SECRET', randomBytes(32).toString('hex'), '--prod'], { cwd: web });
			console.log('Created the production library key.');
		} else console.log('Preserved the production library key.');
	} catch { throw new Error('Could not read, validate or initialize LIBRARY_KEY_SECRET; release blocked.'); }
}
async function verifySite(site: string) {
	const expected = await readFile(new URL('../build/index.html', import.meta.url), 'utf8');
	for (let attempt = 0; attempt < 6; attempt++) {
		try {
			const response = await fetch(`${site}/?deploycheck=${randomUUID()}`, { signal: AbortSignal.any([termination.signal, AbortSignal.timeout(20_000)]), cache: 'no-store' });
			if (response.ok && await response.text() === expected) { console.log('Configured site serves the new build.'); return; }
		} catch { /* Retry propagation and transient network failures. */ }
		if (attempt < 5) await sleep(10_000, undefined, { signal: termination.signal });
	}
	throw new Error('Configured site does not serve the new build; client version has not been activated.');
}
async function main() {
	const args = process.argv.slice(2);
	if (args[0] === '--help') { console.log('Usage: npm run deploy -- [web|pipeline|all]\nAutomatic archive upgrades are temporarily off. Set LEARNSUBS_AUTO_UPGRADE=true to enable them. Otherwise, only the requested target deploys.'); return; }
	const target = args[0] ?? 'web';
	if (args.length > 1 || !['web', 'pipeline', 'all'].includes(target)) throw new Error('Expected web, pipeline or all.');
	const deployment = deploymentConfig(process.env);
	await readFile(resolve(web, deployment.wranglerConfig)); // Fail before contacting a deployment if the config is missing.
	const { client, backend } = admin();
	const automaticUpgrades = process.env.LEARNSUBS_AUTO_UPGRADE === 'true';
	if (!automaticUpgrades) console.log(`Automatic archive upgrades disabled; deploying ${target} without archive migration or client-version activation.`);
	const owner = process.env.RELEASE_OWNER ?? `release-local-${randomUUID()}`;
	for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => termination.abort(new Error(`Release interrupted by ${signal}.`)));
	const migrate = async (apply: boolean) => {
		if (!apply) {
			const unopenable = await findUnopenable(backend);
			if (unopenable.length) throw new Error(`Entries that can't be opened: ${unopenable.length}; release blocked. See npm run library:retire.`);
		}
		const report = await runLibraryUpgrade(backend, { apply, requireCurrent: apply });
		console.log(JSON.stringify(report, null, 2));
		if (!report.ok) throw new Error('Library upgrade incomplete; release blocked. Recover the reported entries and rerun.');
	};
	await release({
		backend: async () => {
			// A pipeline release leaves Convex as deployed, unless an archive upgrade may need it (release.ts).
			if (target === 'pipeline' && !automaticUpgrades) { console.log('Pipeline only: Convex functions left as deployed.'); return; }
			await ensureLibraryKey();
			await command('npx', ['convex', 'deploy', '-y', '--cmd', 'vite build', '--cmd-url-env-var-name', 'PUBLIC_CONVEX_URL']);
			// Rebuild the library rows and totals (idempotent; it pages through the entries in the background).
			await client.mutation(internal.entries.backfill, {});
			// And clear out what the database kept before 2026-10-25 (cleanup.ts; also in the background).
			await client.mutation(internal.cleanup.run, {});
		},
		current: async () => (await client.query(internal.upgrades.releaseStatus, {})).minimumClientVersion >= CURRENT_VERSION,
		credentials: async selected => {
			const required = [
				...(selected !== 'pipeline' ? ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'] : []),
				...(selected !== 'web' ? ['MODAL_TOKEN_ID', 'MODAL_TOKEN_SECRET'] : [])
			];
			for (const name of required) if (!process.env[name]) throw new Error(`Missing ${name}.`);
		},
		preflight: () => migrate(false),
		pause: async () => {
			await client.mutation(internal.upgrades.beginRelease, { owner, version: CURRENT_VERSION });
			console.log(`Release pause owner: ${owner}`);
		},
		drain: () => waitIdle(client, 900, termination.signal),
		upgrade: () => migrate(true),
		pipeline: async () => {
			const { stdout } = await capture('uv', ['export', '--frozen', '--format', 'requirements-txt', '--no-hashes'], { cwd: root });
			const modal = stdout.match(/^modal==[^\s;]+/m)?.[0];
			if (!modal) throw new Error('The lockfile has no Modal version.');
			// The MMS GPU app first: the pipeline's alignment calls it by name.
			for (const app of ['learnsubs.mms', 'learnsubs.serve']) {
				await command('uv', ['run', '--no-project', '--python', '3.12', '--with', modal, 'modal', 'deploy', '-m', app], root);
			}
			// Advertise new job formats only after their processing code is live.
			await command('npx', ['convex', 'env', 'set', 'PIPELINE_FORMAT_VERSION', String(CURRENT_VERSION), '--prod']);
		},
		web: () => command('npx', ['wrangler', 'deploy', '--config', deployment.wranglerConfig]),
		verify: () => verifySite(deployment.siteUrl),
		resume: async activate => {
			try {
				await client.mutation(internal.upgrades.endRelease, { owner, activate });
				console.log('Release pause removed.');
			} catch {
				throw new Error(`Could not remove release pause. Recover with: npm run library:upgrade -- --end-release ${owner}`);
			}
		}
	}, target as ReleaseTarget, termination.signal, automaticUpgrades);
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
