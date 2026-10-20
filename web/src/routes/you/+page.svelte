<script lang="ts">
	import { LANGUAGES, SPOKEN, languageList, languageName } from '#lib/languages.ts';
	import { browserLanguages, languageNames, learningLanguage, nativeLanguage, resetNativeLanguage, setLearningLanguage, setNativeLanguage } from '#lib/native-language.svelte.ts';
	import { forgetData } from '#lib/saveas.ts';

	// Until there are accounts, everything here is kept in this browser.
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
	<p>There are no accounts yet. These settings are kept in this browser.</p>
</div>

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
	select { display:block; width:100%; max-width:420px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
