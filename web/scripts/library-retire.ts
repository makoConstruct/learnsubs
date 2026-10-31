import { admin } from './admin';
import { internal } from '../convex/_generated/api';
import { findUnopenable, safeError } from '../src/lib/learnsub/upgrade-library';

const help = `Usage: npm run library:retire -- [--apply]
Lists the entries that can't be opened from their sealed file with the retained key, by number and reason. Read-only.
--apply retires each listed entry: its rows and its objects are deleted for good. Requires CONVEX_DEPLOY_KEY and PUBLIC_CONVEX_URL.`;
async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help')) { console.log(help); return; }
	for (const flag of args) if (flag !== '--apply') throw new Error(`Unknown option: ${flag}`);
	const { client, backend } = admin();
	const found = await findUnopenable(backend);
	for (const { no, reason } of found) console.log(`${no} ${reason}`);
	console.log(`${found.length} unopenable.`);
	if (!args.length) return;
	for (const { no } of found) {
		await client.mutation(internal.entries.retire, { no });
		console.log(`Retired ${no}.`);
	}
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
