<script lang="ts">
	// The switch between Chinese's two scripts (picked.svelte.ts setChineseScript), for where a Chinese line on the page
	// is stored in both: the player's spoken line and translations (design: "The reader's script"). It shows what is
	// drawn, never the preference alone: on where every Chinese line drawn is traditional, off where every one is
	// simplified, and mixed where they differ (a viewer who reads no Chinese, under a traditional spoken line and a
	// simplified gloss, or one whose older layer has no rendering in their script). Pressing it chooses a script; a mixed
	// switch pressed turns on (the browser's own behaviour), which chooses traditional. Named by Intl for 'Hant'
	// (languages.ts scriptLabel) in the site's language, so it adds no message to the catalogues.
	import type { HanScript } from './learnsub/v3';
	import { i18n } from './i18n/index.svelte.ts';
	import { scriptLabel } from './languages';
	import { setChineseScript } from './picked.svelte.ts';

	let { drawn }: {
		/** the scripts of the Chinese lines on screen, each side once */
		drawn: readonly HanScript[];
	} = $props();
	const on = $derived(drawn.length > 0 && drawn.every((s) => s === 'Hant'));
	const mixed = $derived(drawn.includes('Hant') && drawn.includes('Hans'));
	// Read anew when the site's language or its script changes (setDisplayLocale follows both).
	const label = $derived((i18n.locale, i18n.second, scriptLabel('Hant')));
	/** A choice that leaves the lines as they were (an older layer with no rendering in it) leaves the box as drawn too. */
	function choose(input: HTMLInputElement) {
		setChineseScript(input.checked ? 'Hant' : 'Hans');
		input.checked = on;
		input.indeterminate = mixed;
	}
</script>

<label><input type="checkbox" checked={on} {@attach (input) => { input.indeterminate = mixed; }} onchange={(e) => choose(e.currentTarget)} /> {label}</label>
