<script lang="ts">
	import { SPOKEN, textDir } from '#lib/languages.ts';
	import { i18n, loadCatalogue, messagesIn, t } from '#lib/i18n/index.svelte.ts';
	import { learningLanguage, nativeLanguage, setLearningLanguage, setNativeLanguage, spokenNames } from '#lib/native-language.svelte.ts';

	// The languages learnsubs can be made in, each named in its own script as the language a film's speech is in, short
	// (spokenNames: 普通话 "Putonghua", in the script the viewer reads Chinese in, and tagged with it, ownLang), its title in
	// the site's language.
	// Choosing one sets it as the viewer's native or learning language (kept in this browser, as on /you).
	const languages = $derived((i18n.tag, SPOKEN.map((code) => ({ code, ...spokenNames(code) }))));
	let dialog: HTMLDialogElement;
	let open = $state<(typeof languages)[number] | null>(null);

	// The choice opens just under the name clicked, as a dropdown would (kept within the screen's width), and scrolls
	// with the page; a click outside it closes it.
	let under: HTMLElement | null = null;
	// It's placed before it opens too: opening focuses its first button, and the browser would scroll to wherever the
	// dialog was left (or the top of the page) to show it.
	function show(l: (typeof languages)[number], button: HTMLElement) {
		open = l; under = button; void loadCatalogue(l.code); place(); dialog.showModal(); place();
	}
	function place() {
		if (!under) return;
		const r = under.getBoundingClientRect(), w = dialog.offsetWidth || Math.min(420, innerWidth - 32) /* its CSS width, while closed */;
		dialog.style.top = `${r.bottom + scrollY + 4}px`;
		dialog.style.left = `${Math.max(16, Math.min(r.left, innerWidth - w - 16)) + scrollX}px`;
	}
	function outside(e: MouseEvent) {
		const r = dialog.getBoundingClientRect();
		if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
	}
	function pick(set: () => void) { set(); dialog.close(); }
</script>

<ul class="langs">
	{#each languages as l (l.code)}
		<li>
			<button type="button" onclick={(e) => show(l, e.currentTarget)} title={l.site}>
				<span lang={l.ownLang} dir={textDir(l.code)}>{l.own}</span>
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

<svelte:window onresize={place} />
<dialog bind:this={dialog} aria-label={open?.site} onclose={() => { open = null; under = null; }} onclick={outside}>
	{#if open}
		<h2 lang={open.ownLang} dir={textDir(open.code)}>{open.own}</h2>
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
		<p class="small dim">{t('site.langs.help')}</p>
		<button class="linkbtn small" type="button" onclick={() => dialog.close()}>{t('site.langs.close')}</button>
	{/if}
</dialog>

<style>
	/* Bare names, flowing left to right, kept apart by their own padding: 16 px of space between names, between rows,
	   and below the list (above it, the home page's own). The side margins line the first name up with the column; the bottom one takes 2 px
	   off the 10 px top margin of the clip under it on the home page. Line heights are whole pixels, so the list is a whole
	   number of pixels tall: on a fraction, the clip under it gets a pale top row, blended with the page. */
	.langs { list-style:none; padding:0; margin:0 -8px -2px; display:flex; flex-wrap:wrap; }
	.langs li { display:flex; }
	.langs button { display:inline-flex; align-items:baseline; gap:6px; font:14.5px/19px var(--sans); background:none; color:var(--dim); border:0; padding:8px; cursor:pointer; }
	.langs button:hover { text-decoration:underline; text-decoration-thickness:var(--line); }
	.tag { font:500 11px/1 var(--sans); color:var(--dim); }
	dialog { position:absolute; margin:0; max-width:none; width:min(420px, calc(100vw - 32px)); box-sizing:border-box; padding:24px; border:var(--line) solid var(--rule); background:var(--bg); color:var(--ink); box-shadow:0 8px 28px rgb(0 0 0 / .18); }
	dialog::backdrop { background:none; }
	dialog h2 { margin:0; }
	dialog .dim { margin:4px 0 0; }
	.actions { display:flex; flex-wrap:wrap; gap:10px; margin:20px 0 16px; }
	.choice { display:inline-flex; flex-direction:column; align-items:flex-start; gap:2px; text-align:start; }
	.choice .also { font-size:.82em; opacity:.75; font-weight:400; }
</style>
