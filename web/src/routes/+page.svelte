<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import Demo from '#lib/render/Demo.svelte';
	import { demoClip, CHARADE } from '#lib/render/demo/clips.ts';
	import { devFlags } from '#lib/dev-flags.svelte.ts';
	import { displayLocales, isSpoken, LANGUAGES, SPOKEN } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { i18n, t, tAround, tSlots } from '#lib/i18n/index.svelte.ts';

	// In the language being learned, if learnsubs can be in it, as the listing does.
	const recent = useQuery(api.library.recent, () => ({ ...(isSpoken(learningLanguage.code) ? { lang: learningLanguage.code } : {}), display: nativeLanguage.code }));
	// The year only when it isn't this one.
	const day = (ms: number) => (i18n.tag, new Date(ms).toLocaleDateString(displayLocales(),
		{ day: 'numeric', month: 'short', ...(new Date(ms).getFullYear() !== new Date().getFullYear() ? { year: '2-digit' } : {}) }));
	// The preview for the viewer (or, from the dev tweak panel, the English one).
	const clip = $derived(devFlags.englishDemo ? CHARADE : demoClip(nativeLanguage.code, learningLanguage.code));
	const counts: Record<string, number> = { audio: SPOKEN.length, subtitles: LANGUAGES.length };
	const machine = $derived(tSlots('site.home.machine', ['audio', 'subtitles', 'use', 'archive']));
</script>

<!-- The language list (SpokenLanguages.svelte) is off: it can't show every language, so it misled. -->
<div class="screen">
	{#key clip}<Demo {clip} />{/key}
	<!-- The film credit is off: <p class="film" lang="en"><i>Tange Sazen: The Million Ryo Pot</i> · 1935</p> -->
</div>

<div class="mast row">
	<p class="intro">{t('site.home.intro1')}</p>
	<p class="intro">{#each machine as part, i (i)}{#if 'slot' in part && part.slot === 'use'}<a href="/get">{t('site.home.useMachine')}</a>{:else if 'slot' in part && part.slot === 'archive'}<a href="/listings">{t('site.home.thisArchive')}</a>{:else if 'slot' in part}<strong>{new Intl.NumberFormat((i18n.tag, displayLocales())).format(counts[part.slot])}</strong>{:else}{part.text}{/if}{/each}</p>
	<p class="intro">{t('site.home.intro3')}</p>
</div>

<div class="mast row">
	<div class="actions" style="margin-block:24px var(--home-actions-after)">
		<a class="btn" href="/samples">{t('site.home.example')}</a>
		<a class="btn alt" href="/get">{t('nav.get')}</a>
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
	<section class="recent"><div class="flow">
		<h3><a href="/recent">{t('site.home.recent')}</a></h3>
		<ul>{#each recent.data as entry (entry._id)}
			<li><a href="/entry/{entry.no}"><span class="when"><span class="dim">{day(entry.addedAt)}</span><span class="sep">{' | '}</span></span><span dir="auto">{#if entry.localized}<span class="when"><bdi class="dim">{entry.localized}</bdi><span class="sep">{' | '}</span></span>{/if}{entry.title}</span></a></li>{' '}
		{/each}</ul>
	</div></section>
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
	<p>{t('site.home.hosting')}</p>
	<h2 class="later">{t('site.home.producersTitle')}</h2>
	<p class="last">{tAround('site.home.producers', 'contact')[0]}<a href="mailto:dreamshrinemedia@gmail.com">{t('site.home.producersContact')}</a>{tAround('site.home.producers', 'contact')[1]}</p>
</div>

<style>
	/* The clip's film, just under it at its right, in the space already under the clip: it adds none. */
	.screen{position:relative;padding:var(--screen-padding) var(--screen-side-padding)}
	.screen > .film{position:absolute;top:100%;inset-inline-end:0;margin:var(--screen-film-gap) 0 0;font:500 12.5px/1.4 var(--sans);color:var(--dim);white-space:nowrap}
	/* The sections after the first stand off from the one above. */
	h2.later{margin-top:40px}
	/* The same distance above the footer's line, which brings 10px of its own; padding, since the page's last margin is zeroed. */
	p.last{padding-bottom:44px}
	/* Four lines at most, justified: an entry may break across lines, and what runs past the fourth is cut off. */
	/* Edge to edge: out of the column by half of what the page (body, a container) has beyond it. */
	.recent{margin:0 calc(50% - 50cqw) var(--recent-margin-bottom);font-size:13px;font-weight:500;line-height:20px;color:var(--recent-color)}
	.recent .dim{color:inherit}
	.recent .flow{max-height:82px;overflow:hidden;padding:0 16px 2px;text-align:justify;text-justify:inter-word}
	/* Too narrow for justifying, where a line holds one entry and its spaces would gape. */
	@media (max-width:640px){.recent .flow{text-align:start}}
	/* The heading runs in with the entries, as the first of them. */
	.recent h3{display:inline;margin:0;margin-inline-end:24px;font:inherit;font-weight:700;letter-spacing:normal}
	.recent ul{display:inline;margin:0;padding:0;list-style:none}
	.recent li{display:inline;margin-inline-end:24px}
	/* The date and the translated title each stay with their disc, so no line starts with one. */
	.recent .when{white-space:nowrap}
	/* Only the underline's line is switched, so it keeps the site's thickness (the shorthand would reset it); nearer the
	   text than elsewhere, clear of the line below, and the list's 2px at the bottom are for the fourth line's. */
	.recent li a{text-underline-offset:2px}
	.recent a{text-decoration-line:none}
	.recent a:hover{text-decoration-line:underline;text-decoration-color:currentColor}
	.recent a > .when > .dim{font-size:12px}
	/* A disc as wide as the site's lines; its text is for copying and screen readers. */
	.recent .sep{display:inline-block;width:var(--line);height:var(--line);border-radius:50%;vertical-align:middle;background:var(--sep);margin-inline:6px;font-size:0;overflow:hidden}
</style>
