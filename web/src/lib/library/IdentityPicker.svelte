<script lang="ts">
 import { onDestroy, untrack } from 'svelte';
 import { useConvexClient, useQuery } from 'convex-svelte';
 import { ConvexError } from 'convex/values';
 import { api } from '../../../convex/_generated/api';
 import type { Id } from '../../../convex/_generated/dataModel';
 import { createRequestGate } from './library';
 import { displayTitles, entityLabel, rankCandidates, type IdentityDraft, type WorkMetadata } from './metadata';
 let { initialTitle, initialKind = 'movie', initialYear, initialSeasonNumber, initialEpisodeNumber, durationSeconds, searchLanguage = 'en', locale = 'en', onselect }: {
  initialTitle: string; initialKind?: 'movie' | 'series'; initialYear?: number; initialSeasonNumber?: number; initialEpisodeNumber?: number;
  durationSeconds?: number; searchLanguage?: string; locale?: string;
  onselect: (selection: { draft: IdentityDraft; title: string; workId?: Id<'works'> } | null) => void;
 } = $props();
 const client = useConvexClient(), gate = createRequestGate();
 type Candidate = WorkMetadata & { existingId?: Id<'works'> };
 let title = $state(''), language = $state('en'), kind = $state<'movie' | 'series'>('movie'), explicitKind = $state(false);
 let year = $state<number | undefined>(), seasonNumber = $state<number | undefined>(), episodeNumber = $state<number | undefined>();
 let chosen = $state<Candidate | null>(null), existingId = $state<Id<'works'> | undefined>(), existingTitle = $state('');
 let manual = $state(false), busy = $state(false), error = $state(''), revision = $state(0), consumed = $state('');
 let lookupId = $state<Id<'metadataLookups'> | undefined>();
 const result = useQuery(api.metadata.result, () => lookupId ? { id: lookupId } : 'skip');
 const suggestions = useQuery(api.identity.suggest, () => title.trim() ? { title: title.trim(), kind } : 'skip');
 const playable = useQuery(api.identity.playable, () => existingId ? { rootId: existingId, ...(kind === 'series' ? { seasonNumber, episodeNumber } : {}) } : 'skip');
 const ranked = $derived(rankCandidates(result.data?.candidates ?? [], { title, year, durationSeconds, episodic: initialEpisodeNumber !== undefined, ...(explicitKind ? { kind } : {}) }));
 const valid = $derived(!!title.trim() && title.trim().length <= 200 && (kind === 'movie' || Number.isSafeInteger(seasonNumber) && seasonNumber! >= 0 && Number.isSafeInteger(episodeNumber) && episodeNumber! >= 1));
 const selectedTitle = $derived(chosen ? displayTitles(chosen, locale).title : existingTitle || title.trim());
 const ready = $derived(valid && !!(chosen || existingId || manual));
 function invalidate() { gate.invalidate(); chosen = null; existingId = undefined; existingTitle = ''; manual = false; lookupId = undefined; consumed = ''; busy = false; error = ''; onselect(null); }
 function edit() { invalidate(); revision++; }
 $effect(() => {
  const hints = { title: initialTitle, kind: initialKind, year: initialYear, season: initialSeasonNumber, episode: initialEpisodeNumber, language: searchLanguage };
  untrack(() => { title = hints.title; kind = hints.kind; year = hints.year; seasonNumber = hints.season; episodeNumber = hints.episode; language = hints.language; explicitKind = false; edit(); });
 });
 $effect(() => {
  const query = title.trim(), lang = language.trim(), display = locale, changed = revision;
  untrack(() => { invalidate(); });
  if (!query || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(lang)) return;
  const timer = setTimeout(() => {
   if (untrack(() => manual || chosen || existingId)) return;
   busy = true;
   void gate.run(() => client.mutation(api.metadata.request, { title: query, language: lang, locale: display }), id => { lookupId = id; }, e => {
    error = e instanceof ConvexError && typeof e.data === 'string' ? e.data : e instanceof Error ? e.message : 'Metadata lookup failed.';
   }, () => { busy = false; });
  }, 450);
  return () => { clearTimeout(timer); gate.invalidate(); };
 });
 function select(candidate: Candidate) {
  if (candidate.kind === 'unknown') return;
  gate.invalidate(); manual = false; chosen = candidate; existingId = candidate.existingId; existingTitle = ''; kind = candidate.kind; error = '';
 }
 $effect(() => {
  if (lookupId && result.data?.status === 'done' && consumed !== lookupId) {
   consumed = lookupId;
   const id = ranked.suggested;
   untrack(() => { if (!manual && id) { const candidate = result.data?.candidates.find(c => c.qid === id); if (candidate) select(candidate); } });
  }
 });
 $effect(() => {
  const draft: IdentityDraft = { title: selectedTitle, kind, ...(chosen?.qid ? { qid: chosen.qid } : {}), ...(existingId ? { existingId } : {}), ...(manual ? { unverified: true } : {}), ...(kind === 'series' ? { seasonNumber, episodeNumber } : {}) };
  const selection = ready ? { draft, title: kind === 'series' ? `${selectedTitle} · S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}` : selectedTitle, ...(playable.data ? { workId: playable.data } : {}) } : null;
  untrack(() => onselect(selection));
 });
 function useManual() { gate.invalidate(); lookupId = undefined; chosen = null; existingId = undefined; existingTitle = ''; busy = false; error = ''; manual = true; }
 onDestroy(() => gate.invalidate());
</script>

<div class="identity measure">
 <h3>Identify the film or episode</h3>
 <p class="small dim">Review the match before creating. Search another title or paste a Wikidata link if needed.</p>
 <div class="actions small">
  <label><input type="radio" name="identity-kind" checked={kind === 'movie'} onchange={() => { kind = 'movie'; explicitKind = true; edit(); }} /> Film</label>
  <label><input type="radio" name="identity-kind" checked={kind === 'series'} onchange={() => { kind = 'series'; explicitKind = true; edit(); }} /> TV / anime episode</label>
 </div>
 <label class="field small">{kind === 'movie' ? 'Film title' : 'Series title'}<input type="text" maxlength="200" bind:value={title} oninput={edit} /></label>
 <div class="actions">
  <label class="field small">Search language <input class="short" type="text" maxlength="20" bind:value={language} placeholder="ja, fr, en…" oninput={edit} /></label>
  <label class="field small">Year (optional) <input type="number" min="1" step="1" bind:value={year} oninput={edit} /></label>
 </div>
 {#if durationSeconds}<p class="small dim">Video runtime: {(durationSeconds / 60).toFixed(1)} min</p>{/if}
 {#if kind === 'series'}
  <div class="actions">
   <label class="field small">Season <input type="number" min="0" step="1" bind:value={seasonNumber} /></label>
   <label class="field small">Episode <input type="number" min="1" step="1" bind:value={episodeNumber} /></label>
  </div>
  <p class="small dim">Fill missing numbers explicitly. Season 0 is for specials; absolute episode numbers are not converted automatically.</p>
 {/if}
 {#if suggestions.data?.length}
  <p class="small dim">Already in the library:</p>
  <ul class="candidates">{#each suggestions.data as suggestion (suggestion.id)}<li>
   <button class="linkbtn" type="button" onclick={() => { gate.invalidate(); chosen = null; manual = false; lookupId = undefined; existingId = suggestion.id; existingTitle = suggestion.title; }}>{suggestion.title} — use existing</button>
   {#if suggestion.metadata}{@const names = displayTitles(suggestion.metadata, locale)}{#if names.romanized}<div class="small">{names.romanized}</div>{/if}<span class="small dim"> · {suggestion.metadata.years.join(', ')}</span>{/if}
   {#each suggestion.examples ?? [] as example (example.no)}<div class="small dim">#{example.no} · {example.edition}</div>{/each}
   <a class="small" href={`/library/${suggestion.id}`} target="_blank" rel="noopener">View versions</a>
  </li>{/each}</ul>
 {/if}
 <div aria-live="polite">
  {#if error || result.data?.error}<p class="error small" role="alert">{error || result.data?.error}</p><button class="linkbtn" type="button" onclick={edit}>Retry lookup</button>
  {:else if busy || result.data?.status === 'pending'}<p class="small dim" role="status">Looking up metadata… You can continue unverified.</p>
  {:else if result.data?.status === 'done' && !ranked.candidates.length}<p class="small dim">No matching screen works found.</p>{/if}
  {#if ranked.candidates.length && !manual}
   <ul class="candidates">{#each ranked.candidates as candidate (candidate.metadata.qid)}
    {@const m = candidate.metadata}{@const names = displayTitles(m, locale)}
    <li class:selected={chosen?.qid === m.qid}>
     <strong>{names.title}</strong>
     {#if names.romanized}<div>{names.romanized}</div>{/if}
     {#if names.localized}<div class="small dim">{names.localized}</div>{/if}
     <p class="small dim">{m.kind === 'movie' ? 'Film' : m.kind === 'series' ? 'Series' : 'Unverified type'}{m.animated ? ' · Animation' : ''} · {m.years.join(', ') || 'Year unknown'}{m.countries.length ? ` · ${m.countries.map(c => entityLabel(c, locale)).join(', ')}` : ''}{m.runtimes.some(r => r.seconds) ? ` · ${m.runtimes.filter(r => r.seconds).map(r => `${Math.round(r.seconds! / 60)} min`).join(' / ')}` : ''}</p>
     <p class="small">{m.descriptions.find(d => d.language === locale)?.text ?? m.descriptions[0]?.text ?? ''}{m.creators.length ? ` · ${m.creators.map(c => entityLabel(c, locale)).join(', ')}` : ''}</p>
     <p class="small dim">{candidate.reasons.join(' · ')}{candidate.warnings.length ? ` · ${candidate.warnings.join(' · ')}` : ''}</p>
     <div class="actions"><button class="linkbtn" type="button" disabled={m.kind === 'unknown'} aria-pressed={chosen?.qid === m.qid} onclick={() => select(result.data!.candidates.find(c => c.qid === m.qid)!)}>Choose {names.title}</button><a class="small" href={`https://www.wikidata.org/wiki/${m.qid}`} target="_blank" rel="noopener">Wikidata</a></div>
    </li>
   {/each}</ul>
  {/if}
  {#if ready}<p role="status"><strong>Ready to create:</strong> {selectedTitle}{kind === 'series' ? ` · S${seasonNumber}E${episodeNumber}` : ''}{#if manual}<span class="small dim"> · Unverified identity</span>{/if}</p><p class="small dim">Creating the learnsub confirms this identity.</p>{:else if manual}<p class="small dim">Unverified identity — fill in the missing title or episode details.</p>{/if}
 </div>
 <button class="btn alt small" type="button" onclick={useManual}>Create unverified</button>
</div>
<style>
 .identity { margin-bottom:24px; } .field { display:grid; gap:4px; margin:12px 0; }
 input[type=text],input[type=number] { font:inherit; color:var(--ink); background:var(--bg); padding:6px 8px; border:var(--line) solid var(--rule); max-width:100%; }
 input[type=number],input.short { width:8em; } .candidates { list-style:none; padding:0; margin:16px 0; display:grid; gap:12px; }
 .candidates li { overflow-wrap:anywhere; border:var(--line) solid var(--rule); padding:12px; } .candidates li.selected { border-color:var(--ink); }
 .candidates p { margin:6px 0; } .linkbtn[aria-pressed=true] { font-weight:600; }
</style>
