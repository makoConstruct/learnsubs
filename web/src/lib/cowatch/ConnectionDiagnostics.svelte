<script lang="ts">
	import type { Session } from './session.svelte';
	let { session }: { session: Session } = $props();
	let copied = $state(false), copyError = $state('');
	const report = $derived(JSON.stringify({ browser: navigator.userAgent, relayConfigured: session.relayConfigured,
		failure: session.connectionFailure, connections: session.connectionReports }, null, 2));
	async function copy() {
		try { await navigator.clipboard.writeText(report); copied = true; copyError = ''; }
		catch { copyError = 'Clipboard unavailable. Select and copy the details below.'; }
	}
</script>

<details class="diagnostics small">
	<summary>Connection diagnostics</summary>
	<p>{session.relayConfigured ? 'TURN relay available; direct connections are preferred.' : 'Direct connections only; no TURN relay is configured.'} Details omit addresses, session links, SDP and credentials.</p>
	<button class="btn small alt" type="button" onclick={copy}>{copied ? 'Copied' : 'Copy diagnostics'}</button>
	{#if copyError}<p role="status">{copyError}</p>{/if}
	<pre>{report}</pre>
	<p>For packet-pair details, open <code>brave://webrtc-internals</code> (Brave) or <code>chrome://webrtc-internals</code> (Chromium) before retrying. Those browser dumps contain private network details; inspect before sharing.</p>
</details>

<style>
	.diagnostics { margin: 16px 0; }
	summary { cursor: pointer; }
	pre { overflow: auto; max-height: 360px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
