<script lang="ts">
	import { LANGUAGES, SPOKEN, languageList, languageName } from '#lib/languages.ts';
	import { browserLanguages, languageNames, learningLanguage, nativeLanguage, resetNativeLanguage, setLearningLanguage, setNativeLanguage } from '#lib/native-language.svelte.ts';
	import { forgetData } from '#lib/saveas.ts';
	import { useQuery } from 'convex-svelte';
	import { account } from '#lib/auth.svelte.ts';
	import { usd } from '#lib/money.ts';
	import { api } from '../../../convex/_generated/api';

	// Your account, and the settings kept in this browser.
	const me = useQuery(api.economy.me, () => (account.signedIn ? {} : 'skip'));
	const statement = useQuery(api.economy.statement, () => (account.signedIn ? {} : 'skip'));
	const history = useQuery(api.economy.history, () => (account.signedIn ? {} : 'skip'));
	let email = $state(''), password = $state(''), entering = $state(false), enterError = $state('');
	async function enter(how: 'signIn' | 'signUp') {
		entering = true; enterError = '';
		try { await account[how](email, password); password = ''; }
		catch (err) { enterError = err instanceof Error ? err.message : String(err); }
		finally { entering = false; }
	}
	const KINDS: Record<string, string> = { 'job.charge': 'Made a learnsub', 'job.refund': 'Refund: the learnsub failed', unlock: 'Unlocked a learnsub',
		'unlock.refund': 'Share of a later unlock', 'grant.signup': 'Welcome credit', 'grant.console': 'Credit from the archive' };
	const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
	const fromBrowser = browserLanguages();
	const options = LANGUAGES.map((code) => ({ code, ...languageNames(code) })).sort((a, b) => a.english.localeCompare(b.english, 'en'));
	const label = (o: { own: string; english: string }) => (o.own === o.english ? o.english : `${o.english} · ${o.own}`);
	let forgetting = $state<'' | 'busy' | 'done'>('');
	async function forget() {
		forgetting = 'busy';
		await forgetData();
		forgetting = 'done';
	}
</script>

<svelte:head><title>You · The learnsubs Archive</title></svelte:head>

<div class="mast measure">
	<div class="kicker">Profile</div>
	<h1>You</h1>
</div>

<section class="section measure">
	<h3>Account</h3>
	{#if account.signedIn}
		{#if me.data}
			<p>{me.data.email} · <strong>{usd(me.data.balance)}</strong> in credit · <button class="linkbtn" onclick={() => account.signOut()}>Sign out</button></p>
		{:else}
			<p class="dim small">Loading…</p>
		{/if}
		{#if statement.data?.length}
			<div class="tablewrap"><table class="list">
				<thead><tr><th>When</th><th>What</th><th class="num">Amount</th></tr></thead>
				<tbody>{#each statement.data as line (line._id)}
					<tr><td>{day(line._creationTime)}</td><td>{KINDS[line.kind] ?? line.kind}</td><td class="num">{line.delta > 0 ? '+' : ''}{usd(line.delta)}</td></tr>
				{/each}</tbody>
			</table></div>
		{/if}
		{#if history.data?.length}
			<h3 style="margin-top:24px">Learnsubs you made</h3>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>When</th><th>Title</th><th>Status</th><th class="num">Price</th></tr></thead>
				<tbody>{#each history.data as job (job._id)}
					<tr><td>{day(job._creationTime)}</td><td><a href="/job/{job._id}">{job.title}</a></td><td>{job.status}</td><td class="num">{job.price === undefined ? '' : usd(job.price)}</td></tr>
				{/each}</tbody>
			</table></div>
		{/if}
	{:else}
		<form class="enter" onsubmit={(e) => { e.preventDefault(); enter('signIn'); }}>
			<input type="email" autocomplete="email" placeholder="Email" aria-label="Email" required bind:value={email} />
			<input type="password" autocomplete="current-password" placeholder="Password" aria-label="Password" required minlength="8" bind:value={password} />
			<div class="row">
				<button class="btn small" disabled={entering}>Sign in</button>
				<button type="button" class="btn small alt" disabled={entering || !email || password.length < 8} onclick={() => enter('signUp')}>Create an account</button>
			</div>
		</form>
		{#if enterError}<p class="error small" role="alert">{enterError}</p>{/if}
		<p class="dim small" style="margin-top:10px">An account holds credit for making and unlocking learnsubs, and lists the ones you made.</p>
	{/if}
</section>

<section class="section measure">
	<h3>Native language</h3>
	<select aria-label="Native language" value={nativeLanguage.code} onchange={(e) => setNativeLanguage(e.currentTarget.value)}>
		{#each options as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}
	</select>
	<p class="dim small" style="margin-top:10px">
		Glosses and translations are written in it, and titles are shown in it beside the original.
		{#if nativeLanguage.chosen}
			You chose this.{#if fromBrowser.length}{' '}<button class="linkbtn" onclick={resetNativeLanguage}>Follow the browser instead</button>{/if}
		{:else if fromBrowser.length}
			Taken from your browser’s preferred languages.
		{/if}
	</p>
</section>

<section class="section measure">
	<h3>Learning</h3>
	<select aria-label="Language you're learning" value={learningLanguage.code ?? ''} onchange={(e) => setLearningLanguage(e.currentTarget.value || null)}>
		<option value="">None in particular</option>
		{#each options as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}
	</select>
	<p class="dim small" style="margin-top:10px">
		The listings show learnsubs in it first, new learnsubs assume it when a video doesn’t say what’s spoken, and the
		player offers its reading aids.
		{#if learningLanguage.code && !SPOKEN.includes(learningLanguage.code as never)}
			Learnsubs can be made in {languageList(SPOKEN)} so far, not yet in {languageName(learningLanguage.code)}.
		{/if}
	</p>
</section>

<section class="section measure">
	<h3>Kept in this browser</h3>
	<p class="dim small">To open learnsubs and carry on cowatching after a reload, this browser keeps your last video’s handle, the keys and subtitles of videos you used, the films you put on and the sessions you joined, with their downloaded pieces.</p>
	<p class="small" style="margin-top:10px">{#if forgetting === 'done'}Forgotten.{:else}<button class="linkbtn" disabled={forgetting === 'busy'} onclick={forget}>Forget all of that</button>{/if}</p>
</section>

<style>
	.enter { display:grid; gap:8px; max-width:420px; }
	.enter input { font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	.enter .row { display:flex; gap:8px; flex-wrap:wrap; }
	select { display:block; width:100%; max-width:420px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
