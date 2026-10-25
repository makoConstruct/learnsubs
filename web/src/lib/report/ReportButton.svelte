<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import { openReport, type Category } from './context.svelte.ts';

	// "Report this" by an error, or a question where a result may be wrong ("Wrong match?"): opens the report form
	// about `category`, with the error shown as `detail`. `onreport` replaces opening it (the player leaves fullscreen first).
	let { label = 'this', category, detail, onreport }: {
		label?: 'this' | 'wrongMatch' | 'tracks' | 'sync'; category?: Category; detail?: string;
		onreport?: (request: { category?: Category; about: string; detail?: string }) => void;
	} = $props();
	const about = $derived(label === 'this' ? 'error' : label);
</script>

<button class="linkbtn small report" type="button" onclick={() => (onreport ?? openReport)({ category, about, detail })}>{t(`report.${label}`)}</button>

<style>
	.report { color:var(--dim); white-space:nowrap; }
	.report:hover { color:var(--ink); }
</style>
