<script lang="ts">
	import { LANGUAGES, SPOKEN, languageList, languageName } from '#lib/languages.ts';
	import { browserLanguages, languageNames, learningLanguage, nativeLanguage, resetNativeLanguage, setLearningLanguage, setNativeLanguage } from '#lib/native-language.svelte.ts';
	import { forgetData } from '#lib/saveas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';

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

<svelte:head><title>{t('site.you.title')}</title></svelte:head>

<div class="mast measure">
	<div class="kicker">{t('site.you.kicker')}</div>
	<h1>{t('nav.you')}</h1>
	<p>{t('site.you.intro')}</p>
</div>

<section class="section measure">
	<h3>{t('site.you.native')}</h3>
	<select aria-label={t('site.you.native')} value={nativeLanguage.code} onchange={(e) => setNativeLanguage(e.currentTarget.value)}>
		{#each options as o (o.code)}<option value={o.code}>{label(o)}</option>{/each}
	</select>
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

<section class="section measure">
	<h3>{t('site.you.kept')}</h3>
	<p class="dim small">{t('site.you.keptHelp')}</p>
	<p class="small" style="margin-top:10px">{#if forgetting === 'done'}{t('site.you.forgotten')}{:else}<button class="linkbtn" disabled={forgetting === 'busy'} onclick={forget}>{t('site.you.forget')}</button>{/if}</p>
</section>

<style>
	select { display:block; width:100%; max-width:420px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
