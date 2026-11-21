<script lang="ts" module>
	export type Person = { name: string; hue: number; angle: number; sat: number; shift: number; info: string };
</script>

<script lang="ts">
	import Disc from './cowatch/Disc.svelte';
	import { linkify } from './linkify';
	import { t } from './i18n/index.svelte';

	// Someone as they set themselves out (cowatch/look.ts): their mark, name and bio, its web addresses links. Opened by
	// `show`, just under what was clicked (kept within the screen's width), as SpokenLanguages.svelte's choice is; a click
	// outside it closes it. `action`: a button for what the viewer can do about it, which closes it.
	let dialog: HTMLDialogElement;
	let person = $state<Person | null>(null), act = $state<{ label: string; run: () => void } | null>(null);
	let under: HTMLElement | null = null;
	export function show(p: Person, from: HTMLElement, action?: { label: string; run: () => void }) {
		person = p; act = action ?? null; under = from; place(); dialog.showModal(); place();
	}
	function place() {
		if (!under) return;
		const r = under.getBoundingClientRect(), w = dialog.offsetWidth || Math.min(360, innerWidth - 32);
		dialog.style.top = `${r.bottom + scrollY + 4}px`;
		dialog.style.left = `${Math.max(16, Math.min(r.left, innerWidth - w - 16)) + scrollX}px`;
	}
	function outside(e: MouseEvent) {
		const r = dialog.getBoundingClientRect();
		if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
	}
</script>

<svelte:window onresize={place} />
<dialog bind:this={dialog} aria-label={person?.name} onclose={() => { person = null; act = null; under = null; }} onclick={outside} onkeydown={(e) => e.stopPropagation()}>
	{#if person}
		<p class="who"><Disc hue={person.hue} angle={person.angle} sat={person.sat} shift={person.shift} /><b>{person.name}</b></p>
		{#if person.info}
			<p class="info">{#each linkify(person.info) as part, i (i)}{#if part.href}<a href={part.href} target="_blank" rel="nofollow ugc noopener noreferrer">{part.text}</a>{:else}{part.text}{/if}{/each}</p>
		{/if}
		<p class="buttons">{#if act}{@const { run } = act}<button class="btn small alt" type="button" onclick={() => { run(); dialog.close(); }}>{act.label}</button>{/if}<button class="linkbtn small" type="button" onclick={() => dialog.close()}>{t('site.langs.close')}</button></p>
	{/if}
</dialog>

<style>
	dialog { position: absolute; margin: 0; max-width: none; width: min(360px, calc(100vw - 32px)); box-sizing: border-box; padding: 18px 20px; border: 0;
		background: var(--bg); color: var(--ink); box-shadow: 0 8px 28px rgb(0 0 0 / .18); }
	dialog::backdrop { background: none; }
	.who :global(.disc) { width: var(--mark-card-size); height: var(--mark-card-size); }
	.who { display: flex; align-items: center; gap: 10px; margin: 0; font-size: 17px; overflow-wrap: anywhere; }
	.info { margin: 12px 0 0; white-space: pre-line; overflow-wrap: anywhere; }
	.buttons { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 14px 0 0; }
</style>
