<script lang="ts">
	import PointingHand from '#lib/PointingHand.svelte';
	import { useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import Demo from '#lib/render/Demo.svelte';
	import SpokenLanguages from '#lib/SpokenLanguages.svelte';
	import { LANGUAGES, SPOKEN, displayLocaleNow, isSpoken } from '#lib/languages.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import LanguageName from '#lib/library/LanguageName.svelte';
	import { originalLanguagesOf } from '#lib/library/library.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { i18n, t, tAround } from '#lib/i18n/index.svelte.ts';

	// In the language being learned, if learnsubs can be in it, as the listing does.
	const recent = useQuery(api.library.recent, () => ({ ...(isSpoken(learningLanguage.code) ? { lang: learningLanguage.code } : {}), display: nativeLanguage.code }));
	const day = (ms: number) => (i18n.locale, new Date(ms).toLocaleDateString(displayLocaleNow(), { day: 'numeric', month: 'short', year: 'numeric' }));
</script>

<SpokenLanguages />

<div class="screen">
	<div class="cap">EVANGELION 3.33 · CLIP B</div>
	<Demo />
</div>

<div class="mast row">
	<p class="intro">{t('site.home.intro1')}</p>
	<p class="aside">{t('site.home.aside')}</p>
	<p class="intro">{t('site.home.intro2')}</p>
	<p class="intro">{t('site.home.intro3')}</p>
	<p class="intro">{t('site.home.intro4', { spoken: SPOKEN.length, targets: LANGUAGES.length - 1 })}</p>
</div>

<div class="mast row">
	<div class="actions" style="margin-block:24px 48px">
		<a class="btn" href="/get">{t('nav.get')} <PointingHand /></a>
		<a class="btn alt" href="/listings">{t('site.home.browse')}</a>
	</div>
	<!-- <dl class="facts section">
		<dt>Entries</dt><dd>{totals.data ? fmtN(totals.data.count) : '…'}</dd>
		<dt>Words timed</dt><dd>{totals.data ? fmtN(totals.data.words) : '…'}</dd>
		<dt>Languages</dt><dd>ja | fr → en</dd>
		<dt>Cost per hour of footage</dt><dd>Currently free</dd>
	</dl> -->
</div>

{#if recent.data?.length}
	<section class="section">
		<h3>{t('site.entry.added')}</h3>
		<div class="tablewrap"><table class="list"><tbody>{#each recent.data as entry (entry._id)}
			<tr><td class="dim">{day(entry.addedAt)}</td><td><a href="/entry/{entry.no}" dir="auto">{entry.title}</a>{#if entry.titles}<OtherTitles metadata={{ titles: entry.titles }} shown={entry.title} />{/if}</td><td><LanguageName code={entry.lang} originals={originalLanguagesOf(entry.titles)} /></td></tr>
		{/each}</tbody></table></div>
	</section>
{/if}

<h2>{t('site.home.parentsTitle')}</h2>
<div class="intro">
	<p>{t('site.home.parents1')}</p>
	<p>{tAround('site.home.parents2', 'support')[0]}<a href="/you#supported">{t('site.home.parentsSupport')}</a>{tAround('site.home.parents2', 'support')[1]}</p>
</div>
<div class="intro">
	<p>{t('site.home.cost1')}</p>
	<p>{t('site.home.cost2')}</p>
</div>
<h2>{t('site.home.hostingTitle')}</h2>
<p>{tAround('site.home.hosting', 'what')[0]}<strong>{t('site.home.hostingWhat')}</strong>{tAround('site.home.hosting', 'what')[1]}</p>
