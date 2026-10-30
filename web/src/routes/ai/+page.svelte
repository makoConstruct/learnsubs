<script lang="ts">
	import { LANGUAGES, SPOKEN } from '#lib/languages.ts';
	import { t, tAround } from '#lib/i18n/index.svelte.ts';

	const uses = $derived(tAround('site.ai.uses', 'note'));
</script>

<svelte:head><title>{t('footer.ai')}</title></svelte:head>

<div class="mast measure">
	<h1>{t('footer.ai')}</h1>
</div>
<div class="measure">
	<p>{t('site.ai.stance')}</p>
	<p>{t('site.ai.effect')}</p>
	<p>{t('site.ai.pause')}</p>
	<p>{uses[0]}<em>{t('site.ai.glossNote')}</em>{uses[1]}</p>
	<p>{t('site.ai.languages', { languages: LANGUAGES.length, spoken: SPOKEN.length })}</p>
</div>
