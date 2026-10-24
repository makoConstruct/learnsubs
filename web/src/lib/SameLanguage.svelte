<script lang="ts">
	// Asked before glossing a film into the language it's already in: allowed (some like a plainer paraphrase), but
	// rarely meant, and it costs the same as any gloss.
	import { t } from '#lib/i18n/index.svelte.ts';
	import { languageName } from '#lib/languages.ts';

	let { language, onconfirm }: { language: string; onconfirm: () => void } = $props();
</script>

<div class="notice same-language" role="alertdialog" aria-labelledby="same-language-title">
	<h3 id="same-language-title">{t('sameLanguage.title', { language: languageName(language) })}</h3>
	<p>{t('sameLanguage.body', { language: languageName(language) })}</p>
	<div class="actions">
		<button type="button" class="btn small" onclick={onconfirm}>{t('sameLanguage.yes')}</button>
		<a class="btn alt small" href="/you">{t('sameLanguage.other')}</a>
	</div>
</div>

<style>
	.same-language { margin-top: 16px; }
</style>
