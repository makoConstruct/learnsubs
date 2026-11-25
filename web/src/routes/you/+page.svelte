<script lang="ts">
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import { checkRelay } from '../../../convex/cowatchIce';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { otherTitles, type LocalizedText } from '#lib/library/metadata.ts';
	import { LANGUAGES, SPOKEN, displayLocales, info, isChinese, isSpoken, languageName, spokenList, spokenName } from '#lib/languages.ts';
	import { ownFirst, ownFirstInOrder } from '#lib/language-order.ts';
	import { browserLanguages, chooseNative, nativeChosen, languageNames, learningLanguage, nativeLanguage, nativeOption, nativeOptions, readerScript, resetNativeLanguage, setLearningLanguage, spokenNames } from '#lib/native-language.svelte.ts';
	import { forgetData } from '#lib/saveas.ts';
	import { secondScript } from '#lib/scripts.ts';
	import LatinScript from '#lib/LatinScript.svelte';
	import HanScript from '#lib/HanScript.svelte';
	import SignIn from '#lib/SignIn.svelte';
	import GiftIcon from '#lib/GiftIcon.svelte';
	import TopUp from '#lib/TopUp.svelte';
	import { account } from '#lib/auth.svelte.ts';
	import Identity from '#lib/cowatch/Identity.svelte';
	import { cowatch, loadIdentity } from '#lib/cowatch/session.svelte.ts';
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
	let entering = $state(false), enterError = $state(''); // finishing the link this page was opened with; the form is SignIn.svelte
	// Back from Stripe's Checkout (TopUp.svelte): credit what it bought now, rather than waiting for the webhook.
	onMount(() => {
		const url = new URL(location.href), session = url.searchParams.get('paid');
		if (!session) return;
		url.searchParams.delete('paid');
		replaceState(url, page.state);
		client.action(api.stripe.claim, { session }).catch(() => {}); // the webhook credits it anyway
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
	// How others see you (cowatch/look.ts): on your account when signed in, else in this browser. The form shows once
	// that's loaded, so it keeps only what's changed in it.
	let loaded = $state(false);
	$effect(() => { void account.signedIn; loaded = false; void loadIdentity(client).then(() => (loaded = true)); });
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
	// Accounts you support, and who supports you (supports.ts). Limits are typed in dollars and kept in µUSD.
	const supports = useQuery(api.supports.mine, () => (account.signedIn ? {} : 'skip'));
	const micros = (dollars: string) => Math.round(Number(dollars) * 1e6);
	let supportEmail = $state(''), supportLimit = $state(''), supportBusy = $state(false), supportError = $state('');
	let supportAsk = $state(''), supportNote = $state(''); // asked: the email with credit of its own; note: the one not signed up yet
	async function supportAdd(anyway = false) {
		supportError = supportNote = '';
		const email = supportEmail.trim(), limit = micros(supportLimit);
		if (!Number.isSafeInteger(limit) || limit < 0) return;
		supportBusy = true;
		try {
			const added = await client.mutation(api.supports.add, { email, limit, anyway });
			supportAsk = added === 'hasCredit' ? email : '';
			if (added === 'notSignedUp') supportNote = email;
			if (added !== 'hasCredit') supportEmail = supportLimit = '';
		} catch (e) { supportError = errorText(e); }
		supportBusy = false;
	}
	async function supportDo(run: () => Promise<unknown>) {
		supportError = '';
		try { await run(); } catch (e) { supportError = errorText(e); }
	}
	// Giving credit to another account (economy.ts gift), typed in dollars. The key makes a resent gift a no-op.
	let giving = $state(false), giftEmail = $state(''), giftAmount = $state(''), giftBusy = $state(false), giftError = $state('');
	let giftKey = crypto.randomUUID();
	async function giftSend() {
		giftError = '';
		const amount = micros(giftAmount);
		if (!Number.isSafeInteger(amount) || amount <= 0) return;
		giftBusy = true;
		try {
			await client.mutation(api.economy.gift, { email: giftEmail.trim(), amount, key: giftKey });
			giftKey = crypto.randomUUID(); giftEmail = giftAmount = ''; giving = false;
		} catch (e) { giftError = errorText(e); }
		giftBusy = false;
	}
	const day = (ms: number) => (i18n.tag, new Date(ms).toLocaleDateString(displayLocales(), { day: 'numeric', month: 'short', year: 'numeric' }));
	const fromBrowser = browserLanguages();
	// The learning list: the spoken languages first, then the rest (language-order.ts), each part by name in the site's
	// language. Derived, and from i18n.tag: a language with a second script names itself in the one the viewer reads, which
	// a switch below changes, and the site's language names them all. A spoken language is named as one (languages.ts
	// spokenName, long: 'Chinese (Mandarin)'; native-language.svelte.ts spokenNames: 普通话 "Putonghua"), any other as a language.
	const learnables = $derived((i18n.tag, LANGUAGES.map((code) => {
		const { own, ownKnown } = isSpoken(code) ? spokenNames(code) : languageNames(code);
		return { code, site: isSpoken(code) ? spokenName(code) : languageName(code), own, ownKnown };
	}))
		.sort((a, b) => a.site.localeCompare(b.site, displayLocales())));
	const learning = $derived(ownFirstInOrder(learnables, SPOKEN, (o) => o.code));
	// Your own language: Chinese once for each of its scripts, as each has its own catalogue, and once for Taiwan's words
	// (nativeOptions), the browser's languages first in its order (Chinese's three together: ownFirst by language). An
	// option is passed to chooseNative whole, so Taiwan's sets the region with the script.
	const natives = $derived((i18n.tag, nativeOptions()));
	const native = $derived(ownFirst(natives, fromBrowser, (o) => o.code));
	/** An option's label: its name in the site's language, then its own name, one name where the two differ only in case
	 * ('français' and 'Français' on a French page) or where the browser doesn't know its own name (ownKnown), which is then
	 * the English one ("Albanisch · Albanian" on a German page). */
	const label = (o: { site: string; own: string; ownKnown: boolean }) => (o.ownKnown && o.site.localeCompare(o.own, displayLocales(), { sensitivity: 'accent' }) ? `${o.site} · ${o.own}` : o.site);
	let forgetting = $state<'' | 'busy' | 'done'>('');
	async function forget() {
		forgetting = 'busy';
		await forgetData();
		forgetting = 'done';
	}
</script>

<svelte:head><title>{t('site.you.title')}</title></svelte:head>

<div class="mast measure">
	<h1>{t('nav.you')}</h1>
	<p>{t('site.you.intro')}</p>
</div>

<section class="section measure">
	<h3>{t('site.you.account')}</h3>
	{#if signedIn}
		{#if me.data}
			<p>{me.data.email} · <strong>{t('site.you.balance', { amount: usd(me.data.balance) })}</strong> · <button class="linkbtn" onclick={() => account.signOut()}>{t('site.you.signOut')}</button></p>
			{#if supports.data?.supportedBy}{@const by = supports.data.supportedBy}
				<p class="small">{t('site.you.supportedBy', { email: by.email, limit: usd(by.limit) })}{#if by.usedUp}{' '}{t('site.you.supportUsedUp')}{/if}</p>
			{/if}
			<!-- With credit to pay from, generations skip the free pools unless this is unticked (economy.ts decide). -->
			{#if me.data.balance > 0 || supports.data?.supportedBy}
				<p class="small"><label><input type="checkbox" checked={!me.data.spendFree} onchange={(e) => client.mutation(api.economy.setSpendFree, { on: !e.currentTarget.checked })} /> {t('site.you.conserveFree')}</label>
					<br /><span class="dim">{t('site.you.conserveFreeHelp')}</span></p>
			{/if}
			{#if me.data.available > 0}
				{#if giving}
					<form class="enter" onsubmit={(e) => { e.preventDefault(); giftSend(); }}>
						<input type="email" autocomplete="off" placeholder={t('site.you.email')} aria-label={t('site.you.email')} required bind:value={giftEmail} oninput={() => (giftKey = crypto.randomUUID())} />
						<input type="number" min="0.01" max={me.data.available / 1e6} step="0.01" placeholder={t('site.you.amount')} aria-label={t('site.you.amount')} required bind:value={giftAmount} oninput={() => (giftKey = crypto.randomUUID())} />
						<div class="row"><button class="btn small gift" disabled={giftBusy}><GiftIcon />{t('site.you.gift')}</button></div>
					</form>
					{#if giftError}<p class="error small" role="alert">{giftError}</p>{/if}
				{:else}
					<p class="small"><button class="linkbtn gift" onclick={() => (giving = true)}><GiftIcon />{t('site.you.gift')}</button></p>
				{/if}
			{/if}
			{#if me.data.cards}
				<div class="cards">
					<TopUp />
					{#if me.data.card}<p class="small">{t('site.you.card', { last4: me.data.card })}</p>{/if}
				</div>
			{/if}
		{:else}
			<p class="dim small">{t('make.job.loading')}</p>
		{/if}
		{#if statement.data?.length}
			<h3 style="margin-top:24px">{t('site.you.statement')}</h3>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>{t('site.you.when')}</th><th>{t('site.you.what')}</th><th class="num">{t('site.you.amount')}</th></tr></thead>
				<tbody>{#each statement.data as line (line._id)}
					<tr><td>{day(line._creationTime)}</td>
						<td>{#if line.kind === 'job' && line.jobId}<a href="/job/{line.jobId}">{line.title ? (line.target ? t('site.you.lineGloss', { language: languageName(line.target, line.targetRegion), title: lineTitle(line) }) : t('site.you.lineJob', { title: lineTitle(line) })) : t('site.you.lineJobGone')}</a>{:else if line.kind === 'card'}{t('site.you.lineCard')}{:else if line.kind === 'gift'}{t(line.delta < 0 ? 'site.you.lineGiftTo' : 'site.you.lineGiftFrom', { email: line.email ?? '' })}{:else}{t('site.you.lineGrant')}{/if}</td>
						<td class="num">{line.delta > 0 ? '+' : ''}{usd(line.delta)}</td></tr>
				{/each}</tbody>
			</table></div>
		{/if}
		{#if history.data?.length}
			<h3 style="margin-top:24px">{t('site.you.history')}</h3>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>{t('site.you.when')}</th><th>{t('site.you.film')}</th><th>{t('site.you.status')}</th><th class="num">{t('site.you.charged')}</th></tr></thead>
				<tbody>{#each history.data as job (job._id)}
					<tr><td>{day(job._creationTime)}</td><td><a href={job.entryNo === undefined ? `/job/${job._id}` : `/entry/${job.entryNo}`}>{job.target ? t('site.you.lineGloss', { language: languageName(job.target, job.targetRegion), title: job.title }) : job.title}</a>{#if job.titles}<OtherTitles metadata={{ titles: job.titles }} shown={job.title} />{/if}</td><td><a href="/job/{job._id}">{t(`make.job.status.${job.status}`)}</a></td>
						<td class="num">{#if job.charged !== undefined}{usd(job.charged)}{:else if job.free}{t('site.you.free')}{:else if job.estimate && (job.status === 'queued' || job.status === 'running')}<span class="dim">{usd(job.estimate.low)}–{usd(job.estimate.high)}</span>{/if}</td></tr>
				{/each}</tbody>
			</table></div>
		{/if}
	{:else}
		<SignIn busy={entering} error={enterError} />
	{/if}
</section>

<section class="section measure">
	<h3>{t('site.you.kicker')}</h3>
	{#if loaded}<Identity onkept={() => void cowatch.session?.rename()} />{/if}
</section>

<section class="section measure">
	<h3>{t('site.you.native')}</h3>
	<select aria-label={t('site.you.native')} value={nativeOption()} onchange={(e) => { const value = e.currentTarget.value, o = natives.find((n) => n.value === value); if (o) chooseNative(o); }}>
		{#each native.first as o (o.value)}<option value={o.value}>{label(o)}</option>{/each}{#if native.first.length}<hr />{/if}
		{#each native.rest as o (o.value)}<option value={o.value}>{label(o)}</option>{/each}
	</select>
	{#if secondScript(nativeLanguage.code)}<LatinScript />{/if}
	<!-- The script a reader of a language written in either Han script reads it in, where the list above has no option
		for each (Cantonese: one catalogue): it sets the reader's script, not the spoken line's (2026-11-25 design,
		part 7). A Chinese reader chooses it in the list. -->
	{#if isChinese(nativeLanguage.code) && !info(nativeLanguage.code)?.catalogues}{@const script = readerScript()}{#if script}<HanScript drawn={[script]} />{/if}{/if}
	<p class="dim small" style="margin-top:10px">
		{t('site.you.nativeHelp')}
		{#if nativeChosen()}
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
		{#each learning.first as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}{#if learning.first.length}<hr />{/if}
		{#each learning.rest as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}
	</select>
	<p class="dim small" style="margin-top:10px">
		{t('site.you.learningHelp')}
		{#if learningLanguage.code && !SPOKEN.includes(learningLanguage.code as never)}
			{t('site.you.notYet', { spoken: spokenList(SPOKEN), language: spokenName(learningLanguage.code, 'short') })}
		{/if}
	</p>
</section>

{#if signedIn}
	<section class="section measure" id="supported">
		<h3>{t('site.you.supported')}</h3>
		{#if supports.data?.supporting.length}
			{#each supports.data.supporting as s (s._id)}
				<div class="supporting">
					<div>{s.email}</div>
					{#if !s.signedUp}<div class="dim small">{t('site.you.supportNotSignedUp', { email: s.email })}</div>{/if}
					<div class="row small"><span class="dim">{t('site.you.supportSpent', { spent: usd(s.spent), limit: usd(s.limit) })}</span>
						<input class="limit" type="number" min="0" step="0.01" aria-label={t('site.you.supportLimit')} value={s.limit / 1e6}
							onchange={(e) => { const limit = micros(e.currentTarget.value); if (Number.isSafeInteger(limit) && limit >= 0) supportDo(() => client.mutation(api.supports.setLimit, { id: s._id, limit })); }} />
						<button class="linkbtn" onclick={() => supportDo(() => client.mutation(api.supports.stop, { id: s._id }))}>{t('site.you.supportStop')}</button></div>
				</div>
			{/each}
		{/if}
		<form class="enter" style="margin-top:10px" onsubmit={(e) => { e.preventDefault(); supportAdd(); }}>
			<input type="email" autocomplete="off" placeholder={t('site.you.email')} aria-label={t('site.you.email')} required bind:value={supportEmail} oninput={() => (supportAsk = '')} />
			<input type="number" min="0" step="0.01" placeholder={t('site.you.supportLimit')} aria-label={t('site.you.supportLimit')} required bind:value={supportLimit} />
			<div class="row"><button class="btn small" disabled={supportBusy}>{t('site.you.supportAdd')}</button></div>
		</form>
		{#if supportAsk}
			<p class="small" role="alert">{t('site.you.supportHasCredit', { email: supportAsk })}
				<button class="linkbtn" disabled={supportBusy} onclick={() => supportAdd(true)}>{t('site.you.supportAnyway')}</button></p>
		{/if}
		{#if supportNote}<p class="small" role="status">{t('site.you.supportNotSignedUp', { email: supportNote })}</p>{/if}
		{#if supportError}<p class="error small" role="alert">{supportError}</p>{/if}
	</section>

	<section class="section measure">
		<h3>{t('site.you.relay')}</h3>
		<p class="dim small">{t('site.you.relayIntro')}</p>
		<form class="enter" style="margin-top:10px" onsubmit={(e) => { e.preventDefault(); relayDo(true); }}>
			<label class="dim small" for="relay-urls">{t('site.you.relayUrls')}</label>
			<!-- An example of the format: machine syntax, with a neutral host, so it needs no translation and names no provider. -->
			<textarea id="relay-urls" rows="3" spellcheck="false" autocomplete="off" placeholder={'turn:relay.example.com:3478\nturn:relay.example.com:3478?transport=tcp'} bind:value={relayUrls}></textarea>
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
	.gift { display:inline-flex; align-items:center; gap:6px; }
	.supporting { margin-block:0 16px; }
	.cards { margin-top:16px; }
	.supporting .row { display:flex; gap:8px 12px; flex-wrap:wrap; align-items:center; margin-top:4px; }
	input.limit { width:7em; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:4px 6px; }
	#relay-urls { resize:vertical; }
	.enter label, .enter .hint { margin:0; }
	select { display:block; width:100%; max-width:420px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
