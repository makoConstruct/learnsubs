import { admin, waitIdle } from './admin';
import { internal } from '../convex/_generated/api';
import { CURRENT_VERSION } from '../src/lib/learnsub/versions';
import { runLibraryUpgrade, safeError } from '../src/lib/learnsub/upgrade-library';

const help = `Usage: npm run library:upgrade -- [--apply] [--entry NUMBER] [--require-current] [--concurrency 2]
Preview is read-only; all migrations are free. Requires CONVEX_DEPLOY_KEY and PUBLIC_CONVEX_URL.
Release helpers: --begin-release OWNER, --end-release OWNER [--activate], --wait-idle [--timeout-seconds 900].`;
async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help')) { console.log(help); return; }
	const allowed = new Set(['--apply', '--require-current', '--free-only', '--entry', '--concurrency', '--begin-release', '--end-release', '--wait-idle', '--timeout-seconds', '--activate']);
	const values = new Set(['--entry', '--concurrency', '--begin-release', '--end-release', '--timeout-seconds']);
	const parsed = new Map<string, string | true>();
	for (let i = 0; i < args.length; i++) {
		const flag = args[i]; if (!allowed.has(flag) || parsed.has(flag)) throw new Error(`Unknown or duplicate option: ${flag}`);
		if (values.has(flag)) { const value = args[++i]; if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`); parsed.set(flag, value); }
		else parsed.set(flag, true);
	}
	const number = (flag: string, fallback?: number) => {
		if (!parsed.has(flag)) return fallback;
		const value = Number(parsed.get(flag));
		if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${flag} must be a positive integer.`);
		return value;
	};
	const { client, backend } = admin();
	const helpers = ['--begin-release', '--end-release', '--wait-idle'].filter(flag => parsed.has(flag));
	if (helpers.length > 1 || (helpers.length && ['--apply', '--entry', '--require-current', '--concurrency'].some(flag => parsed.has(flag))))
		throw new Error('Use one release helper at a time, separately from upgrade options.');
	if (parsed.has('--begin-release')) {
		await client.mutation(internal.upgrades.beginRelease, { version: CURRENT_VERSION, owner: String(parsed.get('--begin-release')) });
		console.log('Release pause acquired.'); return;
	}
	if (parsed.has('--end-release')) {
		await client.mutation(internal.upgrades.endRelease, { owner: String(parsed.get('--end-release')), ...(parsed.has('--activate') && { activate: true }) });
		console.log('Release pause removed.'); return;
	}
	if (parsed.has('--activate')) throw new Error('--activate requires --end-release.');
	if (parsed.has('--wait-idle')) {
		await waitIdle(client, number('--timeout-seconds', 900)); return;
	}
	const report = await runLibraryUpgrade(backend, { apply: parsed.has('--apply'), requireCurrent: parsed.has('--require-current'),
		entry: number('--entry'), concurrency: number('--concurrency', 2) });
	console.log(JSON.stringify(report, null, 2));
	if (!report.ok) process.exitCode = 1;
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
