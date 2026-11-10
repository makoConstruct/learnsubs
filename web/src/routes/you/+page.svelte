<script lang="ts">
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import { checkRelay } from '../../../convex/cowatchIce';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { otherTitles, type LocalizedText } from '#lib/library/metadata.ts';
	import { LANGUAGES, SPOKEN, displayLocaleNow, languageList, languageName } from '#lib/languages.ts';
	import { browserLanguages, languageNames, learningLanguage, nativeLanguage, resetNativeLanguage, setLearningLanguage, setNativeLanguage } from '#lib/native-language.svelte.ts';
	import { forgetData } from '#lib/saveas.ts';
	import { secondScript } from '#lib/scripts.ts';
	import LatinScript from '#lib/LatinScript.svelte';
	import { account } from '#lib/auth.svelte.ts';
	import { usd } from '#lib/money.ts';
	import { errorText } from '#lib/errors.ts';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';

	// Your account (economy.ts), then the settings kept in this browser.
	const me = useQuery(api.economy.me, () => (account.signedIn ? {} : 'skip'));
	const statement = useQuery(api.economy.statement, () => (account.signedIn ? { display: nativeLanguage.code } : 'skip'));
	const history = useQuery(api.economy.history, () => (account.signedIn ? { display: nativeLanguage.code } : 'skip'))
	const lineTitle = (line: { title?: string; titles?: LocalizedText[] }) => [line.title, ...(line.titles ? otherTitles({ titles: line.titles }, nativeLanguage.code, line.title) : [])].join(' · ');;
	// A token whose account is gone (me is null) is as good as signed out: offer the sign-in form again.
	const signedIn = $derived(account.signedIn && me.data !== null);
	let email = $state(''), entering = $state(false), enterError = $state('');
	let linkNote = $state(''), wait = $state<string | null>(null);
	async function emailLink() {
		entering = true; enterError = ''; linkNote = '';
		const sent = await account.emailLink(email, i18n.locale);
		if (sent.status === 'sent') { linkNote = t('site.you.linkSent', { email }); wait = sent.wait; }
		else enterError = t(sent.status === 'limited' ? 'site.you.linkLimited' : 'site.you.linkFailed');
		entering = false;
	}
	// Opened in another browser (or tab), the link signs this one in too: it leaves a code for our secret.
	const handedOver = useQuery(api.signins.waiting, () => (wait && !account.signedIn ? { wait } : 'skip'));
	$effect(() => {
		const code = handedOver.data;
		if (!code || !wait) return;
		wait = null;
		void account.finishLink(code);
	});
	// Back from a sign-in link: its code signs in once.
	onMount(async () => {
		const url = new URL(location.href), code = url.searchParams.get('code');
		if (!code) return;
		url.searchParams.delete('code');
		replaceState(url, page.state);
		entering = true;
		if (!(await account.finishLink(code))) enterError = t('site.you.linkExpired');
		entering = false;
	});
	// The TURN relay saved on your account (relays.ts), shown without its password; a blank password keeps it.
	const client = useConvexClient();
	const relay = useQuery(api.relays.mine, () => (account.signedIn ? {} : 'skip'));
	let relayUrls = $state(''), relayUser = $state(''), relayPass = $state('');
	let relayBusy = $state(false), relayNote = $state(''), relayError = $state('');
	$effect(() => {
		const r = relay.data;
		if (r === undefined) return;
		relayUrls = r?.urls.join('\n') ?? ''; relayUser = r?.username ?? ''; relayPass = '';
	});
	async function relayDo(save: boolean) {
		relayNote = relayError = '';
		const r = { urls: relayUrls.split('\n'), username: relayUser, credential: relayPass };
		if (save) try { checkRelay({ ...r, credential: relayPass.trim() ? relayPass : relay.data ? 'saved' : '' }); }
		catch { relayError = t('site.you.relayInvalid'); return; }
		relayBusy = true;
		try {
			if (save) { await client.mutation(api.relays.save, r); relayPass = ''; relayNote = t('site.you.relaySaved'); }
			else await client.mutation(api.relays.clear, {});
		} catch (e) {
			relayError = (e as { data?: { code?: unknown } }).data?.code === 'relay.invalid' ? t('site.you.relayInvalid') : errorText(e);
		}
		relayBusy = false;
	}
	const day = (ms: number) => (i18n.locale, new Date(ms).toLocaleDateString(displayLocaleNow(), { day: 'numeric', month: 'short', year: 'numeric' }));
	const fromBrowser = browserLanguages();
	// Derived: a language with a second script names itself in the one the viewer reads, which a switch below changes.
	const options = $derived(LANGUAGES.map((code) => ({ code, ...languageNames(code) })).sort((a, b) => a.english.localeCompare(b.english, 'en')));
	const label = (o: { own: string; english: string }) => (o.own === o.english ? o.english : `${o.english} · ${o.own}`);
	let forgetting = $state<'' | 'busy' | 'done'>('');
	async function forget() {
		forgetting = 'busy';
		await forgetData();
		forgetting = 'done';
	}
</script>

<svelte:head><title>{t('site.you.title')}</title></svelte:head>

<div class="mast measure">
	<div class="kicker">{t('site.you.kicker')}</div>
	<h1>{t('nav.you')}</h1>
	<p>{t('site.you.intro')}</p>
</div>

<section class="section measure">
	<h3>{t('site.you.account')}</h3>
	{#if signedIn}
		{#if me.data}
			<p>{me.data.email} · <strong>{t('site.you.balance', { amount: usd(me.data.balance) })}</strong> · <button class="linkbtn" onclick={() => account.signOut()}>{t('site.you.signOut')}</button></p>
		{:else}
			<p class="dim small">{t('make.job.loading')}</p>
		{/if}
		{#if statement.data?.length}
			<h3 style="margin-top:24px">{t('site.you.statement')}</h3>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>{t('site.you.when')}</th><th>{t('site.you.what')}</th><th class="num">{t('site.you.amount')}</th></tr></thead>
				<tbody>{#each statement.data as line (line._id)}
					<tr><td>{day(line._creationTime)}</td>
						<td>{#if line.kind === 'job' && line.jobId}<a href="/job/{line.jobId}">{line.title ? (line.target ? t('site.you.lineGloss', { language: languageName(line.target), title: lineTitle(line) }) : t('site.you.lineJob', { title: lineTitle(line) })) : t('site.you.lineJobGone')}</a>{:else}{t('site.you.lineGrant')}{/if}</td>
						<td class="num">{line.delta > 0 ? '+' : ''}{usd(line.delta)}</td></tr>
				{/each}</tbody>
			</table></div>
		{/if}
		{#if history.data?.length}
			<h3 style="margin-top:24px">{t('site.you.history')}</h3>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>{t('site.you.when')}</th><th>{t('site.you.film')}</th><th>{t('site.you.status')}</th><th class="num">{t('site.you.charged')}</th></tr></thead>
				<tbody>{#each history.data as job (job._id)}
					<tr><td>{day(job._creationTime)}</td><td><a href={job.entryNo === undefined ? `/job/${job._id}` : `/entry/${job.entryNo}`}>{job.target ? t('site.you.lineGloss', { language: languageName(job.target), title: job.title }) : job.title}</a>{#if job.titles}<OtherTitles metadata={{ titles: job.titles }} shown={job.title} />{/if}</td><td><a href="/job/{job._id}">{t(`make.job.status.${job.status}`)}</a></td>
						<td class="num">{#if job.charged !== undefined}{usd(job.charged)}{:else if job.free}{t('site.you.free')}{:else if job.estimate && (job.status === 'queued' || job.status === 'running')}<span class="dim">{usd(job.estimate.low)}–{usd(job.estimate.high)}</span>{/if}</td></tr>
				{/each}</tbody>
			</table></div>
		{/if}
	{:else}
		<form class="enter" onsubmit={(e) => { e.preventDefault(); emailLink(); }}>
			<input type="email" autocomplete="email" placeholder={t('site.you.email')} aria-label={t('site.you.email')} required bind:value={email} />
			<div class="row"><button class="btn small" disabled={entering}>{t('site.you.emailLink')}</button></div>
		</form>
		{#if linkNote}<p class="small" role="status">{linkNote}</p>{/if}
		{#if enterError}<p class="error small" role="alert">{enterError}</p>{/if}
	{/if}
</section>

<section class="section measure">
	<h3>{t('site.you.native')}</h3>
	<select aria-label={t('site.you.native')} value={nativeLanguage.code} onchange={(e) => setNativeLanguage(e.currentTarget.value)}>
		{#each options as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}
	</select>
	{#if secondScript(nativeLanguage.code)}<LatinScript />{/if}
	<p class="dim small" style="margin-top:10px">
		{t('site.you.nativeHelp')}
		{#if nativeLanguage.chosen}
			{t('site.you.chose')}{#if fromBrowser.length}{' '}<button class="linkbtn" onclick={resetNativeLanguage}>{t('site.you.follow')}</button>{/if}
		{:else if fromBrowser.length}
			{t('site.you.fromBrowser')}
		{/if}
	</p>
</section>

<section class="section measure">
	<h3>{t('site.you.learning')}</h3>
	<select aria-label={t('site.you.learningLabel')} value={learningLanguage.code ?? ''} onchange={(e) => setLearningLanguage(e.currentTarget.value || null)}>
		<option value="">{t('site.you.none')}</option>
		{#each options as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}
	</select>
	<p class="dim small" style="margin-top:10px">
		{t('site.you.learningHelp')}
		{#if learningLanguage.code && !SPOKEN.includes(learningLanguage.code as never)}
			{t('site.you.notYet', { spoken: languageList(SPOKEN), language: languageName(learningLanguage.code) })}
		{/if}
	</p>
</section>

{#if signedIn}
	<section class="section measure">
		<h3>{t('site.you.relay')}</h3>
		<p class="dim small">{t('site.you.relayIntro')}</p>
		<form class="enter" style="margin-top:10px" onsubmit={(e) => { e.preventDefault(); relayDo(true); }}>
			<label class="dim small" for="relay-urls">{t('site.you.relayUrls')}</label>
			<!-- An example of the format: machine syntax, with a neutral host, so it needs no translation and names no provider. -->
			<textarea id="relay-urls" class="mono" rows="3" spellcheck="false" autocomplete="off" placeholder={'turn:relay.example.com:3478\nturn:relay.example.com:3478?transport=tcp'} bind:value={relayUrls}></textarea>
			<p class="dim small hint">{t('site.you.relayUrlsHint')}</p>
			<input autocomplete="off" placeholder={t('site.you.relayUsername')} aria-label={t('site.you.relayUsername')} bind:value={relayUser} />
			<input type="password" autocomplete="new-password" placeholder={t(relay.data ? 'site.you.relayPasswordSaved' : 'site.you.relayPassword')} aria-label={t('site.you.relayPassword')} bind:value={relayPass} />
			<div class="row">
				<button class="btn small" disabled={relayBusy}>{t('site.you.relaySave')}</button>
				{#if relay.data}<button type="button" class="btn small alt" disabled={relayBusy} onclick={() => relayDo(false)}>{t('site.you.relayRemove')}</button>{/if}
			</div>
		</form>
		{#if relayNote}<p class="small" role="status">{relayNote}</p>{/if}
		{#if relayError}<p class="error small" role="alert">{relayError}</p>{/if}
	</section>
{/if}

<section class="section measure">
	<h3>{t('site.you.kept')}</h3>
	<p class="dim small">{t('site.you.keptHelp')}</p>
	<p class="small" style="margin-top:10px">{#if forgetting === 'done'}{t('site.you.forgotten')}{:else}<button class="linkbtn" disabled={forgetting === 'busy'} onclick={forget}>{t('site.you.forget')}</button>{/if}</p>
</section>

<style>
	.enter { display:grid; gap:8px; max-width:420px; }
	.enter input, .enter textarea { font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	.enter .row { display:flex; gap:8px; flex-wrap:wrap; }
	.enter textarea.mono { font:13px var(--mono); resize:vertical; }
	.enter label, .enter .hint { margin:0; }
	select { display:block; width:100%; max-width:420px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
