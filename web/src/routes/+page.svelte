<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import Demo from '#lib/render/Demo.svelte';
	import SpokenLanguages from '#lib/SpokenLanguages.svelte';
	import { displayLocales, isSpoken } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { i18n, t, tAround } from '#lib/i18n/index.svelte.ts';

	// In the language being learned, if learnsubs can be in it, as the listing does.
	const recent = useQuery(api.library.recent, () => ({ ...(isSpoken(learningLanguage.code) ? { lang: learningLanguage.code } : {}), display: nativeLanguage.code }));
	// The year only when it isn't this one.
	const day = (ms: number) => (i18n.tag, new Date(ms).toLocaleDateString(displayLocales(),
		{ day: 'numeric', month: 'short', ...(new Date(ms).getFullYear() !== new Date().getFullYear() ? { year: '2-digit' } : {}) }));
</script>

<div class="under-head">
	<div class="backdrop" aria-hidden="true"></div>
	<SpokenLanguages />
</div>

<div class="screen">
	<Demo />
</div>

<div class="mast row">
	<p class="intro">{t('site.home.intro1')}</p>
	<p class="film" lang="en"><i>Tange Sazen: The Million Ryo Pot</i> · 1935</p>
	<p class="intro">{t('site.home.machine')}</p>
	<p class="intro">{t('site.home.intro3')}</p>
</div>

<div class="mast row">
	<div class="actions" style="margin-block:24px var(--home-actions-after)">
		<a class="btn" href="/get">{t('nav.get')}</a>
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
	<section class="recent">
		<h3><a href="/recent">{t('site.home.recent')}</a></h3>
		<div class="band"><ul>{#each recent.data as entry (entry._id)}
			<li><span class="dim">{day(entry.addedAt)}</span><span class="sep">{' | '}</span><a href="/entry/{entry.no}" dir="auto">{#if entry.localized}<bdi class="dim">{entry.localized}</bdi><span class="sep">{' | '}</span>{/if}{entry.title}</a></li>
		{/each}</ul></div>
	</section>
{/if}

<!-- As wide as the paragraphs above the clip: 700 px, the site's measure. -->
<div class="measure">
	<h2>{t('site.home.parentsTitle')}</h2>
	<div class="intro">
		<p>{t('site.home.parents1')}</p>
		<p>{tAround('site.home.parents2', 'support')[0]}<a href="/you#supported">{t('site.home.parentsSupport')}</a>{tAround('site.home.parents2', 'support')[1]}</p>
	</div>
	<div class="intro">
		<p>{t('site.home.cost1')}</p>
		<p>{t('site.home.cost2')}</p>
	</div>
	<h2 class="later">{t('site.home.hostingTitle')}</h2>
	<p>{tAround('site.home.hosting', 'what')[0]}<strong>{t('site.home.hostingWhat')}</strong>{tAround('site.home.hosting', 'what')[1]}</p>
	<h2 class="later">{t('site.home.producersTitle')}</h2>
	<p class="last">{tAround('site.home.producers', 'contact')[0]}<a href="mailto:dreamshrinemedia@gmail.com">{t('site.home.producersContact')}</a>{tAround('site.home.producers', 'contact')[1]}</p>
</div>

<style>
	/* Behind the languages, a colour between the page's and the header's, out to the page's edges (body is a container),
	   and on under the clip's top (the gap above it, and any pale row a fractional height would leave). */
	.under-head{position:relative;isolation:isolate;display:flow-root;margin-top:calc(-1 * var(--head-pad-bottom));padding-top:8px} /* in place of the page's top padding: 16 px above the names, as below them; flow-root keeps the languages' margins inside */
	.backdrop{position:absolute;z-index:-1;top:0;bottom:-12px;inset-inline:calc(50% - 50cqw);background:color-mix(in oklab, var(--head-bg) var(--langs-mix), var(--bg))}
	/* The clip's film, in the row's second column, level with the first paragraph; on a narrow screen, under the clip at its right. */
	.mast > .film{grid-column:2;grid-row:1;margin:0;padding-top:6px;font:500 12.5px/1.4 var(--sans);color:var(--dim)}
	@media (max-width:900px){.mast > .film{grid-column:1;order:-1;padding-top:0;margin:-14px 0 10px;text-align:end}}
	/* The sections after the first stand off from the one above. */
	h2.later{margin-top:40px}
	/* The same distance above the footer's line, which brings 10px of its own; padding, since the page's last margin is zeroed. */
	p.last{padding-bottom:44px}
	/* Three lines at most: an entry that would start a fourth is hidden whole. */
	.recent{margin-bottom:40px;font-size:13px;line-height:20px}
	/* The list edge to edge in the header's colour: out of the column by half of what the page (body, a container) has beyond it. */
	.recent .band{margin-inline:calc(50% - 50cqw);padding:14px 16px;background:var(--head-bg)}
	.recent h3{justify-content:flex-end;color:var(--dim);font:500 13px/20px var(--sans);letter-spacing:normal;margin-bottom:4px}
	.recent h3 a{color:inherit}
	.recent ul{display:flex;flex-wrap:wrap;gap:0 18px;max-height:60px;overflow:hidden;margin:0;padding:0;list-style:none}
	.recent li{white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
	.recent a{color:var(--ink);text-decoration:none}
	.recent a:hover{text-decoration:underline}
	.recent li > .dim{font-size:12px}
	/* A disc as wide as the site's lines; its text is for copying and screen readers. */
	.recent .sep{display:inline-block;width:var(--line);height:var(--line);border-radius:50%;vertical-align:middle;background:var(--sep);margin-inline:6px;font-size:0;overflow:hidden}
</style>
