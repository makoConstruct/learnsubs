<script lang="ts">
	// The learner readings switches (picked.svelte.ts `readings`), named for `lang`'s aids (languages.ts READING_AIDS):
	// `furigana` switches the aid over or in place of the words, `romaji` the romanized line. One not yet touched shows its
	// default (readingsFor).
	import { readingAids } from './languages';
	import { t } from './i18n/index.svelte.ts';
	import { keepReadings, readings, readingsFor } from './picked.svelte.ts';
	import { nativeLanguage } from './native-language.svelte.ts';

	let { lang, has = { above: true, line: true } }: { lang: string; has?: { above: boolean; line: boolean } } = $props();
	const label = (id: string) => t(`site.reading.${id}`);
	const aids = $derived(readingAids(lang)), on = $derived(readingsFor(lang, nativeLanguage.code));
	const choose = (aid: 'furigana' | 'romaji', checked: boolean) => { readings[aid] = checked; keepReadings(); };
	const missing = $derived([
		...(aids?.above && on.furigana && !has.above ? [label(aids.above.id)] : []),
		...(aids?.line && on.romaji && !has.line ? [label(aids.line.id)] : [])
	]);
</script>

{#if aids?.above}<label><input type="checkbox" checked={on.furigana} onchange={(e) => choose('furigana', e.currentTarget.checked)} /> {label(aids.above.id)}</label>{/if}
{#if aids?.line}<label><input type="checkbox" checked={on.romaji} onchange={(e) => choose('romaji', e.currentTarget.checked)} /> {label(aids.line.id)}</label>{/if}
{#if missing.length}
	<span class="dim small">{t('site.readings.missing', { aids: missing.join(', ') })}</span>
{/if}
