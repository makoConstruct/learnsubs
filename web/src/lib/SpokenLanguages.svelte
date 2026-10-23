<script lang="ts">
	import { SPOKEN, textDir } from '#lib/languages.ts';
	import { i18n, loadCatalogue, messagesIn, t, tAround } from '#lib/i18n/index.svelte.ts';
	import { languageNames, learningLanguage, nativeLanguage, setLearningLanguage, setNativeLanguage } from '#lib/native-language.svelte.ts';

	// The languages learnsubs can be made in, each named in its own script. Choosing one sets it as the viewer's native
	// or learning language (kept in this browser, as on /you).
	const languages = SPOKEN.map((code) => ({ code, ...languageNames(code) }));
	let dialog: HTMLDialogElement;
	let open = $state<(typeof languages)[number] | null>(null);

	function show(l: (typeof languages)[number]) { open = l; void loadCatalogue(l.code); dialog.showModal(); }
	function pick(set: () => void) { set(); dialog.close(); }
</script>

<ul class="langs">
	{#each languages as l (l.code)}
		<li>
			<button type="button" onclick={() => show(l)} title={l.english}>
				<span lang={l.code} dir={textDir(l.code)}>{l.own}</span>
				{#if nativeLanguage.chosen && nativeLanguage.code === l.code}<span class="tag">{t('site.langs.native')}</span>
				{:else if learningLanguage.code === l.code}<span class="tag">{t('site.langs.learning')}</span>{/if}
			</button>
		</li>
	{/each}
</ul>

<!-- A choice about a language reads in that language too, and in English, for someone who doesn't read the site's
     language yet: the language chosen first, then the site's, then English, each once (messagesIn). -->
{#snippet choice(key: string)}
	{#each messagesIn([open!.code, i18n.locale], key) as m, k (m.lang)}<span class:also={k > 0} lang={m.lang} dir={textDir(m.lang)}>{m.text}</span>{/each}
{/snippet}

<dialog bind:this={dialog} aria-label={open?.english} onclose={() => (open = null)}>
	{#if open}
		<h2 lang={open.code} dir={textDir(open.code)}>{open.own}</h2>
		{#if open.own !== open.english}<p class="dim">{open.english}</p>{/if}
		<div class="actions">
			{#if nativeLanguage.chosen && nativeLanguage.code === open.code}
				<button class="btn small choice" type="button" disabled>{@render choice('site.langs.yourNative')}</button>
			{:else}
				<button class="btn small choice" type="button" onclick={() => pick(() => setNativeLanguage(open!.code))}>{@render choice('site.langs.makeNative')}</button>
			{/if}
			{#if learningLanguage.code === open.code}
				<button class="btn alt small choice" type="button" onclick={() => pick(() => setLearningLanguage(null))}>{@render choice('site.langs.stop')}</button>
			{:else}
				<button class="btn alt small choice" type="button" onclick={() => pick(() => setLearningLanguage(open!.code))}>{@render choice('site.langs.learn')}</button>
			{/if}
		</div>
		<p class="small dim">{tAround('site.langs.help', 'link')[0]}<a href="/you">{t('nav.you')}</a>{tAround('site.langs.help', 'link')[1]}</p>
		<button class="linkbtn small" type="button" onclick={() => dialog.close()}>{t('site.langs.close')}</button>
	{/if}
</dialog>

<style>
	/* Inline blocks, flowing left to right. font-size:0 drops the spaces between them; the buttons set their own. */
	.langs { list-style:none; padding:0; margin:0 -4px; font-size:0; }
	.langs li { display:inline-block; margin:4px; }
	.langs button { display:inline-flex; align-items:baseline; gap:8px; font:17px/1.3 var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:7px 12px; cursor:pointer; }
	.langs button:hover { border-color:var(--ink); }
	.tag { font:500 11px var(--mono); color:var(--dim); }
	dialog { width:min(420px, calc(100vw - 32px)); box-sizing:border-box; padding:24px; border:var(--line) solid var(--rule); background:var(--bg); color:var(--ink); }
	dialog::backdrop { background:rgb(0 0 0 / .65); }
	dialog h2 { margin:0; }
	dialog .dim { margin:4px 0 0; }
	.actions { display:flex; flex-wrap:wrap; gap:10px; margin:20px 0 16px; }
	.choice { display:inline-flex; flex-direction:column; align-items:flex-start; gap:2px; text-align:start; }
	.choice .also { font-size:.82em; opacity:.75; font-weight:400; }
</style>
