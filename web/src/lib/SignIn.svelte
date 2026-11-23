<script lang="ts">
	// Signing in: an email address, and a link sent to it (auth.svelte.ts, convex/signins.ts). On the account page, and
	// wherever something needs an account, so the visitor signs in without leaving what they were doing: the link opens
	// /you in a tab of its own, and this page is signed in with it, by the same browser's storage or, opened in another
	// browser or on a phone, by the code that leaves for our secret while this form is on the page.
	import { useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import { account } from '#lib/auth.svelte.ts';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';

	// `busy` and `error`: what the page itself is doing about signing in (the account page finishing a link it was opened with).
	let { busy = false, error = '' }: { busy?: boolean; error?: string } = $props();
	let email = $state(''), sending = $state(false), failed = $state('');
	let sentTo = $state(''), wait = $state<string | null>(null);
	async function emailLink() {
		sending = true; failed = ''; sentTo = '';
		const to = email, sent = await account.emailLink(to, i18n.catalogue);
		if (sent.status === 'sent') { sentTo = to; wait = sent.wait; }
		else failed = sent.status === 'limited' ? 'site.you.linkLimited' : 'site.you.linkFailed';
		sending = false;
	}
	const handedOver = useQuery(api.signins.waiting, () => (wait && !account.signedIn ? { wait } : 'skip'));
	$effect(() => {
		const code = handedOver.data;
		if (!code || !wait) return;
		wait = null;
		void account.finishLink(code);
	});
</script>

<form class="enter" onsubmit={(e) => { e.preventDefault(); void emailLink(); }}>
	<input type="email" autocomplete="email" placeholder={t('site.you.email')} aria-label={t('site.you.email')} required bind:value={email} />
	<button class="btn small" disabled={sending || busy}>{t('site.you.emailLink')}</button>
</form>
{#if sentTo}<p class="small" role="status">{t('site.you.linkSent', { email: sentTo })}</p>{/if}
{#if failed || error}<p class="error small" role="alert">{failed ? t(failed) : error}</p>{/if}

<style>
	.enter { display:flex; gap:8px; flex-wrap:wrap; align-items:center; max-width:420px; margin:8px 0; }
	.enter input { flex:1 1 220px; min-width:0; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	p { margin:6px 0; }
</style>
