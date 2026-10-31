<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '../../../../convex/_generated/api';
	import DropZone from '#lib/DropZone.svelte';
	import { picked } from '#lib/picked.svelte.ts';
	import { rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fingerprint } from '#lib/fingerprint.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { displayTitles } from '#lib/library/metadata.ts';
	import { displayLocaleNow, languageName } from '#lib/languages.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { i18n, t, tAround } from '#lib/i18n/index.svelte.ts';

	let no = $derived(Number(page.params.no));
	const entry = useQuery(api.entries.byNo, () => ({ no }));
	let e = $derived(entry.data);
	const layers = useQuery(api.entries.layers, () => (entry.data ? { entryId: entry.data._id } : 'skip'));
	let sources = $derived(layers.data?.sources ?? []);
	type Listed = (typeof sources)[number];
	const cueCounts = (s: Listed) => [t('site.entry.cuesSpoken', { n: fmtN(s.cues) }), ...s.translations.map(x => t('site.entry.cuesTranslation', { n: fmtN(x.cues), label: t('translation.label', { language: languageName(x.language), kind: x.kind }) }))].join(' · ');
	const day = (ms: number) => (i18n.locale, new Date(ms).toLocaleDateString(displayLocaleNow(), { day: 'numeric', month: 'short', year: 'numeric' }));

	let error = $state('');
	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		error = '';
		Object.assign(picked, { file: f, handle, fp: null }); // never the last video's fingerprint
		rememberVideo(handle);
		try {
			const fp = await fingerprint(f);
			if (picked.file !== f) return;
			picked.fp = fp;
			goto(`/watch?entry=${no}`);
		} catch (err) {
			if (picked.file === f) error = t('site.entry.readError', { name: f.name, message: err instanceof Error ? err.message : String(err) });
		}
	}
</script>

<svelte:head><title>{t('site.entry.pageTitle', { title: e ? e.title : t('site.entry.kicker') })}</title></svelte:head>

{#if entry.isLoading}
	<div class="mast measure"><p class="dim">{t('site.entry.loading')}</p></div>
{:else if !e}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kicker')}</div>
		<h1>{t('site.notFound')}</h1>
		<p class="intro">{t('site.entry.notFound')}</p>
		<p><a href="/listings">{t('site.entry.search')}</a></p>
	</div>
{:else}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kickerNo', { no: entryNo(e.no) })}</div>
		<h1 dir="auto">{e.title}</h1>
		{#if e.media}{@const names = displayTitles(e.media, nativeLanguage.code)}
			{#if names.romanized}<p class="sub">{names.romanized}</p>{/if}
			{#if names.localized}<p class="sub" dir="auto">{names.localized}</p>{/if}
		{/if}
		{#if e.titleSrc || e.year}<p class="sub" lang={e.lang} dir="auto">{[e.titleSrc, e.year].filter(Boolean).join(' · ')}</p>{/if}
	</div>

	<dl class="facts">
		<dt>{t('site.entry.kicker')}</dt><dd>{entryNo(e.no)}</dd>
		<dt>{t('site.work.library')}</dt><dd>{#if e.workId}<a href="/library/{e.workId}">{t('site.entry.viewTitle')}</a>{:else}<span class="dim">{t('site.entry.unresolved')}</span>{/if}</dd>
		<dt>{t('site.work.colEdition')}</dt><dd>{e.edition}</dd>
		<dt>{t('site.entry.running')}</dt><dd>{t('site.entry.minutes', { n: e.minutes })}</dd>
		<dt>{t('site.entry.spoken')}</dt><dd>{languageName(e.lang)}</dd>
		{#if sources.length > 1}
			{#each sources as s (s._id)}
				<dt>{t(s.kind === 'subtitles' ? 'watch.source.supplied' : 'watch.source.transcribed', { date: day(s.createdAt) })}</dt><dd>{cueCounts(s)}</dd>
				<dt>{t('site.entry.words')}</dt><dd>{fmtN(s.words)}</dd>
			{/each}
		{:else if sources[0]}{@const source = sources[0]}
			<dt>{t('site.entry.cues')}</dt><dd>{cueCounts(source)}</dd>
			<dt>{t('site.entry.words')}</dt><dd>{fmtN(source.words)}</dd>
			{#if source.kind === 'transcript'}<dt>{t('site.entry.transcript')}</dt><dd>{t('site.entry.recognition', { language: languageName(e.lang) })}</dd>{/if}
		{/if}
		<dt>{t('site.entry.added')}</dt><dd>{new Date(e._creationTime).toISOString().slice(0, 10)}</dd>
	</dl>

	<section class="section row">
		<div>
			<h2>{t('site.entry.putHere')}</h2>
			<p>{tAround('site.entry.edition', 'edition')[0]}<strong>{e.edition}</strong>{tAround('site.entry.edition', 'edition')[1]}</p>
			<p>{t('site.entry.timingOnly')}</p>
			<DropZone accept="video/*,.mkv,.mp4" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
				<b>{t('site.entry.choose')}</b>
				<span>{t('site.entry.drop')}</span>
			</DropZone>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>
	</section>
{/if}
