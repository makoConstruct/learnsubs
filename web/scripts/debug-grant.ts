// Mints a grant for the debugger's relay (learnsubs/debug/relay_client.py runs this for --relay) on the deployment
// named by PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY, and prints it as one JSON line: {token, expires (ms), capUsd, relay},
// relay being the URL of the pipeline's relay endpoint (debug.relayUrl). Run from web/ with ../env sourced, as
// watch-job:prod is:
//   node --import tsx scripts/debug-grant.ts [--cap=USD] [--minutes=N]
// Nothing but the grant goes to stdout; the token is for the run that asked, not for a log.
import { internal } from '../convex/_generated/api';
import { admin } from './admin';

function flag(name: string): number | undefined {
	const given = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
	if (given === undefined) return undefined;
	const n = Number(given.slice(name.length + 3));
	if (!Number.isFinite(n)) throw new Error(`--${name} is a number, not ${given.slice(name.length + 3)}`);
	return n;
}

async function main() {
	const unknown = process.argv.slice(2).filter((a) => !/^--(cap|minutes)=/.test(a));
	if (unknown.length) throw new Error(`unknown arguments: ${unknown.join(' ')}`);
	const { client } = admin();
	const relay = await client.query(internal.debug.relayUrl, {});
	if (!relay) throw new Error("the deployment doesn't know its relay's URL: set DEBUG_RELAY_URL or PIPELINE_URL on it");
	const capUsd = flag('cap'), minutes = flag('minutes');
	const grant = await client.action(internal.debug.grant, {
		...(capUsd === undefined ? {} : { capUsd }),
		...(minutes === undefined ? {} : { minutes })
	});
	process.stdout.write(JSON.stringify({ ...grant, relay }) + '\n');
}

main().catch((e: unknown) => {
	console.error(e instanceof Error ? e.message : String(e));
	process.exit(1);
});
