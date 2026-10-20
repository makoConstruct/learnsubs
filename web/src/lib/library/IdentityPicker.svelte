<script lang="ts">
 import { onDestroy, untrack } from 'svelte';
 import { useConvexClient, useQuery } from 'convex-svelte';
 import { ConvexError } from 'convex/values';
 import { api } from '../../../convex/_generated/api';
 import type { Id } from '../../../convex/_generated/dataModel';
 import { createRequestGate } from './library';
 import { displayTitles, entityLabel, rankCandidates, type IdentityDraft, type WorkMetadata } from './metadata';
 let { initialTitle, alternateTitles = [], initialKind = 'series', initialYear, initialSeasonNumber, initialEpisodeNumber, initialExistingId, durationSeconds, searchLanguage, locale = 'en', onselect }: {
  initialTitle: string; alternateTitles?: string[]; initialKind?: 'movie' | 'series' | 'other'; initialYear?: number; initialSeasonNumber?: number; initialEpisodeNumber?: number;
  durationSeconds?: number; searchLanguage?: string; locale?: string; initialExistingId?: Id<'works'>;
  onselect: (selection: { draft: IdentityDraft; title: string; workId?: Id<'works'> } | null) => void;
 } = $props();
 const client = useConvexClient(), gate = createRequestGate();
 type Candidate = WorkMetadata & { existingId?: Id<'works'> };
 let title = $state(''), language = $state(''), kind = $state<'movie' | 'series' | 'other'>('series'), explicitKind = $state(false);
 let languageDialog: HTMLDialogElement;
 let filterLanguage = $state(false), draftLanguage = $state(''), languageError = $state('');
 function openLanguage() { filterLanguage = !!language; draftLanguage = language || searchLanguage || locale; languageError = ''; languageDialog.showModal(); }
 function applyLanguage() {
  const next = filterLanguage ? draftLanguage.trim().toLowerCase() : '';
  if (filterLanguage && !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(next)) { languageError = 'Enter a language code such as ja, en or fr.'; return; }
  if (next !== language) { language = next; edit(); if (title.trim()) search(); }
  languageDialog.close();
 }
 let year = $state<number | undefined>(), seasonNumber = $state<number | undefined>(), episodeNumber = $state<number | undefined>();
 let chosen = $state<Candidate | null>(null), existingId = $state<Id<'works'> | undefined>(), existingTitle = $state('');
 let manual = $state(false), busy = $state(false), error = $state(''), consumed = $state(''), searchedTitle = $state('');
 let lookupIds = $state<Id<'metadataLookups'>[]>([]);
 const lookupKey = $derived(lookupIds.join());
 const result = useQuery(api.metadata.results, () => lookupIds.length ? { ids: lookupIds } : 'skip');
 // The file's other titles (its metadata tags) are searched too, until the visitor types a title of their own.
 const searchTitles = $derived(title.trim() === initialTitle.trim() ? [title, ...alternateTitles].map(t => t.trim()).filter((t, i, all) => t && t.length <= 200 && all.findIndex(o => o.toLowerCase() === t.toLowerCase()) === i).slice(0, 6) : [title.trim()]);
 const suggestions = useQuery(api.identity.suggest, () => title.trim() ? { title: title.trim(), kind } : 'skip');
 const playable = useQuery(api.identity.playable, () => existingId ? { rootId: existingId, ...(kind === 'series' ? { seasonNumber, episodeNumber } : {}) } : 'skip');
 const ranked = $derived(rankCandidates((result.data?.candidates ?? []).filter(c => c.kind !== 'unknown'), { title, alternateTitles: searchTitles.slice(1), year, durationSeconds, episodic: initialEpisodeNumber !== undefined, ...(explicitKind ? { kind } : {}) }));
 const valid = $derived(!!title.trim() && title.trim().length <= 200 && (kind !== 'series' || Number.isSafeInteger(seasonNumber) && seasonNumber! >= 0 && Number.isSafeInteger(episodeNumber) && episodeNumber! >= 1));
 const selectedTitle = $derived(chosen ? displayTitles(chosen, locale).title : existingTitle || title.trim());
 const ready = $derived(valid && !!(chosen || existingId || manual));
 const searching = $derived(busy || result.data?.status === 'pending');
 const searched = $derived(result.data?.status === 'done' && !chosen && !existingId && !manual);
 function invalidate() { gate.invalidate(); chosen = null; existingId = undefined; existingTitle = ''; manual = false; lookupIds = []; consumed = ''; searchedTitle = ''; busy = false; error = ''; onselect(null); }
 function edit() { invalidate(); }
 /** Kind and year only re-rank the results already found, so the automatic choice is made again from them. */
 function rerank() { chosen = null; existingId = undefined; existingTitle = ''; manual = false; consumed = ''; error = ''; onselect(null); }
 $effect(() => {
  const hints = { title: initialTitle, kind: initialKind, year: initialYear, season: initialSeasonNumber, episode: initialEpisodeNumber, existingId: initialExistingId };
  untrack(() => { title = hints.title; kind = hints.kind; year = hints.year; seasonNumber = hints.season; episodeNumber = hints.episode; language = ''; explicitKind = false; edit(); if (hints.existingId) { existingId = hints.existingId; existingTitle = hints.title; } else if (hints.title.trim()) search(); });
 });
 function search() {
  if (searching) return;
  const query = title.trim(), titles = searchTitles, lang = language.trim(), display = locale;
  invalidate();
  if (!query || query.length > 200 || lang && !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(lang)) { error = 'Enter a title and valid search language code.'; return; }
  searchedTitle = query; busy = true;
  void gate.run(() => Promise.all(titles.map(t => client.mutation(api.metadata.request, { title: t, ...(lang ? { language: lang } : {}), locale: display }))), ids => { lookupIds = ids; }, e => {
    error = e instanceof ConvexError && typeof e.data === 'string' ? e.data : e instanceof Error ? e.message : 'Metadata lookup failed.';
  }, () => { busy = false; });
 }
 function select(candidate: Candidate) {
  if (candidate.kind === 'unknown') return;
  gate.invalidate(); manual = false; chosen = candidate; existingId = candidate.existingId; existingTitle = ''; kind = candidate.kind; error = '';
 }
 $effect(() => {
  if (lookupKey && result.data?.status === 'done' && consumed !== lookupKey) {
   consumed = lookupKey;
   const id = ranked.suggested;
   untrack(() => { if (!manual && id) { const candidate = result.data?.candidates.find(c => c.qid === id); if (candidate) select(candidate); } });
  }
 });
 $effect(() => {
  const draft: IdentityDraft = { title: selectedTitle, kind, ...(chosen?.qid ? { qid: chosen.qid } : {}), ...(existingId ? { existingId } : {}), ...(manual ? { unverified: true } : {}), ...(kind === 'series' ? { seasonNumber, episodeNumber } : {}) };
  const selection = ready ? { draft, title: kind === 'series' ? `${selectedTitle} · S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}` : selectedTitle, ...(playable.data ? { workId: playable.data } : {}) } : null;
  untrack(() => onselect(selection));
 });
 function useExisting(id: Id<'works'>, name: string) { invalidate(); existingId = id; existingTitle = name; }
 function useManual() { invalidate(); manual = true; }
 // Leaving the title searches, but a press on a control in the picker finishes first: the search would move the
 // control from under the pointer, and the control may make the search moot (Continue without a match).
 let pressing = false, blurred = false;
 function leaveTitle() { if (pressing) blurred = true; else searchIfChanged(); }
 function release() { if (!pressing) return; pressing = false; if (blurred) { blurred = false; setTimeout(searchIfChanged); } }
 function searchIfChanged() { if (title.trim() && title.trim() !== searchedTitle && !searching && !chosen && !existingId && !manual) search(); }
 onDestroy(() => gate.invalidate());
</script>

<svelte:window onpointerup={release} onpointercancel={release} />
<!-- svelte-ignore a11y_no_static_element_interactions (only observes presses on the controls inside) -->
<div class="identity measure" onpointerdown={() => { pressing = true; }}>
 <h3>Identify the video</h3>
 <p class="small dim">Choose an existing library title, or search Wikidata for a film, series or other video.</p>
 <div class="actions small">
  <label><input type="radio" name="identity-kind" checked={kind === 'movie'} onchange={() => { kind = 'movie'; explicitKind = true; rerank(); }} /> Film</label>
  <label><input type="radio" name="identity-kind" checked={kind === 'series'} onchange={() => { kind = 'series'; explicitKind = true; rerank(); }} /> TV / anime episode</label>
  <label><input type="radio" name="identity-kind" checked={kind === 'other'} onchange={() => { kind = 'other'; explicitKind = true; rerank(); }} /> Other video</label>
 </div>
 <label class="field small" class:required={!title.trim()}>{kind === 'movie' ? 'Film title' : kind === 'series' ? 'Series title' : 'Video title'}<input type="text" maxlength="200" required aria-invalid={!title.trim()} bind:value={title} oninput={edit} onblur={leaveTitle} onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); search(); } }} /></label>
 {#if !title.trim()}<p class="caution small"><i aria-hidden="true">!</i> {initialTitle.trim() ? 'Enter the title.' : 'No title could be read from the file. Enter it, then press Enter to search Wikidata.'}</p>{/if}
 <div class="actions">
  <button class="linkbtn small" type="button" onclick={openLanguage}>Language: {language || 'All languages'}</button>
  <label class="field small">Year (optional) <input type="number" min="1" step="1" bind:value={year} oninput={rerank} /></label>
 </div>
 <button class="btn small" type="button" onclick={search} disabled={!title.trim() || searching}>{searching ? 'Searching Wikidata…' : 'Search Wikidata'}</button>
 {#if durationSeconds}<p class="small dim">Video runtime: {(durationSeconds / 60).toFixed(1)} min</p>{/if}
 {#if kind === 'series'}
  <div class="actions">
   <label class="field small">Season <input type="number" min="0" step="1" bind:value={seasonNumber} /></label>
   <label class="field small">Episode <input type="number" min="1" step="1" bind:value={episodeNumber} /></label>
  </div>
  <p class="small dim">Fill missing numbers explicitly. Season 0 is for specials; absolute episode numbers are not converted automatically.</p>
 {/if}
 {#if suggestions.data?.length}
  <p class="small dim">Library matches:</p>
  <ul class="candidates">{#each suggestions.data as suggestion (suggestion.id)}<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (the button inside is the keyboard control) -->
  <li class:selected={existingId === suggestion.id} onclick={(e) => { if (!(e.target as Element).closest('a')) useExisting(suggestion.id, suggestion.title); }}>
   <button class="linkbtn" type="button" aria-pressed={existingId === suggestion.id}>{suggestion.title} — {existingId === suggestion.id ? 'selected' : 'use existing'}</button>
   {#if suggestion.metadata}{@const names = displayTitles(suggestion.metadata, locale)}{#if names.romanized}<div class="small">{names.romanized}</div>{/if}{#if names.localized}<div class="small dim">{names.localized}</div>{/if}<span class="small dim">{suggestion.metadata.years.join(', ')}</span>{/if}
   {#each suggestion.examples ?? [] as example (example.no)}<div class="small dim">#{example.no} · {example.edition}</div>{/each}
   <a class="small" href={`/library/${suggestion.id}`} target="_blank" rel="noopener">View versions</a>
  </li>{/each}</ul>
 {/if}
 <div aria-live="polite">
  {#if error || result.data?.error}<p class="error small" role="alert">{error || result.data?.error}</p><button class="linkbtn" type="button" onclick={search}>Retry Wikidata search</button>
  {:else if searching}<p class="searching" role="status"><i aria-hidden="true"></i> Searching Wikidata for “{searchTitles.join('”, “')}”…</p>
  {:else if searched && ranked.candidates.length}<div class="notice ask" role="alert"><strong>Is it one of these?</strong> <span class="small dim">Wikidata results for “{searchTitles.join('”, “')}”. Click the right one.</span></div>
  {:else if searched}<div class="notice ask" role="alert"><strong>Wikidata found nothing for “{searchTitles.join('”, “')}”.</strong> <span class="small dim">Try another spelling or the original-language title, or continue without a match.</span>
   <div class="actions"><button class="btn alt small" type="button" onclick={useManual}>Continue without a match</button></div></div>
  {:else if !chosen && !existingId && !manual && !lookupIds.length}<p class="small dim">Wikidata has not been searched. Library matches update as you type.</p>{/if}
  {#if ranked.candidates.length && !manual}
   <ul class="candidates">{#each ranked.candidates as candidate (candidate.metadata.qid)}
    {@const m = candidate.metadata}{@const names = displayTitles(m, locale)}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (the button inside is the keyboard control) -->
    <li class:selected={chosen?.qid === m.qid} class:pickable={m.kind !== 'unknown'} onclick={(e) => { if (!(e.target as Element).closest('a')) select(result.data!.candidates.find(c => c.qid === m.qid)!); }}>
     <strong>{names.title}</strong>
     {#if names.romanized}<div>{names.romanized}</div>{/if}
     {#if names.localized}<div class="small dim">{names.localized}</div>{/if}
     <p class="small dim">{m.kind === 'movie' ? 'Film' : m.kind === 'series' ? 'Series' : 'Other video'}{m.animated ? ' · Animation' : ''} · {m.years.join(', ') || 'Year unknown'}{m.countries.length ? ` · ${m.countries.map(c => entityLabel(c, locale)).join(', ')}` : ''}{m.runtimes.some(r => r.seconds) ? ` · ${m.runtimes.filter(r => r.seconds).map(r => `${Math.round(r.seconds! / 60)} min`).join(' / ')}` : ''}</p>
     <p class="small">{m.descriptions.find(d => d.language === locale)?.text ?? m.descriptions[0]?.text ?? ''}{m.creators.length ? ` · ${m.creators.map(c => entityLabel(c, locale)).join(', ')}` : ''}</p>
     <p class="small dim">{candidate.reasons.join(' · ')}{candidate.warnings.length ? ` · ${candidate.warnings.join(' · ')}` : ''}</p>
     <div class="actions"><button class="linkbtn" type="button" disabled={m.kind === 'unknown'} aria-pressed={chosen?.qid === m.qid}>Choose {names.title}</button><a class="small" href={`https://www.wikidata.org/wiki/${m.qid}`} target="_blank" rel="noopener">Wikidata</a></div>
    </li>
   {/each}</ul>
   {#if searched}<button class="btn alt small" type="button" onclick={useManual}>No, it’s none of those</button>{/if}
  {/if}
  {#if existingId || chosen}
   <p><strong>{existingId ? `Using existing library ${kind === 'series' ? 'series' : kind === 'other' ? 'video' : 'film'}:` : 'Wikidata match selected:'}</strong> {selectedTitle}</p>
   {#if !valid}<p class="small dim">Enter the missing title or episode details to continue.</p>{/if}
  {/if}
  {#if ready}<p role="status"><strong>Ready to create:</strong> {selectedTitle}{kind === 'series' ? ` · S${seasonNumber}E${episodeNumber}` : ''}{#if manual}<span class="small dim"> · <span>Unverified identity</span></span>{/if}</p>{:else if manual}<p class="small dim">Unverified identity — fill in the missing title or episode details.</p>{/if}
 </div>
 {#if existingId || chosen || manual}<button class="linkbtn small" type="button" onclick={() => { rerank(); consumed = lookupKey; }}>Change selection</button>
 {:else if !searched}<button class="btn alt small" type="button" onclick={useManual}>Continue without a match</button><p class="small dim">This saves a new, unverified identity using the title you entered.</p>{/if}
</div>
<dialog bind:this={languageDialog} aria-label="Search language">
 <h3>Search language</h3>
 <p class="small dim">Off searches titles and aliases in all languages. This filters the title language, not the video's spoken language.</p>
 <label class="small"><input type="checkbox" bind:checked={filterLanguage} /> Filter title language</label>
 <label class="field small">Language code <input type="text" maxlength="20" bind:value={draftLanguage} disabled={!filterLanguage} placeholder="ja, en, fr, zh…" /></label>
 {#if languageError}<p class="error small" role="alert">{languageError}</p>{/if}
 <div class="actions"><button class="btn small" type="button" onclick={applyLanguage}>Apply</button><button class="linkbtn small" type="button" onclick={() => languageDialog.close()}>Cancel</button></div>
</dialog>
<style>
 dialog { width:min(420px, calc(100vw - 32px)); box-sizing:border-box; padding:24px; border:var(--line, 1px) solid var(--rule, currentColor); background:var(--bg, white); color:var(--ink, black); }
 dialog::backdrop { background:rgb(0 0 0 / .65); }
 .identity { margin-bottom:24px; } .field { display:grid; gap:4px; margin:12px 0; }
 input[type=text],input[type=number] { font:inherit; color:var(--ink); background:var(--bg); padding:6px 8px; border:var(--line) solid var(--rule); max-width:100%; }
 input[type=number] { width:8em; } .candidates { list-style:none; padding:0; margin:16px 0; display:grid; gap:12px; }
 .candidates li { overflow-wrap:anywhere; border:var(--line) solid var(--rule); padding:12px; } .candidates li.selected { border-color:var(--ink); }
 .candidates p { margin:6px 0; } .linkbtn[aria-pressed=true] { font-weight:600; }
 .candidates li:has(> .linkbtn), .candidates li.pickable { cursor:pointer; } .candidates li.pickable:hover, .candidates li:has(> .linkbtn):hover { border-color:var(--ink); }
 .required input { border-color:var(--caution); outline:1px solid var(--caution); }
 .caution { color:var(--dim); } .caution i { display:inline-grid; place-items:center; width:1.35em; height:1.35em; margin-right:4px; border-radius:50%; background:var(--caution); color:#fff; font:700 .85em/1 var(--sans); font-style:normal; }
 .searching { margin:16px 0; padding:10px 14px; border:var(--line) solid var(--caution); border-left-width:4px; color:var(--ink); font-weight:500; }
 .searching i { display:inline-block; width:.6em; height:.6em; margin-right:6px; border-radius:50%; background:var(--caution); animation:pulse 1s ease-in-out infinite alternate; }
 @keyframes pulse { from { opacity:1; } to { opacity:.25; } }
 @media (prefers-reduced-motion: reduce) { .searching i { animation:none; } }
 .ask { margin:16px 0; } .ask .actions { margin-top:8px; }
</style>
