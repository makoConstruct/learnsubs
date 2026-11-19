// Whether the local console is being looked at and used: its polls (admin.svelte.ts) run only then, so a console tab
// left open in the background or on an idle desk reads nothing from the database.

/** How long after the last input a visible page still counts as in use. */
export const IDLE_MS = 600_000;

/** In use at `now`: the page is visible and its last input (`lastInput`) was under `idleMs` ago. */
export function isAwake(now: number, lastInput: number, visible: boolean, idleMs = IDLE_MS): boolean {
	return visible && now - lastInput < idleMs;
}

let awake = $state(true);

// Opening the page counts as input. A timer runs out at the idle time after the last input it knows of, and finding
// newer input then, waits out the rest; input after sleeping wakes at once, as does showing the page again within it.
if (typeof document !== 'undefined') {
	let lastInput = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const check = () => {
		clearTimeout(timer);
		const now = Date.now();
		awake = isAwake(now, lastInput, document.visibilityState === 'visible');
		if (awake) timer = setTimeout(check, lastInput + IDLE_MS - now);
	};
	const input = () => {
		lastInput = Date.now();
		if (!awake) check();
	};
	for (const type of ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const) addEventListener(type, input, { capture: true, passive: true });
	document.addEventListener('visibilitychange', check);
	check();
}

/** `awake` is reactive: true while the page is visible and had input in the last IDLE_MS. */
export const attention = {
	get awake() {
		return awake;
	}
};
