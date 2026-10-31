import { admin, waitIdle } from './admin';
import { internal } from '../convex/_generated/api';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
import { safeError } from '../src/lib/learnsub/unopenable';

const help = `Usage: npm run library:release -- --begin-release OWNER | --end-release OWNER | --wait-idle [--timeout-seconds 900]
A pause on starting jobs, for a release that needs no job running. Requires CONVEX_DEPLOY_KEY and PUBLIC_CONVEX_URL.`;
async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help')) { console.log(help); return; }
	const allowed = new Set(['--begin-release', '--end-release', '--wait-idle', '--timeout-seconds']);
	const values = new Set(['--begin-release', '--end-release', '--timeout-seconds']);
	const parsed = new Map<string, string | true>();
	for (let i = 0; i < args.length; i++) {
		const flag = args[i]; if (!allowed.has(flag) || parsed.has(flag)) throw new Error(`Unknown or duplicate option: ${flag}`);
		if (values.has(flag)) { const value = args[++i]; if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`); parsed.set(flag, value); }
		else parsed.set(flag, true);
	}
	const helpers = ['--begin-release', '--end-release', '--wait-idle'].filter(flag => parsed.has(flag));
	if (helpers.length !== 1) throw new Error('Use one of --begin-release, --end-release or --wait-idle.');
	const { client } = admin();
	if (parsed.has('--begin-release')) {
		await client.mutation(internal.upgrades.beginRelease, { version: LAYERS_VERSION, owner: String(parsed.get('--begin-release')) });
		console.log('Release pause acquired.'); return;
	}
	if (parsed.has('--end-release')) {
		await client.mutation(internal.upgrades.endRelease, { owner: String(parsed.get('--end-release')) });
		console.log('Release pause removed.'); return;
	}
	const timeout = Number(parsed.get('--timeout-seconds') ?? 900);
	if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error('--timeout-seconds must be a positive integer.');
	await waitIdle(client, timeout);
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
