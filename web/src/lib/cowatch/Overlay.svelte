<script lang="ts">
	import type { Session } from './session.svelte';
	import { t } from '../i18n/index.svelte';
	// Over the picture: joining, falling behind (with a way to catch up), and the film's source leaving.
	let { session }: { session: Session } = $props();
	const behind = $derived(session.joining ? 0 : (session.mine?.lag ?? 0));
</script>

{#if session.needsGesture}
	<button class="start" type="button" onclick={() => session.gesture()}>{t('cowatch.overlay.start')}</button>
{:else if session.joining}
	<p class="note" role="status">{t('cowatch.overlay.joining')}</p>
{:else if behind >= 3}
	<button class="note catch" type="button" onclick={() => session.startJoin()}>{t('cowatch.overlay.catchUp', { seconds: Math.round(behind) })}</button>
{/if}
{#if session.sourceAway}<p class="note away" role="status">{t('cowatch.overlay.sourceAway')}</p>{/if}

<style>
	.start { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 1; font: 600 16px var(--sans); padding: 14px 22px; border: 0; border-radius: 6px; background: #f5f5f5; color: #111; cursor: pointer; }
	.note { position: absolute; left: 50%; top: 16px; transform: translateX(-50%); z-index: 1; margin: 0; font: 13px var(--sans); padding: 6px 12px; border: 0; border-radius: 6px; background: #000000a6; color: #f0b26a; white-space: nowrap; pointer-events: none; }
	.catch { pointer-events: auto; cursor: pointer; }
	.catch:hover { background: #000000d0; }
	.away { top: auto; bottom: 16px; color: #e9ebee; }
</style>
