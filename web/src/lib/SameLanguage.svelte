<script lang="ts">
	// Asked before glossing a film into the language it's already in: allowed (some like a plainer paraphrase), but
	// rarely meant, and it costs the same as any gloss.
	import { t } from '#lib/i18n/index.svelte.ts';
	import { languageName } from '#lib/languages.ts';

	// onnone: the other answer, no gloss (on /get the list is set to none; on /watch nothing is added).
	let { language, onconfirm, onnone }: { language: string; onconfirm: () => void; onnone: () => void } = $props();
</script>

<div class="notice same-language" role="alertdialog" aria-labelledby="same-language-title">
	<h3 id="same-language-title">{t('sameLanguage.title', { language: languageName(language) })}</h3>
	<p>{t('sameLanguage.body', { language: languageName(language) })}</p>
	<div class="actions">
		<button type="button" class="btn small" onclick={onconfirm}>{t('sameLanguage.yes')}</button>
		<button type="button" class="btn alt small" onclick={onnone}>{t('sameLanguage.other')}</button>
	</div>
</div>

<style>
	.same-language { margin-top: 16px; }
</style>
