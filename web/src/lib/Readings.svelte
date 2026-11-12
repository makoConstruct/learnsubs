<script lang="ts">
	// The learner readings switches (picked.svelte.ts `readings`), named for `lang`'s aids (languages.ts READING_AIDS):
	// `above` switches the aid over or in place of the words, `below` the romanized line. One not yet touched shows its
	// default (readingsFor). `aboveSize`, given the aid's name, is drawn beside the switch of an aid drawn over the words.
	import type { Snippet } from 'svelte';
	import { readingAids } from './languages';
	import { t } from './i18n/index.svelte.ts';
	import { keepReadings, readings, readingsFor } from './picked.svelte.ts';
	import { nativeLanguage } from './native-language.svelte.ts';

	let { lang, has = { above: true, below: true }, aboveSize }: { lang: string; has?: { above: boolean; below: boolean }; aboveSize?: Snippet<[string]> } = $props();
	const label = (id: string) => t(`site.reading.${id}`);
	const aids = $derived(readingAids(lang)), on = $derived(readingsFor(lang, nativeLanguage.code));
	const choose = (aid: 'above' | 'below', checked: boolean) => { readings[aid] = checked; keepReadings(); };
	const missing = $derived([
		...(aids?.above && on.above && !has.above ? [label(aids.above.id)] : []),
		...(aids?.below && on.below && !has.below ? [label(aids.below.id)] : [])
	]);
</script>

{#if aids?.above}<label><input type="checkbox" checked={on.above} onchange={(e) => choose('above', e.currentTarget.checked)} /> {label(aids.above.id)}</label>{#if aids.above.draw === 'ruby'}{@render aboveSize?.(label(aids.above.id))}{/if}{/if}
{#if aids?.below}<label><input type="checkbox" checked={on.below} onchange={(e) => choose('below', e.currentTarget.checked)} /> {label(aids.below.id)}</label>{/if}
{#if missing.length}
	<span class="dim small">{t('site.readings.missing', { aids: missing.join(', ') })}</span>
{/if}
