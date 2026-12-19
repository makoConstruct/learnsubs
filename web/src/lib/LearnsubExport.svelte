<script lang="ts">
	import DownloadMenu from './DownloadMenu.svelte';
	import type { Timings } from './render/timings.ts';
	import { defaultTranslation, hasTranslation } from './learnsub/versions.ts';
	import { languageName, readingAids as aidsOf } from './languages.ts';
	import { nativeLanguage, readerRegion } from './native-language.svelte.ts';
	import { saveAs, saveZip } from './saveas.ts';
	import { downloadName, translationTags, zipName } from './job-labels.ts';
	import { exportedAss } from './learnsub-export.ts';
	import { t } from './i18n/index.svelte.ts';

	/** A learnsub's export menu, as on its job page and its title's page: the translation to save (or all of them, zipped),
	 * named after `video` when there's a handle for it (and saved beside it), else after `title`. `timings` is null until
	 * the learnsub is open, and its buttons are off till then; `onopen` says the menu was opened, for a page that opens the
	 * learnsub only once it's wanted. One in a version's row (`listed`, that version's translations as listed) is its icon,
	 * and offers each translation as a button of its own, off till the learnsub is open: all of a recording's translations
	 * are its title page's to save. */
	let { timings, video, title, saveError = $bindable(''), onopen, listed }: {
		timings: Timings | null; video: FileSystemFileHandle | null; title: string; saveError?: string; onopen?: () => void;
		listed?: readonly { kind: string; language: string; region?: string }[];
	} = $props();

	let selection = $state(0);
	const region = $derived(readerRegion());
	$effect(() => { if (timings) selection = defaultTranslation(timings, nativeLanguage.code, undefined, region); });
	const chosen = $derived(timings && !timings.translations[selection] ? defaultTranslation(timings, nativeLanguage.code, undefined, region) : selection);
	// Reading aids are offered for any spoken language that has them; they start off for the viewer's own (readingsFor).
	const readingAids = $derived(!!timings && !!aidsOf(timings.lang));
	const ready = $derived(!!timings && hasTranslation(timings));
	const tags = $derived(timings ? translationTags(timings.translations) : []);
	const hasReadings = $derived.by(() => {
		// The chosen translation's, or in a version's row, which offers them all, any of them.
		const read = (listed ? timings?.translations ?? [] : [timings?.translations[chosen]]).flatMap((x) => x?.units.flatMap((u) => u.read ?? []) ?? []);
		return { above: read.some((r) => r?.[0]), below: read.some((r) => r?.[1]) };
	});

	const name = (tag: string) => downloadName(video?.name ?? null, title, tag);
	const failed = (n: string) => (e: unknown) => (saveError = t('make.job.saveError', { name: n, reason: (e as Error).message }));
	const label = (x: { kind: string; language: string; region?: string }) => t('translation.label', { language: languageName(x.language, x.region), kind: x.kind });
	const items = $derived(!listed ? undefined : ready ? timings!.translations.map((x, i) => ({ label: label(x), run: () => saveOne(i) })) : listed.map((x) => ({ label: label(x) })));
	function saveOne(i = chosen) {
		const url = URL.createObjectURL(new Blob([exportedAss(timings!, i)], { type: 'text/x-ssa' }));
		const n = name(tags[i]);
		saveAs(url, n, video).then(() => (saveError = ''), failed(n)).finally(() => URL.revokeObjectURL(url));
	}
	function saveEvery() {
		const tm = timings!, n = zipName(video?.name ?? null, title);
		saveZip(async () => tm.translations.map((_, i) => ({ name: name(tags[i]), text: exportedAss(tm, i) })), n, video).then(() => (saveError = ''), failed(n));
	}
</script>

<DownloadMenu subtitles={ready ? () => saveOne() : undefined} {items} all={!listed && ready && timings!.translations.length > 1 ? saveEvery : undefined}
	readingsLang={readingAids ? timings!.lang : ''} {hasReadings} {onopen} icon={!!listed}>
	{#snippet exportOptions()}
		{#if !listed && timings && timings.translations.length > 1}
			<label>{t('make.job.translation')} <select bind:value={selection}>{#each timings.translations as x, i (i)}<option value={i}>{label(x)}</option>{/each}</select></label>
		{/if}
	{/snippet}
</DownloadMenu>
