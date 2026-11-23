<script lang="ts">
	// The switch between Chinese's two scripts (picked.svelte.ts setChineseScript), for where a Chinese line on the page
	// is stored in both: the player's spoken line and translations (design: "The reader's script"). It shows what is
	// drawn, never the preference alone: on where every Chinese line drawn is traditional, off where every one is
	// simplified, and mixed where they differ (a viewer who reads no Chinese, under a traditional spoken line and a
	// simplified gloss, or one whose older layer has no rendering in their script). Pressing it chooses a script: on,
	// traditional, and off, simplified; pressed mixed, the script other than the one the viewer reads now, so that the
	// lines with a rendering in it change (a viewer who reads traditional, under an older simplified gloss with none,
	// would otherwise press again and again to no effect), and traditional for one who reads neither. The player offers
	// it only where a line on screen has a rendering in another script. Its chip is drawn on or off from `data-state`,
	// rendered from what is drawn, not from :checked (LineChip.svelte says why). Named by Intl for 'Hant'
	// (languages.ts scriptLabel) in the site's language, so it adds no message to the catalogues.
	import type { HanScript } from './learnsub/v3';
	import { i18n } from './i18n/index.svelte.ts';
	import { scriptLabel } from './languages';
	import { readerScript } from './native-language.svelte.ts';
	import { setChineseScript } from './picked.svelte.ts';

	let { drawn }: {
		/** the scripts of the Chinese lines on screen, each side once */
		drawn: readonly HanScript[];
	} = $props();
	const on = $derived(drawn.length > 0 && drawn.every((s) => s === 'Hant'));
	const mixed = $derived(drawn.includes('Hant') && drawn.includes('Hans'));
	// Read anew when the site's language or its script changes (i18n.tag, which setDisplayLocale is given, follows both).
	const label = $derived((i18n.tag, scriptLabel('Hant')));
	/** `mixed` is still as it was before the press. A choice that leaves the lines as they were leaves the box as drawn
	 * too: a viewer who reads neither script presses a mixed switch whose only lines with a rendering are traditional
	 * already (a traditional spoken line with a simplified rendering, over an older simplified gloss with none), so
	 * traditional, chosen, changes nothing drawn; the browser would otherwise leave the box checked over mixed lines. */
	function choose(input: HTMLInputElement) {
		setChineseScript(mixed ? (readerScript() === 'Hant' ? 'Hans' : 'Hant') : input.checked ? 'Hant' : 'Hans');
		input.checked = on;
		input.indeterminate = mixed;
	}
</script>

<label><input type="checkbox" checked={on} data-state={on ? 'on' : mixed ? 'mixed' : 'off'} {@attach (input) => { input.indeterminate = mixed; }} onchange={(e) => choose(e.currentTarget)} /> {label}</label>
