/** Switches the dev tweak panel (Tweaks.svelte) sets for looking at something, kept only until the page reloads. The
 * panel is mounted on the dev server alone, so elsewhere they stay off. */
export const devFlags = $state({
	/** the home page plays the English clip (Charade) whoever is looking */
	englishDemo: false
});
