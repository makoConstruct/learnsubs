<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { glossParam, originalLanguagesOf, withGloss } from '#lib/library/library.ts';
	import LanguageName from '#lib/library/LanguageName.svelte';
	import LevelMark from '#lib/learnsub/LevelMark.svelte';
	import { versionLabel } from '#lib/learnsub/version-label.ts';
	import { goto } from '$app/navigation';
	import { api } from '../../../../convex/_generated/api';
	import DropZone from '#lib/DropZone.svelte';
	import { picked } from '#lib/picked.svelte.ts';
	import { rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fingerprint } from '#lib/fingerprint.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { displayLocales, languageName, spokenName } from '#lib/languages.ts';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';

	let no = $derived(Number(page.params.no));
	const entry = useQuery(api.entries.byNo, () => ({ no }));
	let e = $derived(entry.data);
	// A recording with a title has no page of its own: its title's page lists it with its versions and takes the video.
	// This page stands in its place only for one with no title yet.
	const titled = $derived(e?.workId ? withGloss(`/library/${e.workId}`, glossParam(page.url.searchParams)) + `#entry-${e.no}` : null);
	$effect(() => { if (titled) void goto(titled, { replaceState: true }); });
	const layers = useQuery(api.entries.layers, () => (entry.data ? { entryId: entry.data._id } : 'skip'));
	let sources = $derived(layers.data?.sources ?? []);
	type Listed = (typeof sources)[number];
	const cueCounts = (s: Listed) => [t('site.entry.cuesSpoken', { n: fmtN(s.cues) }), ...s.translations.map(x => t('site.entry.cuesTranslation', { n: fmtN(x.cues), label: t('translation.label', { language: languageName(x.language, x.region), kind: x.kind }) }))].join(' · ');
	const day = (ms: number) => (i18n.tag, new Date(ms).toLocaleDateString(displayLocales(), { day: 'numeric', month: 'short', year: 'numeric' }));

	let error = $state('');
	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		error = '';
		Object.assign(picked, { file: f, handle, fp: null }); // never the last video's fingerprint
		rememberVideo(handle);
		try {
			const fp = await fingerprint(f);
			if (picked.file !== f) return;
			picked.fp = fp;
			goto(withGloss(`/watch?entry=${no}`, glossParam(page.url.searchParams)));
		} catch (err) {
			if (picked.file === f) error = t('site.entry.readError', { name: f.name, message: err instanceof Error ? err.message : String(err) });
		}
	}
</script>

<svelte:head><title>{t('site.entry.pageTitle', { title: e ? e.title : t('site.entry.kicker') })}</title></svelte:head>

{#if entry.isLoading || titled}
	<div class="mast measure"><p class="dim">{t('site.entry.loading')}</p></div>
{:else if entry.error}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kicker')}</div>
		<p class="error intro" role="alert">{errorText(entry.error)}</p>
		<p><a href="/listings">{t('site.listings.searchLabel')}</a></p>
	</div>
{:else if !e}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kicker')}</div>
		<h1>{t('site.notFound')}</h1>
		<p class="intro">{t('site.entry.notFound')}</p>
		<p><a href="/listings">{t('site.listings.searchLabel')}</a></p>
	</div>
{:else}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kickerNo', { no: entryNo(e.no) })}</div>
		<h1 dir="auto">{e.title}</h1>
		{#if e.media}<OtherTitles block metadata={e.media} shown={e.title} />{/if}
		{#if e.titleSrc || e.year}<p class="sub" lang={e.lang} dir="auto">{[e.titleSrc, e.year].filter(Boolean).join(' · ')}</p>{/if}
	</div>

	<dl class="facts">
		<dt>{t('site.entry.kicker')}</dt><dd>{entryNo(e.no)}</dd>
		<dt>{t('site.work.library')}</dt><dd>{#if e.workId}<a href="/library/{e.workId}">{t('site.entry.viewTitle')}</a>{#if e.seriesId} · <a href="/library/{e.seriesId}">{t('site.work.viewSeries')}</a>{/if}{:else}<span class="dim">{t('site.entry.unresolved')}</span>{/if}</dd>
		<dt>{t('site.entry.running')}</dt><dd>{t('site.entry.minutes', { n: e.minutes })}</dd>
		<dt>{t('site.entry.spoken')}</dt><dd><LanguageName code={e.lang} originals={originalLanguagesOf(e.media?.titles)} /></dd>
		{#if sources.length > 1}
			{#each sources as s (s._id)}
				<dt><LevelMark level={s.level} />{versionLabel(s)}</dt><dd>{cueCounts(s)}</dd>
				<dt>{t('site.entry.words')}</dt><dd>{fmtN(s.words)}</dd>
			{/each}
		{:else if sources[0]}{@const source = sources[0]}
			<dt>{t('site.entry.cues')}</dt><dd>{cueCounts(source)}</dd>
			<dt>{t('site.entry.words')}</dt><dd>{fmtN(source.words)}</dd>
			{#if source.kind === 'transcript'}<dt>{t('site.entry.transcript')}</dt><dd>{t('site.entry.recognition', { language: spokenName(e.lang, 'short') })}</dd>{/if}
		{/if}
		<dt>{t('site.entry.added')}</dt><dd>{day(e._creationTime)}</dd>
	</dl>
	<!-- To /get for this family, which asks for the video and says what it can add a version from. -->
	<p class="small" style="margin-top:16px"><a href="/get?entry={e.no}" onclick={() => Object.assign(picked, { file: null, handle: null, fp: null, subs: [] })}>{t('make.get.makeAnother')}</a></p>

	<section class="section row">
		<div>
			<h2>{t('site.entry.putHere')}</h2>
			<p>{t('site.entry.timingOnly')}</p>
			<p>{t('site.entry.whatFits')}</p>
			<DropZone accept="video/*,.mkv,.mp4" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
				<b>{t('site.entry.choose')}</b>
				<span>{t('site.entry.drop')}</span>
			</DropZone>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>
	</section>
{/if}
