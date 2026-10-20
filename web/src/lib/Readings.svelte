<script lang="ts">
	// The learner readings switches (picked.svelte.ts `readings`), named for `lang`'s aids (languages.ts READING_AIDS):
	// `furigana` switches the aid over or in place of the words, `romaji` the romanized line.
	import { readingAids } from './languages';
	import { keepReadings, readings } from './picked.svelte.ts';

	let { lang, has = { above: true, line: true } }: { lang: string; has?: { above: boolean; line: boolean } } = $props();
	const aids = $derived(readingAids(lang));
	const missing = $derived([
		...(aids?.above && readings.furigana && !has.above ? [aids.above.label] : []),
		...(aids?.line && readings.romaji && !has.line ? [aids.line.label] : [])
	]);
</script>

{#if aids?.above}<label><input type="checkbox" bind:checked={readings.furigana} onchange={keepReadings} /> {aids.above.label}</label>{/if}
{#if aids?.line}<label><input type="checkbox" bind:checked={readings.romaji} onchange={keepReadings} /> {aids.line.label}</label>{/if}
{#if missing.length}
	<span class="dim small">{missing.join(', ')}: none in this learnsub, which may have been made before readings were kept.</span>
{/if}
