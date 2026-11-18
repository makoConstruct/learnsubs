// A deploy serves only its own build's files, so a page loaded before it fails to load code it hasn't needed yet (the
// player's media code, a catalogue, the next page): the site answers a missing file with index.html, which won't run as
// a module. Vite reports every failed lazy load as 'vite:preloadError'; the page then loads anew to get the new build.
const KEY = 'stale-build-reload';
/** At most one reload in this long, so a file missing from the new build too can't keep reloading the page. */
export const RELOAD_GAP = 30_000;

type Deps = { reachable: () => Promise<boolean>; storage?: Pick<Storage, 'getItem' | 'setItem'>; now: number; reload: () => void };

/** Reloads unless the site doesn't answer (offline: a reload would lose the page) or this tab reloaded for this lately. */
export async function reloadForNewBuild({ reachable, storage, now, reload }: Deps): Promise<boolean> {
	let last = NaN;
	try { last = Number(storage?.getItem(KEY) ?? NaN); } catch { /* storage blocked: reload anyway */ }
	if (now - last < RELOAD_GAP || !(await reachable())) return false;
	try { storage?.setItem(KEY, String(now)); } catch { /* as above */ }
	reload();
	return true;
}

/** Calls `reload` when a lazy load fails, as reloadForNewBuild allows, until the returned cleanup runs. */
export function reloadOnStaleBuild(reload: () => void, target: Window = window) {
	let busy = false;
	const onError = () => {
		if (busy) return;
		busy = true;
		void reloadForNewBuild({
			reachable: () => fetch('/_app/version.json', { cache: 'no-store' }).then((r) => r.ok, () => false),
			storage: (() => { try { return sessionStorage; } catch { return undefined; } })(),
			now: Date.now(),
			reload
		}).finally(() => { busy = false; });
	};
	target.addEventListener('vite:preloadError', onError);
	return () => target.removeEventListener('vite:preloadError', onError);
}
