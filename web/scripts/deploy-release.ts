import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { runCommand } from './process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { admin } from './admin';
import { deploymentConfig } from './deployment-config';
import { internal } from '../convex/_generated/api';
import { isPair, newSigningKey, signingKeyOf } from '../convex/cowatchKey';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
import { requireOpenable, safeError } from '../src/lib/learnsub/unopenable';
import { release, type ReleaseTarget } from '../src/lib/learnsub/release';
import { deleteFormat4, format5Backend, migrateToFormat5 } from './library-format5';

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
/** Cowatch's signing key (convex/cowatchKey.ts): made if there's none, else checked to be a key whose halves match. */
async function ensureCowatchKey() {
	// As ensureLibraryKey: never stream this command's output or include its arguments in an exception.
	let made = false;
	try {
		const { stdout } = await capture('npx', ['convex', 'env', 'get', 'COWATCH_SIGNING_JWK', '--prod'], { cwd: web });
		const raw = stdout.trim();
		if (!raw) {
			await capture('npx', ['convex', 'env', 'set', 'COWATCH_SIGNING_JWK', await newSigningKey(), '--prod'], { cwd: web });
			made = true;
		} else if (!(await isPair(signingKeyOf(raw)))) throw new Error('invalid');
	} catch { throw new Error('Could not read, validate or initialize COWATCH_SIGNING_JWK; release blocked.'); }
	console.log(made ? 'Created the production cowatch signing key.' : 'Preserved the production cowatch signing key.');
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
	throw new Error('Configured site does not serve the new build.');
}
async function main() {
	const args = process.argv.slice(2);
	if (args[0] === '--help') { console.log('Usage: npm run deploy -- [web|pipeline|all]\nOnly the requested target deploys. A web release rewrites any layer still in an older format, then opens every entry before the site goes live, and any that can\'t be rewritten or opened stops it.'); return; }
	const target = args[0] ?? 'web';
	if (args.length > 1 || !['web', 'pipeline', 'all'].includes(target)) throw new Error('Expected web, pipeline or all.');
	const deployment = deploymentConfig(process.env);
	await readFile(resolve(web, deployment.wranglerConfig)); // Fail before contacting a deployment if the config is missing.
	const { client, backend } = admin();
	for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => termination.abort(new Error(`Release interrupted by ${signal}.`)));
	await release({
		credentials: async selected => {
			const required = [
				...(selected !== 'pipeline' ? ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'] : []),
				...(selected !== 'web' ? ['MODAL_TOKEN_ID', 'MODAL_TOKEN_SECRET'] : [])
			];
			for (const name of required) if (!process.env[name]) throw new Error(`Missing ${name}.`);
		},
		functions: async () => {
			await ensureLibraryKey();
			await ensureCowatchKey();
			await command('npx', ['convex', 'deploy', '-y', '--cmd', 'vite build', '--cmd-url-env-var-name', 'PUBLIC_CONVEX_URL']);
		},
		// The archive's move to format 5 (library-format5.ts): nothing to do, and no pause needed, once it has been made.
		migrate: async () => { await migrateToFormat5(format5Backend(client), { signal: termination.signal }); },
		preflight: () => requireOpenable(backend),
		cleanup: async () => {
			// Rebuild the library rows and totals (idempotent; it pages through the entries in the background).
			await client.mutation(internal.entries.backfill, {});
			// And clear out what the database kept from before (cleanup.ts; also in the background).
			await client.mutation(internal.cleanup.run, {});
			await client.mutation(internal.library.rebuild, {});
		},
		pipeline: async () => {
			const { stdout } = await capture('uv', ['export', '--frozen', '--format', 'requirements-txt', '--no-hashes'], { cwd: root });
			const modal = stdout.match(/^modal==[^\s;]+/m)?.[0];
			if (!modal) throw new Error('The lockfile has no Modal version.');
			// The CTC GPU app first: the pipeline's alignment calls it by name.
			for (const app of ['learnsubs.ctc.remote', 'learnsubs.serve']) {
				await command('uv', ['run', '--no-project', '--python', '3.12', '--with', modal, 'modal', 'deploy', '-m', app], root);
			}
			// Advertise new job formats only after their processing code is live.
			await command('npx', ['convex', 'env', 'set', 'PIPELINE_FORMAT_VERSION', String(LAYERS_VERSION), '--prod']);
		},
		web: () => command('npx', ['wrangler', 'deploy', '--config', deployment.wranglerConfig]),
		verify: () => verifySite(deployment.siteUrl),
		// Every entry has opened from its format 5 layers and the site that reads them is live: only now do the format 4
		// objects go. A failure here fails the release, and the next one deletes what is left.
		prune: async () => { await deleteFormat4(format5Backend(client), console.log, termination.signal); }
	}, target as ReleaseTarget, termination.signal);
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
