<script lang="ts">
	// The switch between a language's two scripts (picked.svelte.ts latinScript), for where something on the page is stored
	// in both: a translation in the player, the site's own text on /you.
	import { t } from './i18n/index.svelte.ts';
	import { latinScript, setLatinScript } from './picked.svelte.ts';
</script>

<label><input type="checkbox" checked={latinScript()} onchange={(e) => setLatinScript(e.currentTarget.checked)} /> {t('site.script.latin')}</label>
