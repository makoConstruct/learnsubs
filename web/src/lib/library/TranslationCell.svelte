<script lang="ts">
	import { languageName } from '#lib/languages.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { translationStates, withGloss, type Pairs, type TranslationState } from './library';

	/** What a library row has in `language`. Before the release's rebuild has reached a row it has no pairs, and says nothing. */
	// `href`: where a row leads; one with something to add links there, carrying the language towards /watch.
	let { pairs, language, spoken, href }: { pairs?: Pairs; language: string; spoken?: string | null; href?: string } = $props();
	const states = $derived(pairs ? translationStates(pairs, language, spoken) : []);
	const says = (s: TranslationState) => {
		if (s.state === 'all') return s.kinds.map((kind) => t(kind === 'gloss' ? 'make.stage.gloss' : 'watch.subtitles')).join(' · ');
		if (s.state === 'some') return t('site.listings.episodesOf', { n: s.n, total: s.total });
		return s.state === 'add' ? t('site.listings.canAdd') : '—';
	};
</script>

{#each states as state, i (state.spoken)}{#if i}{' · '}{/if}{#if states.length > 1}{`${languageName(state.spoken)}: `}{/if}{#if href && (state.state === 'add' || state.state === 'some')}<a href={withGloss(href, language)}>{says(state)}</a>{:else}<span class:dim={state.state === 'same'}>{says(state)}</span>{/if}{/each}
