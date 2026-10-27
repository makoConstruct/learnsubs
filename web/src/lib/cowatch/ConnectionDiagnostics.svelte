<script lang="ts">
	import type { Session } from './session.svelte';
	import { t, tAround } from '../i18n/index.svelte';
	import { compactJson } from './webrtc';
	let { session }: { session: Session } = $props();
	let copied = $state(false), copyError = $state('');
	// Small objects (counts by family, each STUN server's answer, the pair) on one line each.
	const report = $derived(compactJson({ browser: navigator.userAgent, relays: session.relayCount, mapping: session.mapping,
		failure: session.connectionFailure, connections: session.connectionReports }));
	// Two links in one sentence: split the message around each.
	const internals = $derived(tAround('cowatch.diag.internals', 'brave', { chrome: '\u0001' }));
	const chromePart = $derived(internals[1].split('\u0001'));
	async function copy() {
		try { await navigator.clipboard.writeText(report); copied = true; copyError = ''; }
		catch { copyError = t('cowatch.diag.clipboard'); }
	}
</script>

<details class="diagnostics small">
	<summary>{t('cowatch.diag.summary')}</summary>
	<p>{session.relayBrought ? t('cowatch.diag.relay') : t('cowatch.diag.direct')}</p>
	<button class="btn small alt" type="button" onclick={copy}>{copied ? t('cowatch.diag.copied') : t('cowatch.diag.copy')}</button>
	{#if copyError}<p role="status">{copyError}</p>{/if}
	<pre>{report}</pre>
	<p>{internals[0]}<code>brave://webrtc-internals</code>{chromePart[0]}<code>chrome://webrtc-internals</code>{chromePart[1]}</p>
</details>

<style>
	.diagnostics { margin: 16px 0; }
	summary { cursor: pointer; }
	pre { overflow: auto; max-height: 360px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
