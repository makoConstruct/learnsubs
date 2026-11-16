<script lang="ts">
	import { t, tAround } from '#lib/i18n/index.svelte.ts';
	// make.cardDeclined, its words "Add credit to your account" a link to /you.
	const [before, after] = $derived(tAround('error.make.cardDeclined', 'link'));
</script>

{before}<a href="/you">{t('site.you.addCreditToAccount')}</a>{after}
