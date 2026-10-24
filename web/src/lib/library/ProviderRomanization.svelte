<script lang="ts">
 import { useConvexClient } from 'convex-svelte';
 import { api } from '../console-temp-api'; // TEMPORARY (task 1): rewritten in task 3
 import type { Id } from '../../../convex/_generated/dataModel';
 import { isLatinReading, type LocalizedText } from './metadata';
 let { consoleKey, entryId, title, aliases }: { consoleKey: string; entryId: Id<'entries'>; title: LocalizedText; aliases: LocalizedText[] } = $props();
 const client = useConvexClient();
 const options = $derived(aliases.filter(a => isLatinReading(a.text)));
 let choice = $state(''), busy = $state(false), error = $state(''), saved = $state(false);
 $effect(() => {
  const reading = title.romanizations?.find(r => r.aliasLanguage);
  choice = reading ? JSON.stringify([reading.aliasLanguage, reading.text]) : '';
 });
 async function save() {
  busy = true; error = ''; saved = false;
  const alias = options.find(a => JSON.stringify([a.language, a.text]) === choice);
  try {
   await client.mutation(api.library.setRomanization, { entryId, language: title.language, title: title.text, ...(alias ? { alias: { language: alias.language, text: alias.text } } : {}) });
   saved = true;
  } catch (e) { error = e instanceof Error ? e.message : 'Romanized title could not be saved.'; }
  finally { busy = false; }
 }
</script>
{#if options.length}
 <details class="small">
  <summary>Choose a romanized title from provider aliases</summary>
  <p>Confirm that the alias is a romanization of <strong>{title.text}</strong>. This choice applies to every edition of the work.</p>
  <label>Romanization of {title.text}
   <select bind:value={choice} disabled={busy} onchange={() => { saved = false; }}>
    <option value="">Use the provider’s designated reading, if available</option>
    {#each options as alias}<option value={JSON.stringify([alias.language, alias.text])}>{alias.text} ({alias.language})</option>{/each}
   </select>
  </label>
  <button class="btn alt small" type="button" onclick={save} disabled={busy}>{busy ? 'Saving…' : 'Save romanized title'}</button>
  {#if saved}<p role="status">Romanized title saved.</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
 </details>
{/if}
<style>
 details { margin:16px 0; } summary { cursor:pointer; } label { display:grid; gap:6px; margin:12px 0; }
 select { max-width:100%; font:inherit; color:var(--ink); background:var(--bg); border:var(--line) solid var(--rule); padding:6px; }
</style>
