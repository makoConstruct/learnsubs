/** While an upload is running, what stops it without anyone meaning to: the tab closed or reloaded, and the device going
 * to sleep. The browser asks before the tab goes ("Leave site?", in its own words: a page can't choose them), and a
 * screen wake lock is held where the browser has them. A link inside the site still leaves, and cancels the upload. */
interface Lock { released: boolean; release(): Promise<void> }
interface Listens { addEventListener(name: string, f: (e: Event) => void): void; removeEventListener(name: string, f: (e: Event) => void): void }
export interface PageEnv extends Listens {
	document: Listens & { visibilityState: string };
	navigator: { wakeLock?: { request(kind: 'screen'): Promise<Lock> } };
}

/** Starts both; the function returned ends both. */
export function keepOpen(env: PageEnv = globalThis as unknown as PageEnv): () => void {
	let over = false, lock: Lock | undefined, asking = false;
	const ask = (e: Event) => { e.preventDefault(); (e as BeforeUnloadEvent).returnValue = ''; };
	// The browser releases a lock when the tab is hidden, and gives none to a hidden tab.
	const hold = async () => {
		if (over || asking || (lock && !lock.released) || env.document.visibilityState !== 'visible' || !env.navigator.wakeLock) return;
		asking = true;
		try { lock = await env.navigator.wakeLock.request('screen'); } catch { /* refused (battery saver, no permission): the upload goes on */ }
		asking = false;
		if (over) void lock?.release().catch(() => {});
	};
	env.addEventListener('beforeunload', ask);
	env.document.addEventListener('visibilitychange', hold);
	void hold();
	return () => {
		over = true;
		env.removeEventListener('beforeunload', ask);
		env.document.removeEventListener('visibilitychange', hold);
		void lock?.release().catch(() => {});
	};
}
