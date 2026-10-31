import { admin } from './admin';
import { precheck } from './library-precheck-lib';
import { safeError } from '../src/lib/learnsub/upgrade-library';

async function main() {
	const { ok, lines } = await precheck(admin().backend);
	for (const line of lines) console.log(line);
	if (!ok) process.exitCode = 1;
}
main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
