<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../../convex/_generated/api';
	import type { Id } from '../../../../convex/_generated/dataModel';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { entityLabel, inLanguage } from '#lib/library/metadata.ts';
	import TranslationCell from '#lib/library/TranslationCell.svelte';
	import { glossParam, originalFirst, originalLanguagesOf, withGloss } from '#lib/library/library.ts';
	import LanguageName from '#lib/library/LanguageName.svelte';
	import SpokenList from '#lib/library/SpokenList.svelte';
	import LevelMark from '#lib/learnsub/LevelMark.svelte';
	import { versionLabel } from '#lib/learnsub/version-label.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { languageName, parseTranslationTag, spokenName } from '#lib/languages.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	// A gloss language carried from the listing (a translationTag: 'zh-TW') goes on to the versions, and from them to
	// /watch. The episodes' column is its language's, and named so: its cells count any gloss in the language.
	const gloss = $derived(glossParam(page.url.searchParams));
	const glossColumn = $derived(gloss ? parseTranslationTag(gloss)!.language : nativeLanguage.code);
	import { picked } from '#lib/picked.svelte.ts';
	import { goto } from '$app/navigation';
	import DropZone from '#lib/DropZone.svelte';
	import { rememberVideo, saveZip, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { keyId } from '#lib/media/key-envelope.ts';
	import { audioTracks, type AudioTrack } from '#lib/extract/audio.ts';
	import { mkvSubtitleTracks, type MkvSubTrack } from '#lib/subs/mkv.ts';
	import { isSubtitleFile, madeFromTrack, readsTextTracks } from '#lib/subs/text-tracks.ts';
	import { betterVersionTrack, markNoticeSeen, versionRows } from '#lib/learnsub/better-version.ts';
	import BetterVersionNotice from '#lib/learnsub/BetterVersionNotice.svelte';
	import MatchCandidates from '#lib/media/MatchCandidates.svelte';
	import { compareTracks, copyState } from '#lib/library/your-copy.ts';
	import { SPOKEN, type SpokenLanguage } from '#lib/languages.ts';
	import { learningLanguage } from '#lib/native-language.svelte.ts';
	import ReportButton from '#lib/report/ReportButton.svelte';
	import LearnsubExport from '#lib/LearnsubExport.svelte';
	import DownloadIcon from '#lib/DownloadIcon.svelte';
	import { openEntry } from '#lib/learnsub/open-entry.ts';
	import { downloadName, newestTranslations, translationTag, zipName } from '#lib/job-labels.ts';
	import { exportedAss } from '#lib/learnsub-export.ts';
	import type { Timings } from '#lib/render/timings.ts';
	import { errorText } from '#lib/errors.ts';
	import { untrack } from 'svelte';
	import PersonCard from '#lib/PersonCard.svelte';
	import Disc from '#lib/cowatch/Disc.svelte';
	import type { Credit } from '../../../../convex/credits';
	const result = useQuery(api.library.work, () => ({ id: page.params.id as Id<'works'>, display: nativeLanguage.code }));
	let work = $derived(result.data);
	// Whom the versions and translations are credited to (convex/credits.ts). A click on one opens their card, and on one's
	// own, shows or hides it: from a row, for the generation that made it; from the thanks, for all of theirs here.
	const client = useConvexClient();
	let card: PersonCard;
	const ownLayers = $derived((work?.entries ?? []).flatMap((e) => e.sources.flatMap((s) => [...(s.by?.mine ? [s._id] : []), ...s.translations.filter((x) => x.by?.mine).map((x) => x._id)])));
	function openCredit(by: Credit, layers: string[], from: HTMLElement) {
		card.show(by, from, by.mine ? { label: t(by.hidden ? 'site.work.showCredit' : 'site.work.hideCredit'), run: () => void client.mutation(api.credits.setShown, { layers, shown: !!by.hidden }) } : undefined);
	}
	// A recording's versions together, then in the order they were made.
	const originals = $derived(originalLanguagesOf(work?.metadata?.titles));
	const recordings = $derived(originalFirst([...(work?.entries ?? [])].sort((a, b) => a.lang.localeCompare(b.lang) || a.no - b.no), (e) => e.lang, originals));
	// The recording named in the address (#entry-<no>, where /entry/<no> leads) is brought into view once the title has
	// loaded: its row isn't there yet when the browser would have gone to it.
	let shownAt = '';
	$effect(() => {
		const hash = page.url.hash;
		if (!work || !/^#entry-\d+$/.test(hash) || shownAt === hash) return;
		shownAt = hash;
		document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' });
	});

	// The viewer's copy of this video, once chosen here: what /get reads of a file (its fingerprint and key id, its audio
	// tracks and, from a container /get reads them from, its subtitle tracks' headers). It goes in `picked`, for the
	// player and for /get. Nothing is read before a file is chosen, but for one this visit arrived with (`held`).
	type Copy = { file: File; fp: string; keyId: string; audio: AudioTrack[]; text: MkvSubTrack[] };
	let copy = $state.raw<Copy | null>(null), reading = $state.raw<File | null>(null), readError = $state('');
	const tracksOf = async (f: File) => ({ audio: await audioTracks(f).catch(() => []), text: readsTextTracks(f) ? await mkvSubtitleTracks(f).catch(() => []) : [] });
	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		readError = ''; copy = null; held = null; reading = f;
		Object.assign(picked, { file: f, handle, fp: null }); // never the last video's fingerprint
		rememberVideo(handle);
		try {
			const [fp, id, tracks] = await Promise.all([fingerprint(f), fileKey(f).then(keyId), tracksOf(f)]);
			if (reading !== f) return;
			picked.fp = fp;
			copy = { file: f, fp, keyId: id, ...tracks };
		} catch (err) {
			if (reading !== f) return;
			readError = t('site.entry.readError', { name: f.name, message: err instanceof Error ? err.message : String(err) });
			Object.assign(picked, { file: null, handle: null, fp: null });
		} finally {
			if (reading === f) reading = null;
		}
	}
	function change() {
		copy = null; reading = null; held = null; readError = '';
		Object.assign(picked, { file: null, handle: null, fp: null });
	}
	// A file this visit arrived with (from the player, or back from /get) is taken up without being chosen again only if
	// the archive knows it for one of this title's recordings: its key id is worked out (the sampled read its fingerprint
	// came from), it is looked up, and only then are its tracks read. One held for something else is left alone.
	let held = $state.raw<{ file: File; fp: string; keyId: string } | null>(null);
	// The page is kept when the address moves to another title (an episode to the next, Back and Forward): what it holds
	// of the last title's file goes, and the file is considered afresh for this one, as on arrival.
	let titleShown: string | undefined;
	$effect(() => {
		const id = page.params.id;
		if (id === titleShown) return;
		titleShown = id;
		untrack(() => {
			copy = null; reading = null; held = null; readError = ''; assessing = false;
			const file = picked.file, fp = picked.fp;
			if (file && fp) void fileKey(file).then(keyId).then((key) => { if (!copy && !reading && picked.file === file && page.params.id === id) held = { file, fp, keyId: key }; }, () => {});
		});
	});
	const lookup = $derived(copy ?? held);
	const fileRows = useQuery(api.entries.byFile, () => (lookup ? { fp: lookup.fp, keyId: lookup.keyId } : 'skip'));
	$effect(() => {
		const h = held, rows = fileRows.data, id = work?.id;
		if (!h || !rows || !id || fileRows.isLoading) return;
		held = null;
		if (!copyState(rows, id).matched.size) return;
		reading = h.file;
		void tracksOf(h.file).then((tracks) => { if (reading === h.file && page.params.id === id) { copy = { ...h, ...tracks }; reading = null; } });
	});
	// What the archive's rows for the file say of this title (your-copy.ts): the recordings it fits, or where else it
	// belongs, or that it is known for nothing.
	const fits = $derived(copy && work && fileRows.data && !fileRows.isLoading ? copyState(fileRows.data, work.id) : null);
	// A copy the archive hasn't seen is compared with the recordings it isn't known for, each by the file's track in its
	// language (MatchCandidates): a match is recorded and arrives through the rows above.
	const toCompare = $derived(copy && fits && work ? compareTracks(work.entries, new Set(fits.matched.keys()), copy.audio) : new Map<string, number>());
	let assessing = $state(false);
	const viewer = $derived({ native: nativeLanguage.code, learning: learningLanguage.code });
	/** What a matched recording offers with this file, as /get's Found does (better-version.ts): the rows it can add a
	 * version from and the notice's track, where the file's audio track for the recording can be read. */
	function yours(entry: NonNullable<typeof work>['entries'][number]) {
		const row = fits?.matched.get(entry._id);
		if (!row || !copy) return null;
		const readable = row.audioTrack === null ? copy.audio.length > 0 : copy.audio.some((a) => a.number === row.audioTrack);
		if (!readable) return { rows: [], better: null, readable, compatible: row.compatible };
		const family = { lang: entry.lang as SpokenLanguage, originals, madeIn: (work?.metadata?.countries ?? []).map((c) => c.id), versions: entry.sources };
		const file = { audio: copy.audio, text: copy.text.filter((x) => madeFromTrack(copy!.file, x)).map((x) => ({ ...x, supported: true })) };
		return { rows: versionRows(family, file, viewer, SPOKEN), better: betterVersionTrack(family, file, viewer, SPOKEN), readable, compatible: row.compatible };
	}
	// The learnsubs of a matched recording's versions, opened with the viewer's copy only once they're wanted (a version's
	// export menu, or the recording's whole set), and each once.
	type Recording = NonNullable<typeof work>['entries'][number];
	let exports = $state.raw<Record<string, Timings>>({}), exportError = $state(''), saveError = $state('');
	const opened = new Map<string, Promise<Timings>>();
	$effect(() => { void copy; exports = {}; opened.clear(); exportError = ''; saveError = ''; });
	function timingsOf(entry: Recording, sourceId: string) {
		let p = opened.get(sourceId);
		if (!p) {
			const c = copy!;
			p = openEntry(client, entry, c.file, c.fp, sourceId as Id<'sources'>).then((o) => o.timings);
			opened.set(sourceId, p);
			p.then((tm) => { if (copy === c) exports = { ...exports, [sourceId]: tm }; }, () => { if (opened.get(sourceId) === p) opened.delete(sourceId); });
		}
		return p;
	}
	function openExport(entry: Recording, sourceId: string) {
		const c = copy;
		exportError = '';
		timingsOf(entry, sourceId).catch((err) => { if (copy === c) exportError = t('make.job.loadError', { reason: errorText(err) }); });
	}
	/** All of a recording's translations, zipped: each language in its newest version (newestTranslations). */
	function saveRecording(entry: Recording) {
		const c = copy!, video = picked.handle, n = zipName(video?.name ?? null, c.file.name);
		saveZip(async () => {
			const files = [];
			for (const { version, tag } of newestTranslations(entry.sources)) {
				const tm = await timingsOf(entry, version._id), i = tm.translations.findIndex((x) => translationTag(x) === tag);
				if (i >= 0) files.push({ name: downloadName(video?.name ?? null, c.file.name, tag), text: exportedAss(tm, i) });
			}
			return files;
		}, n, video).then(() => (saveError = ''), (e) => { if (copy === c) saveError = t('make.job.saveError', { name: n, reason: errorText(e) }); });
	}
	// Showing the notice here counts as /watch having shown it, as on /get.
	$effect(() => { for (const entry of work?.entries ?? []) if (yours(entry)?.better != null) markNoticeSeen(entry._id); });
	const trackLabel = (track: MkvSubTrack) => t('make.get.track', { number: track.number, language: track.language, name: track.name ?? '', named: track.name ? 'yes' : 'no', forced: track.isForced ? 'yes' : 'no' });
	/** To /get's form for a new version of recording `no`, from the spoken text chosen (none: its defaults), with the file. */
	function make(no: number, spoken?: { track: number } | { file: File }) {
		if (!copy || spoken && 'file' in spoken && !isSubtitleFile(spoken.file)) return;
		picked.making = { no, file: copy.file, ...(spoken ? { spoken } : {}) };
		void goto('/get');
	}
</script>
{#snippet credit(by: Credit, layers: string[], named = false)}
	<button type="button" class="credit" class:named class:hidden={by.hidden} aria-label={named ? undefined : by.name} onclick={(e) => openCredit(by, layers, e.currentTarget)}><Disc hue={by.hue} angle={by.angle} sat={by.sat} shift={by.shift} />{#if named}<bdi>{by.name}</bdi>{#if by.hidden}{' '}{t('site.work.hidden')}{/if}{/if}</button>
{/snippet}
<PersonCard bind:this={card} />
<svelte:head><title>{t('site.work.pageTitle', { title: work?.title ?? t('site.work.titleFallback') })}</title></svelte:head>
{#if result.error}
	<div class="mast measure"><h1>{t('site.work.unavailable')}</h1><p class="error intro" role="alert">{t('site.work.loadError')}</p><p><a href="/listings">{t('site.work.browse')}</a></p></div>
{:else if result.isLoading}
	<div class="mast"><p class="dim">{t('site.work.loading')}</p></div>
{:else if !work}
	<div class="mast measure"><h1>{t('site.notFound')}</h1><p class="intro">{t('site.work.notFound')}</p><p><a href="/listings">{t('site.work.browse')}</a></p></div>
{:else}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('site.work.library')}</a> / {t(`site.work.kind.${work.kind}`)}</div>
		<h1 dir="auto">{work.title}</h1>
		{#if work.metadata}<OtherTitles block metadata={work.metadata} shown={work.title} />{:else}<p class="small dim">{t('site.unverified')}</p>{/if}
	</div>
	<div class="row">
		<div class="measure">
			{#if work.kind === 'episode' && work.seriesId}<p><a href="/library/{work.seriesId}">{t('site.work.viewSeries')}</a> · {t('site.work.seasonEpisode', { season: work.seasonNumber ?? 0, episode: work.episodeNumber ?? 0 })}</p>{/if}
			<dl class="facts">
				<dt>{t('site.work.learnsubs')}</dt><dd>{t('site.work.versions', { n: work.entryCount })} · <SpokenList codes={work.languages} {originals} /></dd>
				{#if work.thanks.length}<dt>{t('site.work.thanks')}</dt><dd class="thanks">{#each work.thanks as by, i (i)}{@render credit(by, ownLayers, true)}{/each}</dd>{/if}
				{#if work.metadata}
					{#if work.metadata.years.length}<dt>{t('site.work.year')}</dt><dd>{work.metadata.years.join(', ')}</dd>{/if}
					{#if work.metadata.countries.length}<dt>{t('site.work.origin')}</dt><dd>{work.metadata.countries.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}</dd>{/if}
					{#if work.metadata.genres.length}<dt>{t('site.work.genres')}</dt><dd>{work.metadata.genres.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}</dd>{/if}
					{#if work.metadata.animated}<dt>{t('site.work.format')}</dt><dd>{t('site.animation')}</dd>{/if}
				{/if}
			</dl>
			{#if work.metadata}<p>{inLanguage(work.metadata.descriptions, nativeLanguage.code)?.text ?? work.metadata.descriptions[0]?.text ?? ''}</p>{#if work.metadata.qid}<a class="small" href={`https://www.wikidata.org/wiki/${work.metadata.qid}`} target="_blank" rel="noopener">{t('site.work.wikidata')}</a>{/if}{/if}
		</div>
	</div>
	{#if work.kind === 'series'}
		<div class="actions section"><a class="btn" href={`/get?series=${work.id}`} onclick={() => Object.assign(picked, { file: null, handle: null, fp: null, subs: [] })}>{t('site.work.addLearnsub')}</a></div>
		{#each work.seasons as season (season.seasonNumber)}
			<section class="section">
				<h3>{season.seasonNumber === 0 ? t('site.work.specials') : t('site.work.season', { n: season.seasonNumber })}</h3>
				<div class="tablewrap"><table class="list"><thead><tr><th>{t('site.work.colEpisode')}</th><th>{t('site.listings.colTitle')}</th><th></th><th>{t('site.entry.spoken')}</th><th>{languageName(glossColumn)}</th><th class="num">{t('site.listings.colVersions')}</th></tr></thead>
					<tbody>{#each season.episodes as episode (episode.id)}<tr><td>{episode.episodeNumber}</td><td><a href={withGloss(episode.href, gloss)}>{episode.title}</a>{#if episode.metadata}<OtherTitles metadata={episode.metadata} shown={episode.title} />{/if}</td><td class="level">{#if episode.level}<LevelMark level={episode.level} />{/if}</td><td><SpokenList codes={episode.languages} {originals} /></td><td><TranslationCell pairs={episode.pairs} language={glossColumn} carry={gloss ?? undefined} href={episode.href} {originals} /></td><td class="num">{episode.entryCount}</td></tr>{/each}</tbody>
				</table></div>
			</section>
		{/each}
	{:else}
		<!-- The viewer's copy: the entry page's input, and once a file is held, what the archive makes of it. -->
		<section class="section row copy">
			<div>
				{#if copy || reading}
					<dl class="facts">
						<dt>{t('make.get.yourFile')}</dt><dd>{(copy?.file ?? reading)?.name} · <button type="button" class="linkbtn" onclick={change}>{t('watch.change')}</button></dd>
						{#if fits?.elsewhere}{@const other = fits.elsewhere.entry}<dt>{t('make.get.matchedEntry')}</dt><dd><a href="/entry/{other.no}">{entryNo(other.no)} · {other.title}</a></dd>{/if}
					</dl>
					{#if copy && work && (toCompare.size || assessing)}<MatchCandidates file={copy.file} fp={copy.fp} track={0} tracks={toCompare} workId={work.id as Id<'works'>} list={false} bind:assessing onmatch={() => {}} />{/if}
					<!-- Known for nothing: a new recording of this title, already chosen on /get (an episode by its series). -->
					{#if fits?.unknown}<p class="actions"><a class="btn alt small" href={work.kind === 'episode' && work.seriesId ? `/get?series=${work.seriesId}` : `/get?work=${work.id}`}>{t('nav.get')}</a></p>{/if}
				{:else}
					<h2>{t('site.entry.putHere')}</h2>
					<p>{t('site.entry.timingOnly')}</p>
					<p>{t('site.entry.whatFits')}</p>
					<DropZone accept="video/*,.mkv,.mp4" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
						<b>{t('site.entry.choose')}</b>
						<span>{t('site.entry.drop')}</span>
					</DropZone>
				{/if}
				{#if readError}<p class="error" role="alert">{readError}</p>{/if}
			</div>
		</section>
		{#snippet rowList(no: number, rows: ReturnType<typeof versionRows>)}
			<div class="version-rows">{#each rows as r (r.kind === 'track' ? r.number : 'file')}
				{#if r.kind === 'track'}{@const track = copy?.text.find((x) => x.number === r.number)}
					{#if track}<button class="btn small" class:alt={!r.filled} type="button" data-row="t{r.number}" onclick={() => make(no, { track: r.number })}>{trackLabel(track)}</button>{/if}
				{:else}<span data-row="file"><DropZone inline accept=".srt,.ass,.ssa,.vtt" onfiles={(fs) => make(no, { file: fs[0] })}>{t('make.get.addFile')}</DropZone></span>{/if}
			{/each}</div>
		{/snippet}
		<section class="section">
			<h3>{t('site.work.available')}</h3>
			<!-- A row to a version, so each version's translations stand beside it; what belongs to the whole recording spans its rows. -->
			<div class="tablewrap"><table class="list recordings"><thead><tr><th>{t('site.work.colNo')}</th><th>{t('site.work.colLang')}</th><th></th><th>{t('make.job.translation')}</th><th class="num">{t('site.work.colMinutes')}</th><th class="num">{t('site.work.colWords')}</th></tr></thead>
				<tbody>{#each recordings as entry (entry._id)}{@const mine = yours(entry)}{@const rows = entry.sources.length || 1}{#each entry.sources.length ? entry.sources : [null] as source, i (source?._id ?? entry._id)}<tr id={i === 0 ? `entry-${entry.no}` : undefined} data-entry={entry.no} class:more={i > 0} class:inner={i < rows - 1} class:held={!!mine}>
					{#if i === 0}<td class="n" rowspan={rows}>{entryNo(entry.no)}</td><td rowspan={rows}><LanguageName code={entry.lang} {originals} /></td>{/if}
					<td class="version">{#if source}<LevelMark level={source.level} />{versionLabel(source)}{#if source.by}{@render credit(source.by, [source._id])}{/if}{/if}</td>
					<td class="translations">{#if source}{#each source.translations as x, j (x._id)}{j ? ', ' : ''}{t('translation.label', { kind: x.kind, language: languageName(x.language, x.region) })}{#if x.by}{@render credit(x.by, [x._id])}{/if}{/each}{#if mine && source.translations.length}<span class="export"><LearnsubExport timings={exports[source._id] ?? null} video={picked.handle} title={copy?.file.name ?? work.title} bind:saveError listed={source.translations} onopen={() => openExport(entry, source._id)} /></span>{/if}{/if}</td>
					{#if i === 0}<td class="num" rowspan={rows}>{entry.minutes}</td><td class="num" rowspan={rows}>{fmtN(entry.words)}</td>{/if}
				</tr>{/each}
				<!-- The viewer's copy fits this recording: Watch, and what the file can add a version from, as /get's Found
				     shows them. Where the notice holds its track's row is the one filled, and Watch is drawn as the others. -->
				{#if mine}<tr class="yours more" data-entry={entry.no}><td colspan="6"><div class="in">
					<div class="actions">
						<a class="btn small" class:alt={mine.better !== null} href={withGloss(`/watch?entry=${entry.no}`, gloss)}>{t('make.get.watch')}</a>
						{#if newestTranslations(entry.sources).length > 1}<button class="btn alt small" type="button" onclick={() => saveRecording(entry)}><DownloadIcon />{t('site.downloadAll')}</button>{/if}
						{#if mine.readable && !mine.rows.some((r) => r.kind === 'track')}<button class="btn alt small" type="button" onclick={() => make(entry.no)}>{t('make.get.makeAnother')}</button>{/if}
					</div>
					{#if exportError || saveError}<p class="small dim">{exportError || saveError} <ReportButton detail={exportError || saveError} /></p>{/if}
					{#if mine.better !== null}<div class="can-add"><BetterVersionNotice language={entry.lang}>{@render rowList(entry.no, mine.rows)}</BetterVersionNotice></div>
					{:else if mine.rows.length}<div class="can-add labelled"><span class="dt">{t('make.get.subsIn', { language: spokenName(entry.lang, 'short') })}</span>{@render rowList(entry.no, mine.rows)}</div>{/if}
					<!-- A match made by comparing audio, not the exact file, can be wrong: reported from here as from under the player. -->
					{#if mine.compatible}<p class="small report"><ReportButton label="wrongMatch" category="match" /></p>{/if}
				</div></td></tr>{/if}
				{/each}</tbody>
			</table></div>
		</section>
	{/if}
{/if}

<style>
	/* A recording's versions: only the last is ruled off, and the rows between sit close. */
	.recordings tr.inner > td:not([rowspan]) { border-bottom: 0; padding-bottom: 2px; }
	.recordings tr.more > td { padding-top: 2px; }
	/* The viewer's copy under its recording, across the table and clear of the versions above it. On a narrow screen the
	   table scrolls sideways under its wrapper: this stays at its start, no wider than the page, so it is read whole. */
	.recordings tr.held > td { border-bottom: 0; }
	.recordings tr.yours > td { padding-top: 12px; padding-bottom: 16px; }
	.yours .in { position: sticky; inset-inline-start: 0; max-width: min(700px, calc(100cqw - 32px)); }
	.yours .actions { margin: 0; }
	.can-add, .yours .report { margin-top: 14px; }
	.can-add.labelled { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
	.can-add .dt { font: 500 12px/1.9 var(--sans); color: var(--dim); }
	.version-rows { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
	.copy { margin-bottom: 0; }
	.translations .export { display: inline-block; margin-inline-start: 10px; vertical-align: middle; }
	/* A credit: their mark, and in the thanks their name too. One only its maker sees, hidden from everyone else, is faded. */
	.credit { display: inline-flex; align-items: center; gap: 6px; padding: 0 0 0 6px; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; vertical-align: baseline; }
	.credit.named { display: inline; padding: 0; text-align: start; }
	.credit.named :global(.disc) { margin-inline-end: 6px; }
	.credit.hidden { opacity: .45; }
	.thanks { display: flex; flex-wrap: wrap; gap: 4px 16px; }
</style>
