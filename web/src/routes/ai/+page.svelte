<script lang="ts">
	import { LANGUAGES, SPOKEN, displayLocales } from '#lib/languages.ts';
	import { i18n, t, tSlots } from '#lib/i18n/index.svelte.ts';

	const INDEX = 'https://futureoflife.org/ai-safety-index-summer-2026/';
	const progress = $derived(tSlots('site.ai.progress', ['note']));
	const boycott = $derived(tSlots('site.ai.boycott', ['examples', 'note', 'selectively', 'index']));
	const built = $derived(tSlots('site.ai.built', ['note']));
	const help = $derived(tSlots('site.ai.help', ['count'], { languages: LANGUAGES.length, spoken: SPOKEN.length }));
</script>

<svelte:head><title>{t('footer.ai')}</title></svelte:head>

<!-- A footnote stays in the sentence it belongs to: its disc, then its text as a popover the disc opens (closed by a
     click elsewhere or Esc), placed by the disc where anchor positioning is supported and centred where it isn't. -->
{#snippet note(id: string, key: string)}<button class="fn" popovertarget={id} style:anchor-name="--{id}">?</button><span
	class="note" popover id={id} style:position-anchor="--{id}">{t(key)}</span>{/snippet}

<div class="mast measure">
	<h1>{t('footer.ai')}</h1>
</div>
<div class="measure">
	<p>{#each progress as part}{#if 'text' in part}{part.text}{:else}{@render note('fn-progress', 'site.ai.progressNote')}{/if}{/each}</p>
	<p>{#each boycott as part}{#if 'text' in part}{part.text}{:else if part.slot === 'examples'}<em>{t('site.ai.boycottExamples')}</em
		>{:else if part.slot === 'note'}{@render note('fn-boycott', 'site.ai.boycottNote')}{:else if part.slot === 'selectively'}<em
		>{t('site.ai.selectively')}</em>{:else}<a href={INDEX}>{t('site.ai.safetyIndex')}</a>{/if}{/each}</p>
	<p>{#each built as part}{#if 'text' in part}{part.text}{:else}<em>{t('site.ai.glossNote')}</em>{/if}{/each}</p>
	<p>{#each help as part}{#if 'text' in part}{part.text}{:else}<strong>{new Intl.NumberFormat((i18n.tag, displayLocales())).format(LANGUAGES.length)}</strong>{/if}{/each}</p>
</div>

<style>
	.fn {
		appearance: none; border: 0; padding: 0; margin-inline-start: .25em; cursor: pointer;
		display: inline-grid; place-items: center; width: 13px; height: 13px; border-radius: 50%; vertical-align: .3em;
		background: var(--rule); color: var(--dim); font: 600 10.5px/1 var(--sans); -webkit-text-stroke: .5px currentColor;
	}
	/* a quiet mark at rest, as a link's underline is (--rule), and ink on hover */
	.fn:hover { background: var(--ink); color: var(--bg); }
	.note {
		width: min(420px, calc(100vw - 32px)); padding: 12px 16px; margin: auto;
		background: var(--bg); color: var(--ink); border: var(--line) solid var(--rule); border-radius: 6px;
		font-size: 14.5px; line-height: 1.55;
	}
	@supports (position-area: bottom) {
		/* beside the disc, the way the text runs where it fits; else under it the width of the screen; else above */
		.note {
			inset: auto; margin: 6px 0; position-area: block-end span-inline-end;
			position-try-fallbacks: block-end span-inline-start, --under, block-start span-inline-end, block-start span-inline-start, --over;
		}
		@position-try --under { position-area: block-end span-all; justify-self: center; }
		@position-try --over { position-area: block-start span-all; justify-self: center; }
	}
</style>
