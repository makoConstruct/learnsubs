<!-- Where watching together stands, for anyone about to use it or in a session.
     Hidden while jmz works on reliability; set `shown` back to true if it stalls again. -->
<script lang="ts">
	import { t } from '../i18n/index.svelte';
	const shown = false;
</script>

{#if shown}
<details class="about small">
	<summary>{t('cowatch.about.summary')}</summary>
	<p>{t('cowatch.about.body')}</p>
</details>
{/if}

<style>
	.about { margin: 14px 0; }
	.about summary { cursor: pointer; }
	.about p { margin-top: 8px; }
</style>
