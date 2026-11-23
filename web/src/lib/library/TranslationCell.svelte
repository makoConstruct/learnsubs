<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import { translationStates, withGloss, type Pairs, type TranslationState } from './library';
	import LanguageName from './LanguageName.svelte';

	/** What a library row has in `language`. Before the release's rebuild has reached a row it has no pairs, and says nothing. */
	// `href`: where a row leads; one with something to add links there, carrying `carry` towards /watch: the
	// translationTag of the gloss wanted ('zh-TW'), `language` where it has no region.
	let { pairs, language, carry, spoken, href, originals = [] }: { pairs?: Pairs; language: string; carry?: string; spoken?: string | null; href?: string; originals?: readonly string[] } = $props();
	const states = $derived(pairs ? translationStates(pairs, language, spoken, originals) : []);
	const says = (s: TranslationState) => {
		if (s.state === 'all') return s.kinds.map((kind) => t(kind === 'gloss' ? 'make.stage.gloss' : 'watch.subtitles')).join(' · ');
		if (s.state === 'some') return t('site.listings.episodesOf', { n: s.n, total: s.total });
		return s.state === 'add' ? t('site.listings.canAdd') : '—';
	};
</script>

{#each states as state, i (state.spoken)}{#if i}{' · '}{/if}{#if states.length > 1}<LanguageName code={state.spoken} {originals} />{': '}{/if}{#if href && (state.state === 'add' || state.state === 'some')}<a href={withGloss(href, carry ?? language)}>{says(state)}</a>{:else}<span class:dim={state.state === 'same'}>{says(state)}</span>{/if}{/each}
