<script lang="ts">
 import { onDestroy, untrack } from 'svelte';
 import { useConvexClient, useQuery } from 'convex-svelte';
 import { t } from '../i18n/index.svelte';
 import { errorText, storedErrorText } from '../errors';
 import { api } from '../../../convex/_generated/api';
 import type { Id } from '../../../convex/_generated/dataModel';
 import { createRequestGate } from './library';
 import OtherTitles from './OtherTitles.svelte';
 import { displayTitles, entityLabel, rankCandidates, type IdentityDraft, type WorkMetadata } from './metadata';
 import ReportButton from '../report/ReportButton.svelte';
 import { provide, watchErrors } from '../report/context.svelte';
 let { initialTitle, alternateTitles = [], initialKind = 'series', initialYear, initialSeasonNumber, initialEpisodeNumber, initialExistingId, attention = false, missing = $bindable(null), durationSeconds, searchLanguage, locale = 'en', onselect }: {
  initialTitle: string; alternateTitles?: string[]; initialKind?: 'movie' | 'series' | 'other'; initialYear?: number; initialSeasonNumber?: number; initialEpisodeNumber?: number;
  durationSeconds?: number; searchLanguage?: string; locale?: string; initialExistingId?: Id<'works'>;
  /** Something was attempted that needs an identity: mark what is still missing for one. */ attention?: boolean;
  /** What the identity still lacks: details to fill in, or a match (or Continue without a match) to choose. */ missing?: 'details' | 'choice' | null;
  onselect: (selection: { draft: IdentityDraft; title: string; workId?: Id<'works'>; metadata?: Pick<WorkMetadata, 'titles' | 'countries' | 'originalLanguages'> } | null) => void;
 } = $props();
 const client = useConvexClient(), gate = createRequestGate();
 type Candidate = WorkMetadata & { existingId?: Id<'works'> };
 let title = $state(''), language = $state(''), kind = $state<'movie' | 'series' | 'other'>('series'), explicitKind = $state(false);
 let languageDialog: HTMLDialogElement;
 let filterLanguage = $state(false), draftLanguage = $state(''), languageError = $state('');
 function openLanguage() { filterLanguage = !!language; draftLanguage = language || searchLanguage || locale; languageError = ''; languageDialog.showModal(); }
 function applyLanguage() {
  const next = filterLanguage ? draftLanguage.trim().toLowerCase() : '';
  if (filterLanguage && !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(next)) { languageError = t('site.picker.langCode'); return; }
  if (next !== language) { language = next; edit(); if (title.trim()) search(); }
  languageDialog.close();
 }
 let year = $state<number | undefined>(), seasonNumber = $state<number | undefined>(), episodeNumber = $state<number | undefined>();
 let chosen = $state<Candidate | null>(null), existingId = $state<Id<'works'> | undefined>(), existingTitle = $state('');
 let manual = $state(false), busy = $state(false), error = $state(''), consumed = $state(''), searchedTitle = $state('');
 let lookupIds = $state<Id<'metadataLookups'>[]>([]);
 const lookupKey = $derived(lookupIds.join());
 const result = useQuery(api.metadata.results, () => lookupIds.length ? { ids: lookupIds, display: locale } : 'skip');
 // The file's other titles (its metadata tags) are searched too, until the visitor types a title of their own.
 const searchTitles = $derived(title.trim() === initialTitle.trim() ? [title, ...alternateTitles].map(t => t.trim()).filter((t, i, all) => t && t.length <= 200 && all.findIndex(o => o.toLowerCase() === t.toLowerCase()) === i).slice(0, 6) : [title.trim()]);
 const suggestions = useQuery(api.identity.suggest, () => title.trim() ? { title: title.trim(), kind, display: locale } : 'skip');
 const playable = useQuery(api.identity.playable, () => existingId ? { rootId: existingId, ...(kind === 'series' ? { seasonNumber, episodeNumber } : {}) } : 'skip');
 const ranked = $derived(rankCandidates((result.data?.candidates ?? []).filter(c => c.kind !== 'unknown'), { title, alternateTitles: searchTitles.slice(1), year, durationSeconds, episodic: initialEpisodeNumber !== undefined, ...(explicitKind ? { kind } : {}) }));
 const valid = $derived(!!title.trim() && title.trim().length <= 200 && (kind !== 'series' || Number.isSafeInteger(seasonNumber) && seasonNumber! >= 0 && Number.isSafeInteger(episodeNumber) && episodeNumber! >= 1));
 const selectedTitle = $derived(chosen ? displayTitles(chosen, locale).title : existingTitle || title.trim());
 const selectedMetadata = $derived(chosen ?? suggestions.data?.find((s) => s.id === existingId)?.metadata);
 const ready = $derived(valid && !!(chosen || existingId || manual));
 const titleMissing = $derived(!title.trim() || title.trim().length > 200);
 const seasonMissing = $derived(kind === 'series' && !(Number.isSafeInteger(seasonNumber) && seasonNumber! >= 0));
 const episodeMissing = $derived(kind === 'series' && !(Number.isSafeInteger(episodeNumber) && episodeNumber! >= 1));
 const choiceMissing = $derived(!chosen && !existingId && !manual);
 $effect(() => { missing = !valid ? 'details' : choiceMissing ? 'choice' : null; });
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
  if (!query || query.length > 200 || lang && !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(lang)) { error = t('site.picker.needTitle'); return; }
  searchedTitle = query; busy = true;
  void gate.run(() => Promise.all(titles.map(t => client.mutation(api.metadata.request, { title: t, ...(lang ? { language: lang } : {}), locale: display }))), ids => { lookupIds = ids; }, e => {
    error = errorText(e);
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
  const selection = ready ? { draft, title: kind === 'series' ? `${selectedTitle} · S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}` : selectedTitle, ...(playable.data ? { workId: playable.data } : {}), ...(selectedMetadata ? { metadata: selectedMetadata } : {}) } : null;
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
 // Problem reports: what was searched for and how the results ranked, which exist only here.
 watchErrors('identity', () => [error, result.data?.error]);
 provide('identity', () => ({ data: {
  title, searchTitles, kind, explicitKind, year, seasonNumber, episodeNumber, language, durationSeconds, initialTitle, alternateTitles,
  status: result.data?.status, error: error || result.data?.error, manual, existingId, existingTitle, playable: playable.data,
  chosen: chosen && { qid: chosen.qid, kind: chosen.kind, title: displayTitles(chosen, locale).title, years: chosen.years },
  suggested: ranked.suggested ?? null, suggestions: suggestions.data?.map((s) => ({ id: s.id, title: s.title })),
  ranked: ranked.candidates.slice(0, 8).map((c) => ({ qid: c.metadata.qid, kind: c.metadata.kind, title: displayTitles(c.metadata, locale).title,
   years: c.metadata.years, runtimes: c.metadata.runtimes.map((r) => r.seconds), score: c.score, reasons: c.reasons, warnings: c.warnings }))
 } }));
</script>

<svelte:window onpointerup={release} onpointercancel={release} />
<!-- svelte-ignore a11y_no_static_element_interactions (only observes presses on the controls inside) -->
<div class="identity measure" onpointerdown={() => { pressing = true; }}>
 <h3>{t('site.picker.heading')}</h3>
 <p class="small dim">{t('site.picker.help')}</p>
 <div class="actions small">
  <label><input type="radio" name="identity-kind" checked={kind === 'movie'} onchange={() => { kind = 'movie'; explicitKind = true; rerank(); }} /> {t('site.picker.film')}</label>
  <label><input type="radio" name="identity-kind" checked={kind === 'series'} onchange={() => { kind = 'series'; explicitKind = true; rerank(); }} /> {t('site.picker.episode')}</label>
  <label><input type="radio" name="identity-kind" checked={kind === 'other'} onchange={() => { kind = 'other'; explicitKind = true; rerank(); }} /> {t('site.work.kind.other')}</label>
 </div>
 <label class="field small">{kind === 'movie' ? t('site.picker.titleFilm') : kind === 'series' ? t('site.picker.titleSeries') : t('site.picker.titleVideo')}<input type="text" maxlength="200" required class:needs={titleMissing} aria-invalid={titleMissing} bind:value={title} oninput={edit} onblur={leaveTitle} onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); search(); } }} /></label>
 {#if !title.trim()}<p class="caution small"><i aria-hidden="true">!</i> {initialTitle.trim() ? t('site.picker.enterTitle') : t('site.picker.noTitle')}</p>{/if}
 <div class="actions">
  <button class="linkbtn small" type="button" onclick={openLanguage}>{t('site.picker.language', { language: language || t('site.listings.allLangs') })}</button>
  <label class="field small">{t('site.picker.year')} <input type="number" min="1" step="1" bind:value={year} oninput={rerank} /></label>
 </div>
 <button class="btn small" type="button" onclick={search} disabled={!title.trim() || searching}>{searching ? t('site.picker.searching') : t('site.picker.search')}</button>
 {#if durationSeconds}<p class="small dim">{t('site.picker.runtime', { n: (durationSeconds / 60).toFixed(1) })}</p>{/if}
 {#if kind === 'series'}
  <div class="actions">
   <label class="field small">{t('site.picker.season')} <input type="number" min="0" step="1" bind:value={seasonNumber} class:needs={seasonMissing} aria-invalid={seasonMissing} /></label>
   <label class="field small">{t('site.picker.episodeNo')} <input type="number" min="1" step="1" bind:value={episodeNumber} class:needs={episodeMissing} aria-invalid={episodeMissing} /></label>
  </div>
  <p class="small dim">{t('site.picker.numbers')}</p>
 {/if}
 {#if suggestions.data?.length}
  <p class="small dim">{t('site.picker.matches')}</p>
  <ul class="candidates">{#each suggestions.data as suggestion (suggestion.id)}<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (the button inside is the keyboard control) -->
  <li class:selected={existingId === suggestion.id} onclick={(e) => { if (!(e.target as Element).closest('a')) useExisting(suggestion.id, suggestion.title); }}>
   <button class="linkbtn" type="button" aria-pressed={existingId === suggestion.id}>{t('site.picker.existing', { title: suggestion.title, state: existingId === suggestion.id ? 'selected' : 'use' })}</button>
   {#if suggestion.metadata}{@const names = displayTitles(suggestion.metadata, locale)}{#if names.romanized}<div class="small">{names.romanized}</div>{/if}{#if names.localized}<div class="small dim">{names.localized}</div>{/if}<span class="small dim">{suggestion.metadata.years.join(', ')}</span>{/if}
   {#each suggestion.examples ?? [] as example (example.no)}<div class="small dim">#{example.no} · {t('site.entry.minutes', { n: example.minutes })}</div>{/each}
   <a class="small" href={`/library/${suggestion.id}`} target="_blank" rel="noopener">{t('site.picker.versions')}</a>
  </li>{/each}</ul>
 {/if}
 <div aria-live="polite">
  {#if error || result.data?.error}<p class="error small" role="alert">{error || storedErrorText(result.data?.error ?? '')} <ReportButton category="match" detail={error || result.data?.error} /></p><button class="linkbtn" type="button" onclick={search}>{t('site.picker.retry')}</button>
  {:else if searching}<p class="searching" role="status"><i aria-hidden="true"></i> {t('site.picker.searchingFor', { titles: searchTitles.join('”, “') })}</p>
  {:else if searched && ranked.candidates.length}<div class="notice ask needs" role="alert"><strong>{t('site.picker.oneOf')}</strong> <span class="small dim">{t('site.picker.results', { titles: searchTitles.join('”, “') })}</span></div>
  {:else if searched}<div class="notice ask needs" role="alert"><strong>{t('site.picker.nothing', { titles: searchTitles.join('”, “') })}</strong> <span class="small dim">{t('site.picker.nothingHelp')}</span>
   <div class="actions"><button class="btn alt small" type="button" onclick={useManual}>{t('site.picker.continue')}</button></div></div>
  {:else if !chosen && !existingId && !manual && !lookupIds.length}<p class="small dim">{t('site.picker.notSearched')}</p>{/if}
  {#if ranked.candidates.length && !manual}
   <ul class="candidates">{#each ranked.candidates as candidate (candidate.metadata.qid)}
    {@const m = candidate.metadata}{@const names = displayTitles(m, locale)}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (the button inside is the keyboard control) -->
    <li class:selected={chosen?.qid === m.qid} class:pickable={m.kind !== 'unknown'} onclick={(e) => { if (!(e.target as Element).closest('a')) select(result.data!.candidates.find(c => c.qid === m.qid)!); }}>
     <strong>{names.title}</strong>
     {#if names.romanized}<div>{names.romanized}</div>{/if}
     {#if names.localized}<div class="small dim">{names.localized}</div>{/if}
     <p class="small dim">{t(`site.work.kind.${m.kind === 'movie' || m.kind === 'series' ? m.kind : 'other'}`)}{m.animated ? ` · ${t('site.animation')}` : ''} · {m.years.join(', ') || t('site.picker.yearUnknown')}{m.countries.length ? ` · ${m.countries.map(c => entityLabel(c, locale)).join(', ')}` : ''}{m.runtimes.some(r => r.seconds) ? ` · ${m.runtimes.filter(r => r.seconds).map(r => t('site.entry.minutes', { n: Math.round(r.seconds! / 60) })).join(' / ')}` : ''}</p>
     <p class="small">{m.descriptions.find(d => d.language === locale)?.text ?? m.descriptions[0]?.text ?? ''}{m.creators.length ? ` · ${m.creators.map(c => entityLabel(c, locale)).join(', ')}` : ''}</p>
     <p class="small dim">{candidate.reasons.map(id => t(`site.match.${id}`)).join(' · ')}{candidate.warnings.length ? ` · ${candidate.warnings.map(id => t(`site.match.${id}`)).join(' · ')}` : ''}</p>
     <div class="actions"><button class="linkbtn" type="button" disabled={m.kind === 'unknown'} aria-pressed={chosen?.qid === m.qid}>{t('site.picker.choose', { title: names.title })}</button><a class="small" href={`https://www.wikidata.org/wiki/${m.qid}`} target="_blank" rel="noopener">{t('site.picker.wikidata')}</a></div>
    </li>
   {/each}</ul>
   {#if searched}<button class="btn alt small" type="button" onclick={useManual}>{t('site.picker.none')}</button>{/if}
  {/if}
  {#if existingId || chosen}
   <p><strong>{existingId ? t('site.picker.using', { kind }) : t('site.picker.selected')}</strong> {selectedTitle}{#if selectedMetadata}<OtherTitles metadata={selectedMetadata} language={locale} shown={selectedTitle} />{/if}</p>
   {#if !valid}<p class="caution small"><i aria-hidden="true">!</i> {t('site.picker.missing')}</p>{/if}
  {/if}
  {#if ready}<p role="status"><strong>{t('site.picker.ready')}</strong> {selectedTitle}{kind === 'series' ? ` · S${seasonNumber}E${episodeNumber}` : ''}{#if selectedMetadata}<OtherTitles metadata={selectedMetadata} language={locale} shown={selectedTitle} />{/if}{#if manual}<span class="small dim"> · <span>{t('site.unverified')}</span></span>{/if} <ReportButton label="wrongMatch" category="match" /></p>{:else if manual}<p class="caution small"><i aria-hidden="true">!</i> {t('site.picker.unverifiedMissing')}</p>{/if}
 </div>
 {#if existingId || chosen || manual}<button class="linkbtn small" type="button" onclick={() => { rerank(); consumed = lookupKey; }}>{t('site.picker.change')}</button>
 {:else if !searched}<button class="btn alt small" class:needs={attention && choiceMissing && !searching} type="button" onclick={useManual}>{t('site.picker.continue')}</button><p class="small dim">{t('site.picker.continueHelp')}</p>{/if}
</div>
<dialog bind:this={languageDialog} aria-label={t('site.picker.langTitle')}>
 <h3>{t('site.picker.langTitle')}</h3>
 <p class="small dim">{t('site.picker.langHelp')}</p>
 <label class="small"><input type="checkbox" bind:checked={filterLanguage} /> {t('site.picker.langFilter')}</label>
 <label class="field small">{t('site.picker.langCodeLabel')} <input type="text" maxlength="20" bind:value={draftLanguage} disabled={!filterLanguage} placeholder={t('site.picker.langPlaceholder')} /></label>
 {#if languageError}<p class="error small" role="alert">{languageError}</p>{/if}
 <div class="actions"><button class="btn small" type="button" onclick={applyLanguage}>{t('site.picker.apply')}</button><button class="linkbtn small" type="button" onclick={() => languageDialog.close()}>{t('site.picker.cancel')}</button></div>
</dialog>
<style>
 dialog { width:min(420px, calc(100vw - 32px)); box-sizing:border-box; padding:24px; border:var(--line, 1px) solid var(--rule, currentColor); background:var(--bg, white); color:var(--ink, black); }
 dialog::backdrop { background:rgb(0 0 0 / .65); }
 .identity { margin-bottom:24px; } .field { display:grid; gap:4px; margin:12px 0; }
 input[type=text],input[type=number] { font:inherit; color:var(--ink); background:var(--bg); padding:6px 8px; border:var(--line) solid var(--rule); max-width:100%; }
 input.needs { border-color:var(--caution); outline:1px solid var(--caution); }
 input[type=number] { width:8em; } .candidates { list-style:none; padding:0; margin:16px 0; display:grid; gap:12px; }
 .candidates li { overflow-wrap:anywhere; border:var(--line) solid var(--rule); padding:12px; } .candidates li.selected { border-color:var(--ink); }
 .candidates p { margin:6px 0; } .linkbtn[aria-pressed=true] { font-weight:600; }
 .candidates li:has(> .linkbtn), .candidates li.pickable { cursor:pointer; } .candidates li.pickable:hover, .candidates li:has(> .linkbtn):hover { border-color:var(--ink); }
 .caution { color:var(--dim); } .caution i { display:inline-grid; place-items:center; width:1.35em; height:1.35em; margin-inline-end:4px; border-radius:50%; background:var(--caution); color:#fff; font:700 .85em/1 var(--sans); font-style:normal; }
 .searching { margin:16px 0; padding:10px 14px; border:var(--line) solid var(--caution); border-inline-start-width:4px; color:var(--ink); font-weight:500; }
 .searching i { display:inline-block; width:.6em; height:.6em; margin-inline-end:6px; border-radius:50%; background:var(--caution); animation:pulse 1s ease-in-out infinite alternate; }
 @keyframes pulse { from { opacity:1; } to { opacity:.25; } }
 @media (prefers-reduced-motion: reduce) { .searching i { animation:none; } }
 .ask { margin:16px 0; } .ask .actions { margin-top:8px; }
</style>
