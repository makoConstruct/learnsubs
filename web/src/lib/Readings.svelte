<script lang="ts">
	// The learner readings switches (picked.svelte.ts `readings`), named for `lang`'s aids (languages.ts READING_AIDS):
	// `furigana` switches the aid over or in place of the words, `romaji` the romanized line.
	import { readingAids } from './languages';
	import { t } from './i18n/index.svelte.ts';
	import { keepReadings, readings } from './picked.svelte.ts';

	let { lang, has = { above: true, line: true } }: { lang: string; has?: { above: boolean; line: boolean } } = $props();
	const label = (id: string) => t(`site.reading.${id}`);
	const aids = $derived(readingAids(lang));
	const missing = $derived([
		...(aids?.above && readings.furigana && !has.above ? [label(aids.above.id)] : []),
		...(aids?.line && readings.romaji && !has.line ? [label(aids.line.id)] : [])
	]);
</script>

{#if aids?.above}<label><input type="checkbox" bind:checked={readings.furigana} onchange={keepReadings} /> {label(aids.above.id)}</label>{/if}
{#if aids?.line}<label><input type="checkbox" bind:checked={readings.romaji} onchange={keepReadings} /> {label(aids.line.id)}</label>{/if}
{#if missing.length}
	<span class="dim small">{t('site.readings.missing', { aids: missing.join(', ') })}</span>
{/if}
