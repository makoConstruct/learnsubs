// A job's debug artefact (learnsubs/artefact.py), for `python -m learnsubs.debug` (learnsubs/debug/fetch.py), from the
// deployment named by PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY. Run from web/ with ../env sourced, as debug-grant.ts is:
//   node --import tsx scripts/debug-artefact.ts list [N]         the latest N jobs (20), one JSON line each
//   node --import tsx scripts/debug-artefact.ts JOB FILM OUT     writes {job, artefact} to OUT as JSON
// The artefact is sealed with the key of the file the job was made from (fingerprint.ts fileKey), which FILM must be:
// the key is made here from FILM and goes nowhere.
import { openAsBlob } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { internal } from '../convex/_generated/api';
import { fileKey } from '../src/lib/fingerprint';
import { unseal } from '../src/lib/sealed';
import { admin } from './admin';

async function main() {
	const [what, film, out, ...rest] = process.argv.slice(2);
	const { client } = admin();
	if (what === 'list') {
		const limit = film === undefined ? 20 : Number(film);
		if (!Number.isFinite(limit) || out !== undefined) throw new Error('usage: debug-artefact.ts list [N]');
		for (const job of await client.query(internal.debug.jobs, { limit })) process.stdout.write(JSON.stringify(job) + '\n');
		return;
	}
	if (!what || !film || !out || rest.length) throw new Error('usage: debug-artefact.ts JOB FILM OUT | list [N]');
	const { url, job } = await client.query(internal.debug.artefact, { jobId: what });
	const got = await fetch(url);
	if (got.status === 404) throw new Error(`job ${what} (${job.status}) stored no debug artefact: it ran before they were kept, never started, or was cut off`);
	if (!got.ok) throw new Error(`the debug artefact could not be read: HTTP ${got.status}`);
	const artefact = await unseal(await got.arrayBuffer(), await fileKey(await openAsBlob(film)));
	if (artefact === null) throw new Error(`${film} isn't the file job ${what} was made from: its key doesn't open the artefact`);
	await writeFile(out, JSON.stringify({ job, artefact }));
}

main().catch((e: unknown) => {
	console.error(e instanceof Error ? e.message : String(e));
	process.exit(1);
});
