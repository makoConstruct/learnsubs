import { admin } from './admin';
import { internal } from '../convex/_generated/api';
import { findUnopenable, retirable, retireArgs, safeError } from '../src/lib/learnsub/upgrade-library';

const help = `Usage: npm run library:retire -- [--apply --entries 12,26]
Lists the entries that can't be opened from their layers or sealed file with the retained key, by number and reason. Read-only.
--apply --entries retires the numbers you read, deleting their rows and objects for good. It refuses, retiring nothing, if
any is off the fresh list or unreadable: a failed read is never retired here. Requires CONVEX_DEPLOY_KEY and PUBLIC_CONVEX_URL.`;
async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help')) { console.log(help); return; }
	const named = retireArgs(args);
	const { client, backend } = admin();
	const found = await findUnopenable(backend);
	if (!named) {
		for (const { no, reason } of found) console.log(`${no} ${reason}${reason === 'unreadable' ? ' (not retirable here)' : ''}`);
		console.log(`${found.length} unopenable.`);
		return;
	}
	const decision = retirable(found, named);
	if ('refused' in decision) throw new Error(decision.refused);
	for (const no of decision.numbers) {
		await client.mutation(internal.entries.retire, { no });
		console.log(`Retired ${no}.`);
	}
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
