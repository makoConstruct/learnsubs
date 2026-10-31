/** The layers migration's dry run against the functions live before it ships. Only that release needs this: delete this
 * file, its spec, library-precheck.ts, the package.json script and the README's mention at Task 10. */
import { runLibraryUpgrade, type UpgradeBackend } from '../src/lib/learnsub/upgrade-library';

// The live `upgrades.target` takes only this, and its `ready` means this version rather than having layers.
const LIVE_VERSION = 3;
type Live = Pick<UpgradeBackend, 'inventory' | 'inspect'>;
const never = async (): Promise<never> => { throw new Error('The precheck reads only.'); };

function liveBackend(live: Live): UpgradeBackend {
	return {
		inventory: async args => {
			const page = await live.inventory({ ...args, version: LIVE_VERSION });
			return { ...page, entries: page.entries.map(e => ({ ...e, ready: false })) };
		},
		inspect: ({ entryId }) => live.inspect({ entryId, version: LIVE_VERSION }),
		layers: never, prepare: never, commit: never
	};
}
/** Numbers and reasons only. */
export async function precheck(live: Live, transport: typeof fetch = fetch) {
	const report = await runLibraryUpgrade(liveBackend(live), { apply: false }, transport);
	return { ok: report.ok, lines: [
		`${report.entries.length} entries: ${report.pending} can migrate, ${report.blocked} blocked.`,
		...report.entries.filter(e => e.status === 'blocked').map(e => `${e.no} ${e.reason}`)
	] };
}
