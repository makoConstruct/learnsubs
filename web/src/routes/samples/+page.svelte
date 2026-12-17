<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import PlayerIcon from '#lib/render/PlayerIcon.svelte';
	import { languageName } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { SAMPLES, sampleHref, suits } from '#lib/samples.ts';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';

	// The films we host, each with its entry (its titles and year come from the archive, ours standing in until then),
	// those that suit the viewer's languages first, each of those in a rectangle; the rest one under another, as the
	// archive's rows are.
	const entries = SAMPLES.map((s) => useQuery(api.entries.byNo, { no: s.entry }));
	const listed = $derived(SAMPLES.map((sample, i) => ({ sample, entry: entries[i], suited: suits(sample, nativeLanguage.code, learningLanguage.code) }))
		.sort((a, b) => Number(b.suited) - Number(a.suited)));
</script>

<svelte:head><title>{t('site.work.pageTitle', { title: t('site.samples.title') })}</title></svelte:head>

<div class="mast measure"><h1>{t('site.samples.title')}</h1></div>

<ul class="samples">
	{#each listed as { sample, entry, suited } (sample.slug)}{@const e = entry.data}
		<li class:suited>
			<div class="title">
				<h2><a href={sampleHref(sample)} dir="auto">{e?.title ?? sample.title}</a></h2>
				{#if e?.media}<OtherTitles block metadata={e.media} shown={e.title} />{/if}
				<p class="synopsis">{t(sample.synopsis)}</p>
			</div>
			<p class="year">{e?.year ?? sample.year}</p>
			<p class="language">{(i18n.tag, languageName(sample.lang))}</p>
			<a class="still" href={sampleHref(sample)} tabindex="-1" aria-hidden="true">
				<img src={sample.still} alt="" loading="lazy" />
				<span class="play"><PlayerIcon name="play" /></span>
			</a>
		</li>
	{/each}
</ul>

<style>
	.samples{list-style:none;margin:32px 0 56px;padding:0}
	/* The archive's rows (table.list): one under another, parted by the site's line; those that suit the viewer drawn round. */
	/* Every row has the rectangle's room, so the columns line up; on a wide screen it stands out from the column, so the
	   text does too. The last row's line would double the footer's. */
	.samples{--pad:20px}
	.samples li{display:grid;grid-template-columns:minmax(0,1fr) 4em 7em minmax(0,300px);column-gap:24px;align-items:start;padding:var(--pad);border:var(--line) solid transparent;border-bottom-color:var(--soft)}
	.samples li:last-child:not(.suited){border-bottom-color:transparent}
	.samples li.suited{border-color:var(--ink)}
	.samples li.suited + li.suited{border-top:0}
	@media (min-width:1000px){.samples li{margin-inline:calc(-1 * (var(--pad) + var(--line)))}}
	h2{margin:0 0 4px}
	h2 a{color:inherit;text-decoration:none}
	h2 a:hover{text-decoration:underline}
	.title :global(.sub){font-size:15px;margin:0 0 10px}
	.synopsis{margin:10px 0 0;line-height:1.55;max-width:700px}
	.year,.language{margin:0;padding-top:6px;font-size:15px;color:var(--dim)}
	.year{font-variant-numeric:tabular-nums}
	.still{position:relative;display:block;aspect-ratio:16/9;overflow:hidden;background:#000}
	.still img{display:block;width:100%;height:100%;object-fit:cover}
	/* The player's own play icon, on a solid square at the picture's bottom left. */
	.play{position:absolute;inset-inline-start:0;bottom:0;display:grid;place-items:center;width:40px;height:40px;background:var(--ink);color:var(--bg)}
	.still:hover .play{background:var(--acc)}
	@media (max-width:760px){
		.samples li{grid-template-columns:auto minmax(0,1fr);row-gap:8px}
		.samples li > .title,.samples li > .still{grid-column:1 / -1}
		.year,.language{padding-top:0}
		.samples{--pad:14px}
	}
</style>
