<script lang="ts">
	import { SPOKEN, textDir } from '#lib/languages.ts';
	import { languageNames, learningLanguage, nativeLanguage, setLearningLanguage, setNativeLanguage } from '#lib/native-language.svelte.ts';

	// The languages learnsubs can be made in, each named in its own script. Choosing one sets it as the viewer's native
	// or learning language (kept in this browser, as on /you).
	const languages = SPOKEN.map((code) => ({ code, ...languageNames(code) }));
	let dialog: HTMLDialogElement;
	let open = $state<(typeof languages)[number] | null>(null);

	function show(l: (typeof languages)[number]) { open = l; dialog.showModal(); }
	function pick(set: () => void) { set(); dialog.close(); }
</script>

<ul class="langs">
	{#each languages as l (l.code)}
		<li>
			<button type="button" onclick={() => show(l)} title={l.english}>
				<span lang={l.code} dir={textDir(l.code)}>{l.own}</span>
				{#if nativeLanguage.chosen && nativeLanguage.code === l.code}<span class="tag">native</span>
				{:else if learningLanguage.code === l.code}<span class="tag">learning</span>{/if}
			</button>
		</li>
	{/each}
</ul>

<dialog bind:this={dialog} aria-label={open?.english} onclose={() => (open = null)}>
	{#if open}
		<h2 lang={open.code} dir={textDir(open.code)}>{open.own}</h2>
		{#if open.own !== open.english}<p class="dim">{open.english}</p>{/if}
		<div class="actions">
			{#if nativeLanguage.chosen && nativeLanguage.code === open.code}
				<button class="btn small" type="button" disabled>Your native language</button>
			{:else}
				<button class="btn small" type="button" onclick={() => pick(() => setNativeLanguage(open!.code))}>It’s my native language</button>
			{/if}
			{#if learningLanguage.code === open.code}
				<button class="btn alt small" type="button" onclick={() => pick(() => setLearningLanguage(null))}>Stop learning it</button>
			{:else}
				<button class="btn alt small" type="button" onclick={() => pick(() => setLearningLanguage(open!.code))}>I’m learning it</button>
			{/if}
		</div>
		<p class="small dim">Glosses are written in your native language. Learnsubs in the language you’re learning are listed first. Both are kept in this browser; change them on <a href="/you">You</a>.</p>
		<button class="linkbtn small" type="button" onclick={() => dialog.close()}>Close</button>
	{/if}
</dialog>

<style>
	/* Inline blocks, so text-wrap:balance spreads them evenly over however many lines they need. font-size:0 drops the
	   spaces between them; the buttons set their own. */
	.langs { list-style:none; padding:0; margin:0 -4px; text-align:center; text-wrap:balance; font-size:0; }
	.langs li { display:inline-block; margin:4px; }
	.langs button { display:inline-flex; align-items:baseline; gap:8px; font:17px/1.3 var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:7px 12px; cursor:pointer; }
	.langs button:hover { border-color:var(--ink); }
	.tag { font:500 11px var(--mono); color:var(--dim); }
	dialog { width:min(420px, calc(100vw - 32px)); box-sizing:border-box; padding:24px; border:var(--line) solid var(--rule); background:var(--bg); color:var(--ink); }
	dialog::backdrop { background:rgb(0 0 0 / .65); }
	dialog h2 { margin:0; }
	dialog .dim { margin:4px 0 0; }
	.actions { display:flex; flex-wrap:wrap; gap:10px; margin:20px 0 16px; }
</style>
