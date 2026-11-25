<script lang="ts">
	// The switch between Chinese's two scripts, for where a Chinese line on the page is stored in both. It sets one of two
	// preferences (2026-11-25 design, part 7), by `sets`: 'spoken', the script a film's spoken Chinese or Cantonese line is
	// drawn in (picked.svelte.ts setSpokenChineseScript), the player's switch on such a film, where it changes that line
	// alone and the translations and the site stay in the script the viewer reads; 'reader', the script the viewer reads
	// their own language in (setChineseScript), the player's switch on any other film (its Chinese translations) and the
	// profile's for a Cantonese reader. It shows what is drawn, never the preference alone: on where every Chinese line in
	// `drawn` is traditional, off where every one is simplified, and mixed where they differ (on another film, a simplified
	// gloss under an older traditional subtitle translation with no rendering). Pressing it chooses a script: on,
	// traditional, and off, simplified; pressed mixed, the script other than the one the preference it sets gives now
	// (native-language.svelte.ts spokenLineScript or readerScript), so that the lines with a rendering in it change (a
	// viewer who reads traditional, under an older simplified gloss with none, would otherwise press again and again to no
	// effect), and traditional for one who reads neither. The spoken switch is never mixed: the player gives it the spoken
	// line's script alone, so its mixed press is there only for a caller that would give it more. The player offers it
	// only where a line it sets has a rendering in another script. Its chip is drawn on or off from `data-state`, rendered
	// from what is drawn, not from :checked (LineChip.svelte says why). Named by Intl for 'Hant' (languages.ts
	// scriptLabel) in the site's language, so it adds no message to the catalogues.
	import type { HanScript } from './learnsub/v3';
	import { i18n } from './i18n/index.svelte.ts';
	import { scriptLabel } from './languages';
	import { readerScript, spokenLineScript } from './native-language.svelte.ts';
	import { setChineseScript, setSpokenChineseScript } from './picked.svelte.ts';

	let { drawn, sets = 'reader' }: {
		/** the scripts of the Chinese lines on screen that the switch sets, each side once */
		drawn: readonly HanScript[];
		/** which preference the switch sets: the spoken line's script, or the reader's */
		sets?: 'spoken' | 'reader';
	} = $props();
	const on = $derived(drawn.length > 0 && drawn.every((s) => s === 'Hant'));
	const mixed = $derived(drawn.includes('Hant') && drawn.includes('Hans'));
	// Read anew when the site's language or its script changes (i18n.tag, which setDisplayLocale is given, follows both).
	const label = $derived((i18n.tag, scriptLabel('Hant')));
	/** `mixed` is still as it was before the press. A choice that leaves the lines as they were leaves the box as drawn
	 * too: a viewer who reads neither script presses a mixed switch whose only lines with a rendering are traditional
	 * already (a traditional subtitle translation with a simplified rendering, over an older simplified gloss with none),
	 * so traditional, chosen, changes nothing drawn; the browser would otherwise leave the box checked over mixed lines. */
	function choose(input: HTMLInputElement) {
		const [now, set] = sets === 'spoken' ? [spokenLineScript(), setSpokenChineseScript] : [readerScript(), setChineseScript];
		set(mixed ? (now === 'Hant' ? 'Hans' : 'Hant') : input.checked ? 'Hant' : 'Hans');
		input.checked = on;
		input.indeterminate = mixed;
	}
</script>

<label><input type="checkbox" checked={on} data-state={on ? 'on' : mixed ? 'mixed' : 'off'} {@attach (input) => { input.indeterminate = mixed; }} onchange={(e) => choose(e.currentTarget)} /> {label}</label>
