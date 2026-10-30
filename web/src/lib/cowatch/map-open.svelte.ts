// Whether the swarm map (SwarmMap.svelte) is open under the player: set by "network map" beside "telemetry" in the chat,
// which is drawn inside the player, and kept in localStorage like the chat's other choices. `reveal`: the button has just opened
// it, so it scrolls into view when it appears (and clears this); not kept.
const KEY = 'cowatch-map';
let open = $state((() => { try { return localStorage.getItem(KEY) === 'open'; } catch { return false; } })());

export const mapView: { open: boolean; reveal: boolean } = {
	reveal: false,
	get open() { return open; },
	set open(value: boolean) {
		open = value;
		try { localStorage.setItem(KEY, value ? 'open' : 'closed'); } catch { /* private window */ }
	},
};
