<script lang="ts">
	import PointingHand from '#lib/PointingHand.svelte';
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '../../../convex/_generated/api';
	import { fmtN } from '#lib/format.ts';
	import { browseArgs, firstPageHref, originalLanguagesOf, pageHref, translationFilter } from '#lib/library/library.ts';
	import TranslationCell from '#lib/library/TranslationCell.svelte';
	import SpokenList from '#lib/library/SpokenList.svelte';
	import { displayTitles, entityLabel } from '#lib/library/metadata.ts';
	import { LANGUAGES, displayLocales, languageName, spokenName } from '#lib/languages.ts';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { learningLanguage, nativeLanguage, ownLanguages } from '#lib/native-language.svelte.ts';
	import { ownFirst } from '#lib/language-order.ts';

	const totals = useQuery(api.entries.totals, {});
	const facets = useQuery(api.library.facets, {});
	let args = $derived(browseArgs(page.url.searchParams, learningLanguage.code, nativeLanguage.code));
	let tr = $derived(translationFilter(page.url.searchParams, nativeLanguage.code));
	// "Translated into": the viewer's own language, then the browser's others in its order (native-language.svelte.ts
	// ownLanguages), then the rest by name in the site's language (language-order.ts ownFirst).
	const translationOptions = $derived(ownFirst((i18n.tag, [...LANGUAGES]).sort((a, b) => languageName(a).localeCompare(languageName(b), displayLocales())), ownLanguages(), (code) => code));
	// The language filtered by has an option even when no row has it (a learning language with no learnsubs yet).
	const languageOptions = $derived([...new Set([...(facets.data?.languages ?? []), ...(args.lang ? [args.lang] : [])])].sort());
	const results = useQuery(api.library.browse, () => ({ ...args, display: nativeLanguage.code }));
	function filter(event: SubmitEvent) {
		event.preventDefault();
		const params = new URLSearchParams();
		for (const [key, value] of new FormData(event.currentTarget as HTMLFormElement)) if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
		if (!params.has('lang') && learningLanguage.code) params.set('lang', 'all'); // not the default: all of them
		if (params.get('tr') === nativeLanguage.code) params.delete('tr'); // the default, which the URL needn't fix
		const kind = page.url.searchParams.get('kind'); // no control of its own: kept from the URL
		if (kind) params.set('kind', kind);
		goto(`/listings${params.size ? `?${params}` : ''}`, { reset: false });
	}
</script>

<svelte:head><title>{t('site.listings.title')}</title></svelte:head>
<div class="mast">
	<p class="sub">{t('site.listings.count', { count: totals.data ? fmtN(totals.data.count) : '…' })}</p>
</div>
<div class="row">
	<form role="search" onsubmit={filter}>
		<div class="search"><input name="q" type="search" value={args.q ?? ''} placeholder={t('site.listings.searchPlaceholder')} autocomplete="off" maxlength="200" aria-label={t('site.listings.searchLabel')} /><button class="btn small" type="submit">{t('site.listings.search')}</button></div>
		<div class="filters">
			<label>{t('site.entry.spoken')}<select name="lang" value={args.lang ?? ''}><option value="">{t('site.listings.allLangs')}</option>{#each languageOptions as lang}<option value={lang}>{spokenName(lang)}</option>{/each}</select></label>
			<label>{t('site.listings.genre')}<select name="genre" value={args.genre ?? ''}><option value="">{t('site.listings.allGenres')}</option>{#each facets.data?.genres ?? [] as genre}<option value={genre.id}>{entityLabel(genre, nativeLanguage.code)}</option>{/each}</select></label>
		</div>
		<div class="filters">
			<label>{t('site.listings.translatedInto')}<select name="tr" value={tr}>{#each translationOptions.first as code (code)}<option value={code}>{languageName(code)}</option>{/each}{#if translationOptions.first.length}<hr />{/if}{#each translationOptions.rest as code (code)}<option value={code}>{languageName(code)}</option>{/each}</select></label>
			<label class="check"><input type="checkbox" name="translated" value="1" checked={!!args.translated} /> {t('site.listings.alreadyTranslated')}</label>
		</div>
		<div class="actions"><button class="btn small" type="submit">{t('site.listings.apply')}</button><a class="small" href={learningLanguage.code ? '/listings?lang=all' : '/listings'}>{t('site.listings.clear')}</a></div>
	</form>
	<p class="aside">{t('site.listings.aside')}</p>
</div>

<section class="section" aria-live="polite">
	{#if results.error || facets.error}
		<p class="error" role="alert">{t('site.listings.loadError', { message: errorText(results.error ?? facets.error) })}</p>
		<a href={firstPageHref(page.url.searchParams)}>{t('site.listings.first')}</a>
	{:else if results.isLoading}<p class="dim">{t('site.listings.loading')}</p>
	{:else if results.data?.items.length}
		<div class="tablewrap"><table class="list">
			<thead><tr><th>{t('site.listings.colTitle')}</th><th>{t('site.listings.colKind')}</th><th>{t('site.entry.spoken')}</th><th>{languageName(tr)}</th><th class="num">{t('site.listings.colVersions')}</th></tr></thead>
			<tbody>{#each results.data.items as item (item.id)}{@const originals = originalLanguagesOf(item.metadata?.titles)}<tr>
				<td><a href={item.href} dir="auto">{item.title}</a>
					{#if item.metadata}{@const names = displayTitles(item.metadata, nativeLanguage.code)}{#if names.romanized}<div class="small">{names.romanized}</div>{/if}<div class="small dim"><span dir="auto">{names.localized ?? ''}</span>{item.metadata.years.length ? ` · ${item.metadata.years[0]}` : ''}{item.metadata.countries.length ? ` · ${item.metadata.countries.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}` : ''}{item.metadata.animated ? ` · ${t('site.animation')}` : ''}</div>
					{:else}<div class="small dim">{t('site.unverified')}</div>{/if}
				</td>
				<td class="dim">{t(`site.listings.kind.${item.kind}`)}</td>
				<td><SpokenList codes={item.languages} {originals} /></td><td><TranslationCell pairs={item.pairs} language={tr} spoken={args.lang} href={item.href} {originals} /></td><td class="num">{item.entryCount}</td>
			</tr>{/each}</tbody>
		</table></div>
	{:else if !results.data?.nextCursor}<!-- An empty page with more to read says nothing: Next is below. -->
		<p class="intro">{t('site.listings.none')}</p>
		<p class="dim">{t('site.listings.noneHelp')}</p>
		<a class="btn" href="/get">{t('site.listings.make')} <PointingHand /></a>
	{/if}
</section>
<nav class="actions pagination" aria-label={t('site.listings.pages')}>
	{#if page.url.searchParams.has('after')}<a class="btn alt small" href={pageHref(page.url.searchParams, null)}>{t('site.listings.prev')}</a>{/if}
	{#if results.data?.nextCursor}<a class="btn alt small" href={pageHref(page.url.searchParams, results.data.nextCursor)}>{t('site.listings.next')}</a>{/if}
</nav>
<style>
	.filters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; margin:20px 0; }
	.filters label { font-size:13px; color:var(--dim); }
	.filters .check { align-self:end; padding-bottom:8px; }
	select { display:block; width:100%; margin-top:4px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	.pagination { margin-top:24px; }
	@media(max-width:550px) { .filters { grid-template-columns:repeat(2,minmax(0,1fr)); } }
</style>
