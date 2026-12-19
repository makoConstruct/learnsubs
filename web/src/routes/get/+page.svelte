<script lang="ts">
	import SignIn from '#lib/SignIn.svelte';
	import { account } from '#lib/auth.svelte.ts';
	import { keepOpen } from '#lib/keep-open.ts';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import IdentityPicker from '#lib/library/IdentityPicker.svelte';
	import MatchCandidates from '#lib/media/MatchCandidates.svelte';
	import { mediaTitles, probeMedia, videoDuration } from '#lib/media/probe.ts';
	import type { IdentityDraft, WorkMetadata } from '#lib/library/metadata.ts';
	import { prepareSeriesFile } from '#lib/library/series-creation.ts';
	import { titleHref } from '#lib/library/library.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { fingerprintAudio } from '#lib/media/fingerprint-audio.ts';
	import DropZone from '#lib/DropZone.svelte';
	import Stages, { type StageRow } from '#lib/Stages.svelte';
	import SameLanguage from '#lib/SameLanguage.svelte';
	import { picked } from '#lib/picked.svelte.ts';
	import { rememberJobVideo, rememberKey, rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { keyId } from '#lib/media/key-envelope.ts';
	import { guessTitle, guessTitleText } from '#lib/guess.ts';
	import { audioFits, audioIn, audioName, audioTitle, chooseSubtitles, chooseTracks, hasScriptPair, isPartialSubtitle, isSecondaryTrack, repeatsLanguage, saysOnlyChinese, spokenScript, trackForChosen, trackLanguage, type TrackChoice } from '#lib/render/track-choice.ts';
	import { SPOKEN, displayLocales, fitsAsTranslation, isChinese, isSpoken, isTranslationLanguage, languageName, parseTranslationTag, sameTranslation, spokenList, spokenName, type SpokenLanguage, LANGUAGES } from '#lib/languages.ts';
	import { glossLanguages, offeredTag } from '#lib/learnsub/gloss-languages.ts';
	import { learningLanguage, nativeLanguage, ownLanguages, readerRegion } from '#lib/native-language.svelte.ts';
	import { ownFirst, ownFirstInOrder } from '#lib/language-order.ts';
	import { clock, entryNo, fmtN } from '#lib/format.ts';
	import { audioTracks, extractAudio, type AudioTrack } from '#lib/extract/audio.ts';
	import { mkvSubtitles, mkvSubtitleTracks, type MkvSubTrack } from '#lib/subs/mkv.ts';
	import { isSubtitleFile, madeFromTrack, readsTextTracks } from '#lib/subs/text-tracks.ts';
	import { analyseSubtitles, type SubAnalysis } from '#lib/subs/analyse.ts';
	import { chooseSigns, signsOf, SIGNS_BYTES, type SignsFrom, type SignsInput } from '#lib/subs/signs.ts';
	import { dialogueTexts, subtitleLanguage, withTextTraits } from '#lib/subs/text-language.ts';
	import { LAYERS_VERSION } from '#lib/learnsub/versions.ts';
	import { familyAccess, openEntry } from '#lib/learnsub/open-entry.ts';
	import { ranked } from '#lib/learnsub/source-choice.ts';
	import { textChars } from '#lib/learnsub/versions.ts';
	import LevelMark from '#lib/learnsub/LevelMark.svelte';
	import { versionLabel } from '#lib/learnsub/version-label.ts';
	import BetterVersionNotice from '#lib/learnsub/BetterVersionNotice.svelte';
	import { betterVersionTrack, markNoticeSeen, versionRows } from '#lib/learnsub/better-version.ts';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { usd } from '#lib/money.ts';
	import ShortCredit from '#lib/ShortCredit.svelte';
	import Price from '#lib/Price.svelte';
	import { TopUpCancelled, checkoutTab, topUp, type TopUpChoice } from '#lib/top-up.ts';
	import CardDeclined from '#lib/CardDeclined.svelte';
	import ReportButton from '#lib/report/ReportButton.svelte';
	import { provide, watchErrors, type HeldFile } from '#lib/report/context.svelte.ts';
	import { streamSummary } from '#lib/report/streams.ts';

	const spokenNames = $derived((i18n.tag, spokenList(SPOKEN, 'disjunction')));

	/** A subtitle source: a track inside the video, a file the visitor added, or none. */
	type SubSource = { kind: 'track'; number: number } | { kind: 'file'; file: File } | { kind: 'none' };

	const client = useConvexClient();
	// Whether what they make is credited to them on its title's page (convex/credits.ts): kept on the account, for every job.
	const profile = useQuery(api.people.profile, () => (account.signedIn ? {} : 'skip'));
	const seriesId = $derived(page.url.searchParams.get('series'));
	const seriesResult = useQuery(api.library.work, () => seriesId ? { id: seriesId as Id<'works'>, display: nativeLanguage.code } : 'skip');
	const series = $derived(seriesResult.data?.kind === 'series' ? seriesResult.data : null);
	// /get?work=<id>, from a title's page for a file the archive doesn't know: a new recording of that film or other
	// video, the title already chosen as ?series= chooses a series. A series or an episode isn't taken (an episode's page
	// links its series), nor one that doesn't load.
	const workAsked = $derived(seriesId ? null : page.url.searchParams.get('work'));
	const workResult = useQuery(api.library.work, () => workAsked ? { id: workAsked as Id<'works'>, display: nativeLanguage.code } : 'skip');
	const titleAsked = $derived.by(() => {
		const w = workResult.data;
		return w && (w.kind === 'movie' || w.kind === 'other') ? { id: w.id, kind: w.kind, title: w.title, metadata: w.metadata } : null;
	});
	let seriesReviewed = $state(false);
	const open = useQuery(api.settings.open, {}); // switches set from /console
	const pipelineFormatVersion = $derived(open.data?.pipelineFormatVersion ?? 1);
	let fileKeyId = $state<string | null>(null); // which compatible-copy matches are this file's (key-envelope.ts)
	const match = useQuery(api.entries.byFile, () => (picked.fp ? { fp: picked.fp, ...(fileKeyId && { keyId: fileKeyId }) } : 'skip'));
	const compatibility = useQuery(api.compatibility.status, {});
	let selectedWork = $state<{ draft: IdentityDraft; workId?: Id<'works'>; title: string; metadata?: Pick<WorkMetadata, 'titles' | 'countries' | 'originalLanguages'> } | null>(null);
	let guessedYear = $state<number | undefined>(), measuredDuration = $state<number | undefined>();
	let guessedTitle = $state(''), guessedKind = $state<'movie' | 'series'>('movie'), taggedTitles = $state<string[]>([]), referenceWarning = $state('');
	let guessedSeason = $state<number | undefined>(), guessedEpisode = $state<number | undefined>();
	let operation: AbortController | undefined;
	$effect(() => { seriesId; seriesReviewed = false; selectedWork = null; });
	onDestroy(() => operation?.abort());
	onMount(() => { if (picked.file) void choose(picked.file, picked.handle); });

	let probing = $state(false);
	let audio: AudioTrack[] = $state([]);
	let subTracks: MkvSubTrack[] = $state([]);
	let lang: SpokenLanguage | null = $state(null);
	// The spoken language whose gloss into itself the viewer said yes to (SameLanguage.svelte), and whether Make was
	// pressed while it was still asked.
	let sameConfirmed = $state<string | null>(null), sameAsked = $state(false);
	let audioTrack = $state(0);
	let srcSubs: SubSource = $state({ kind: 'none' });
	let trSubs: SubSource = $state({ kind: 'none' }); // a translation, usually in the viewer's own language
	let error = $state(''), declined = $state(false); // declined: a top-up's card was (make.cardDeclined)
	let tried = $state(false), identityMissing = $state<'details' | 'choice' | null>(null); // Make was pressed while something still needed input: point at it
	let making = $state(false);
	// Until the job starts, closing the tab or the device sleeping would lose it: the browser asks first, and the screen stays on.
	$effect(() => { if (making) return keepOpen(); });
	// For problem reports: the subtitles a Start read, and the job it made, until the next Start.
	let held = $state.raw<HeldFile[]>([]), madeJob = $state<string | undefined>();
	const extractStart = (): StageRow => ({ id: 'extract', name: 'Extract', where: 'browser', done: 0, total: 1, unit: '', step: 'extract', unitKey: '', state: 'active' });
	let extract: StageRow = $state(extractStart());

	const matches = $derived(match.data ?? []);
	// The selected track's family; a row with no track known counts for any.
	// "This doesn't match my video": this file's compatible rows are set aside while it's on this page. An exact row stands.
	let separateFor = $state.raw<File | null>(null);
	const standing = $derived(separateFor && separateFor === picked.file ? matches.filter((m) => !m.compatible) : matches);
	const found = $derived(standing.find((m) => m.audioTrack === audioTrack) ?? standing.find((m) => m.audioTrack === null));
	// What the form says the file is: one set aside as not this video, one known for another of its tracks, or new.
	const unknownAs = $derived(separateFor && separateFor === picked.file ? 'separate' : standing.length ? 'track' : 'new');
	let trackStartedFor = $state<File | null>(null); // the file a known track has been started on, once it could be
	// The family a new source is being made in, by this file: it opens the form from Found, for the track and language it's for.
	let makingFor = $state.raw<NonNullable<typeof found>['entry'] | null>(null);
	// Whether the family's new version is timed again from this file (jobs.create), or, unasked, the subtitles and gloss
	// chosen are added to one of its versions, whose speech is already timed (`addingTo`, jobs.addTranslation).
	let redoTiming = $state(false);
	const addingTo = $derived(!!makingFor && !redoTiming);
	// The rule that took `lang` with the file's defaults (track-choice.ts chooseTracks), or 'track' or 'family' once a track
	// chosen or a found family's form set it, and whether the viewer has chosen from the spoken-language list since:
	// together they say whether the audio left the language a guess (cautioned).
	let langRule = $state(''), langTouched = $state(false);
	const chosenAudio = $derived(audio.find((a) => a.number === audioTrack));
	// The audio chosen says only Chinese, so may be Mandarin or Cantonese (design part 1): the Chinese spoken languages
	// head the list, and until the viewer chooses, or a series said which, the language is cautioned as unknown.
	const unsaid = $derived(!!chosenAudio && saysOnlyChinese(chosenAudio));
	const langUnknown = $derived(!lang || unsaid && !langTouched && langRule !== 'series' && !makingFor);
	/** The spoken languages for the list, by the name it shows (spokenName) in the site's language; the Chinese ones first
	 * while the audio chosen says only Chinese. */
	const spokenOptions = $derived.by(() => {
		const byName = (i18n.tag, [...SPOKEN]).sort((a, b) => spokenName(a).localeCompare(spokenName(b), displayLocales()));
		const { first, rest } = ownFirstInOrder(byName, unsaid ? byName.filter(isChinese) : [], (code) => code);
		return [first, rest].filter((group) => group.length);
	});
	// A match's record can reach `found` before its answer reaches the check, which stays to go to the entry.
	let matchAssessing = $state(false);
	let view = $derived(
		!picked.file ? 'choose' : making ? 'making' : !picked.fp || match.isLoading || probing || seriesId && seriesResult.isLoading || workAsked && workResult.isLoading || matches.length && trackStartedFor !== picked.file ? 'lookup' : found && !makingFor ? 'found' : 'new'
	);
	const seriesCheck = $derived(series && picked.file && !probing ? prepareSeriesFile(series, { filename: picked.file.name, durationSeconds: measuredDuration, audio }) : null);
	const seriesReady = $derived(!seriesId || !!(series && seriesCheck && !seriesCheck.blocking && (!seriesCheck.warnings.length || seriesReviewed)));
	const seriesClear = $derived(!!makingFor || seriesReady);
	let textTracks = $derived(picked.file ? subTracks.filter((t) => madeFromTrack(picked.file!, t)) : []);
	let minutes = $derived(Math.round((audio.find(t => t.number === audioTrack)?.seconds ?? 0) / 60));
	const tooShort = $derived(!!audio.length && minutes === 0); // under 30 s: jobs.create refuses 0 minutes
	// Subtitles are read as soon as they're chosen, so the cost offered is on their length, not guessed from minutes: an
	// added file when added, and every text track of the video in one pass over it, once the form shows. Start uploads
	// what was read here. A pass that fails leaves the tracks to Start, which reads them itself and stops if they cost more.
	let tracksRead = $state.raw<{ file: File; texts: Map<number, string> } | { file: File; failed: true } | null>(null);
	let tracksProgress = $state(0);
	let filesRead = $state.raw(new Map<File, string>());
	const formShown = $derived(view === 'new' || view === 'making');
	// Once shown, the form stays mounted (hidden) while making or on a track that's found, so a return to it keeps what
	// was chosen, the identity included. A file that opens on Found doesn't mount it, or search for its title, and neither
	// does making a new source from there, which has no identity to choose.
	let formKeptFor = $state<File | null>(null);
	$effect(() => { if (formShown && !makingFor) formKeptFor = picked.file; });
	const formMounted = $derived(formShown || view === 'found' && formKeptFor === picked.file);
	/** A new source in the family this track is found in: one recording, so its track and language are the family's. */
	function makeInFamily(row: NonNullable<typeof found>, redo = false) {
		makingFor = row.entry; redoTiming = redo; versionPick = null;
		audioTrack = row.audioTrack ?? audioTrack;
		if (lang !== row.entry.lang) { lang = row.entry.lang as SpokenLanguage; langRule = 'family'; pickSubtitles(); }
		error = ''; declined = false;
	}
	// /get?make=N, from the notice on /watch: on the Found view of entry N, once its versions and the file's tracks are
	// known, the form for a new version in its family opens at once, but only if this page's own decision finds the
	// subtitles to make it from (betterTrack): the form never opens on another transcribed job. Either way, once.
	let makeAsked = page.url.searchParams.get('make');
	// /get?entry=N, from the links on /watch and the entry page, and ?make=N too: a file known for that family starts on
	// the family's audio track, so Found shows it and not another family the file is also known for (a dual-audio file).
	// A choice carried from a title's page (picked.making), taken once: the recording, and what to make a version from.
	let carried = picked.making?.file === picked.file ? picked.making : null; // for the video it was made with, no other
	picked.making = null;
	const familyAsked = page.url.searchParams.get('entry') ?? makeAsked ?? (carried ? String(carried.no) : null);
	onMount(() => {
		if (!page.url.searchParams.has('make') && !page.url.searchParams.has('entry')) return;
		const url = new URL(location.href); // taken from the address now, so a reload doesn't open the form again
		url.searchParams.delete('make'); url.searchParams.delete('entry');
		replaceState(url, page.state);
	});
	$effect(() => {
		if (makeAsked === null || view !== 'found' || !found || String(found.entry.no) !== makeAsked || foundLayers.isLoading || !foundLayers.data) return;
		makeAsked = null;
		if (betterTrack !== null) untrack(() => makeInFamily(found, true));
	});
	// The carried choice opens the form for its recording when the file's Found is that recording's, on what was chosen
	// (a row's track or file, or the form's defaults for the plain button). It is for the file it came with: one that
	// turns out new, or found for another recording, drops it, so it never opens a form for a later file.
	$effect(() => {
		if (!carried || view === 'lookup' || view === 'found' && (!found || foundLayers.isLoading || !foundLayers.data)) return;
		const { no, file, spoken } = carried;
		carried = null; // also when the video couldn't be read, or was let go (choose)
		if (view !== 'found' || !found || found.entry.no !== no || picked.file !== file) return;
		untrack(() => (spoken ? makeFrom(found, spoken) : makeInFamily(found)));
	});
	$effect(() => {
		const file = picked.file, numbers = textTracks.map((t) => t.number);
		if (!file || probing || !formShown || !numbers.length || untrack(() => tracksRead?.file === file)) return;
		const reading = new AbortController();
		tracksProgress = 0;
		mkvSubtitles(file, numbers, (f) => { if (!reading.signal.aborted) tracksProgress = f; }, undefined, reading.signal)
			.then((m) => { if (picked.file === file) tracksRead = { file, texts: new Map([...m].map(([n, s]) => [n, s.file])) }; })
			.catch(() => { if (!reading.signal.aborted && picked.file === file) tracksRead = { file, failed: true }; });
		return () => reading.abort();
	});
	$effect(() => {
		for (const s of [srcSubs, trSubs]) {
			const f = s.kind === 'file' ? s.file : null;
			if (f && !untrack(() => filesRead.has(f)))
				f.text().then((text) => { filesRead = new Map(filesRead).set(f, text); }, () => { filesRead = new Map(filesRead).set(f, ''); });
		}
	});
	/** A source's text as read so far: '' for none, undefined while still reading, null when Start must read it. */
	const readText = (s: SubSource): string | null | undefined => {
		if (s.kind === 'none') return '';
		if (s.kind === 'file') return filesRead.get(s.file);
		const r = tracksRead?.file === picked.file ? tracksRead : null;
		return !r ? undefined : 'failed' in r ? null : r.texts.get(s.number) ?? null;
	};
	// Adding to a version, the spoken text is the version's: the file's spoken subtitles aren't read for it.
	const spokenSubs = $derived<SubSource>(addingTo ? { kind: 'none' } : srcSubs);
	const subsPending = $derived(readText(spokenSubs) === undefined || readText(trSubs) === undefined);
	// The file's text tracks' texts, once read: what each one's dialogue was read as (text-language.ts withTextTraits: its
	// language and Chinese script) decides between Chinese and Cantonese (track-choice.ts trackLanguage, scriptOf).
	const textsRead = $derived(tracksRead?.file === picked.file && tracksRead && 'texts' in tracksRead ? tracksRead.texts : null);
	/** The file's text tracks as the defaults (track-choice.ts) read them: with what their text was read as, once it is. */
	const textChoices: TrackChoice[] = $derived(withTextTraits(textTracks.map((t) => ({ ...t, supported: true })), textsRead ?? new Map()));
	// What the pipeline will make of each subtitle source (analyse.ts), with the other side as chosen: every text track for
	// either side's list, and the two chosen. Undefined until read here; one with no dialogue can't be chosen.
	const subText = (s: SubSource) => {
		const text = readText(s);
		return typeof text === 'string' && s.kind !== 'none' ? text : undefined;
	};
	const analyse = (s: SubSource, other: SubSource) => {
		const text = subText(s);
		return text === undefined ? undefined : analyseSubtitles(text, subText(other));
	};
	const tracksAnalysed = (other: SubSource) =>
		new Map<number, SubAnalysis | undefined>(textTracks.map((t) => [t.number, analyse({ kind: 'track', number: t.number }, other)]));
	const trackAnalyses = $derived({ src: tracksAnalysed(trSubs), tr: tracksAnalysed(spokenSubs) });
	const chosen = $derived({ src: analyse(spokenSubs, trSubs), tr: analyse(trSubs, spokenSubs) });
	const noDialogue = $derived(chosen.src?.dialogue === 0 || chosen.tr?.dialogue === 0);
	const unusable = (side: 'src' | 'tr', track: MkvSubTrack) =>
		(side === 'src' && isPartialSubtitle(track)) || trackAnalyses[side].get(track.number)?.dialogue === 0;
	// The gloss the job makes, as a translationTag ('zh-TW'), or '' for none (jobs.create `gloss: false`: the source, and the
	// subtitles given, if any). Until the viewer chooses, the language they read, in the words of their region where it has
	// one (offeredTag), unless the film is in it: then none, since a gloss of a language into itself is rarely meant.
	// The list: every language and region a gloss can be in (glossLanguages), the viewer's own first, as on /watch.
	const glossOptions = $derived((i18n.tag, glossLanguages([])));
	const glossList = $derived(ownFirst(glossOptions, ownLanguages(), (tag) => parseTranslationTag(tag)!.language));
	let glossPick = $state<string | null>(null);
	const glossTag = $derived(glossPick ?? (lang === nativeLanguage.code ? '' : offeredTag(glossOptions, nativeLanguage.code, readerRegion())));
	const gloss = $derived(glossTag ? parseTranslationTag(glossTag) : null);
	// A gloss into the film's own language, chosen, and not yet said yes to: asked about under the list, and Make waits.
	const glossSame = $derived(!!lang && gloss?.language === lang && sameConfirmed !== lang);
	// What making it would cost, as start would decide it, on the code points of the dialogue the pipeline will keep
	// (analyse.ts; 0 when not read).
	const counted = $derived({ srcChars: chosen.src?.chars ?? 0, trChars: chosen.tr?.chars ?? 0 });

	// Adding to a version: the family's versions, not those still being made, which take no addition yet (jobs.ts
	// refuseAddition). The one chosen, else the first in the viewer's order of preference (source-choice.ts ranked) that
	// has neither translation chosen, else the first.
	const familyLayers = useQuery(api.entries.layers, () => (makingFor ? { entryId: makingFor._id } : 'skip'));
	const addableVersions = $derived(ranked((familyLayers.data?.sources ?? []).filter((v) => !v.making), nativeLanguage.code));
	let versionPick = $state<string | null>(null);
	/** What a version already has of the translations chosen: the gloss, the subtitles, both or neither. */
	const has = (v: { translations: { kind: 'gloss' | 'subtitles'; language: string; region?: string }[] } | undefined) => ({
		gloss: !!gloss && !!v?.translations.some((x) => sameTranslation(x, { kind: 'gloss', language: gloss.language, region: gloss.region })),
		subtitles: trSubs.kind !== 'none' && !!v?.translations.some((x) => sameTranslation(x, { kind: 'subtitles', language: trLanguage }))
	});
	const addTo = $derived(addableVersions.find((v) => v._id === versionPick)
		?? addableVersions.find((v) => { const h = has(v); return !h.gloss && !h.subtitles; }) ?? addableVersions[0]);
	const already = $derived(addingTo ? has(addTo) : { gloss: false, subtitles: false });
	// The version opened with this file, as /watch opens it: the key the additions are sealed with (a file that doesn't
	// open it is said before anything is paid), its dialogue, which prices them, and its lines' times, which the
	// subtitles' signs are placed by.
	type Opened = { file: File; sourceId: string } & ({ key: string; srcChars: number; cues: { start: number; end: number }[] } | { error: string });
	let opened = $state.raw<Opened | null>(null);
	const openedNow = $derived(addingTo && opened && opened.file === picked.file && opened.sourceId === addTo?._id ? opened : null);
	$effect(() => {
		const file = picked.file, fp = picked.fp, entry = makingFor, version = addTo?._id;
		if (!addingTo || !file || !fp || !entry || !version || untrack(() => opened?.file === file && opened.sourceId === version)) return;
		let cancelled = false;
		openEntry(client, entry, file, fp, version as Id<'sources'>).then(
			(o) => { if (!cancelled) opened = { file, sourceId: version, key: o.key, srcChars: textChars(o.timings.source), cues: o.timings.source.cues.map(([start, end]) => ({ start, end })) }; },
			(err: unknown) => { if (!cancelled) opened = { file, sourceId: version, error: errorText(err) }; });
		return () => { cancelled = true; };
	});
	const addSrcChars = $derived(openedNow && 'srcChars' in openedNow ? openedNow.srcChars : null);

	const offer = useQuery(api.economy.offer, () => (!lang || subsPending ? 'skip'
		: addingTo ? (addSrcChars === null || !makingFor ? 'skip' : { lang, minutes: makingFor.minutes, srcChars: addSrcChars, trChars: counted.trChars,
			hasSrcSubs: false, hasTrSubs: trSubs.kind !== 'none', addition: true, gloss: !!gloss })
		: { lang, minutes, ...counted, hasSrcSubs: srcSubs.kind !== 'none', hasTrSubs: trSubs.kind !== 'none', ...(!gloss && { gloss: false }) }));
	// Short of credit, Make tops up first, by what's chosen beside it (ShortCredit.svelte), if there's a way to.
	let topUpChoice = $state<TopUpChoice | null>(null);
	const refused = $derived(offer.data?.kind === 'signIn' || offer.data?.kind === 'credit' && !topUpChoice);
	const needsIdentity = $derived(!selectedWork && !makingFor);
	// Make stays pressable while any of these hold; each shows on its own field, orange where the visitor has to act.
	// Adding to a version: nothing chosen to add, or one it has, or a version this file doesn't open.
	const nothingToAdd = $derived(addingTo && !gloss && trSubs.kind === 'none');
	const blocked = $derived(addingTo
		? open.data?.jobs === false || !lang || pipelineFormatVersion < LAYERS_VERSION || refused || subsPending || noDialogue || !offer.data
			|| nothingToAdd || already.gloss || already.subtitles || addSrcChars === null
		: !audio.length || tooShort || open.data?.jobs === false || needsIdentity || !seriesClear || !lang || pipelineFormatVersion < LAYERS_VERSION || refused || subsPending || noDialogue || !offer.data);

	// Apply the context once both asynchronous reads are ready, then preserve user choices.
	let defaultsFor: { file: File; seriesId: string } | undefined;
	$effect(() => {
		const context = series, file = picked.file;
		if (!context || !file || probing || !picked.fp) return;
		untrack(() => {
			if (defaultsFor?.file === file && defaultsFor.seriesId === context.id) return;
			defaultsFor = { file, seriesId: context.id };
			takeDefaults(context.languages.filter(isSpoken));
			trackStartedFor = null;
		});
	});
	// A known file starts on a track it's known for, after the defaults above, in the language of the family found on it
	// (followFamily); from then on the track is the viewer's.
	$effect(() => {
		const file = picked.file, rows = match.data;
		if (!file || !picked.fp || !rows || match.isLoading || probing || seriesId && seriesResult.isLoading || trackStartedFor === file) return;
		trackStartedFor = file;
		untrack(() => {
			// The family asked for (familyAsked), if the file is known for it on a track that can be read: else as for any file.
			const asked = rows.find((m) => String(m.entry.no) === familyAsked && m.audioTrack !== null && audio.some((a) => a.number === m.audioTrack));
			if (asked && asked.audioTrack !== audioTrack) { audioTrack = asked.audioTrack!; followTrack(); }
			else if (rows.length && !rows.some((m) => m.audioTrack === audioTrack || m.audioTrack === null)) {
				audioTrack = (rows.find((m) => audio.some((a) => a.number === m.audioTrack)) ?? rows[0]).audioTrack!;
				followTrack();
			} else followFamily();
		});
	});

	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		operation?.abort(); tried = false; defaultsFor = undefined; trackStartedFor = null; makingFor = null; redoTiming = false; beforeRow = null; selectedWork = null; seriesReviewed = false; referenceWarning = ''; measuredDuration = undefined;
		Object.assign(picked, { file: f, handle, fp: null });
		rememberVideo(handle);
		error = ''; declined = false;
		probing = true;
		try {
			const g = guessTitle(f.name);
			guessedTitle = g.found ? g.title : ''; guessedKind = g.kind; taggedTitles = [];
			guessedYear = g.year;
			guessedSeason = g.seasonNumber; guessedEpisode = g.episodeNumber;
			const [fp, id, foundAudio, foundSubs, duration, tags] = await Promise.all([
				fingerprint(f),
				fileKey(f).then(keyId),
				audioTracks(f).catch(() => []),
				readsTextTracks(f) ? mkvSubtitleTracks(f).catch(() => []) : Promise.resolve([]),
				videoDuration(f).catch(() => undefined),
				mediaTitles(f).catch(() => [])
			]);
			if (picked.file !== f) return;
			picked.fp = fp; fileKeyId = id; audio = foundAudio; subTracks = foundSubs;
			measuredDuration = duration;
			// Container title tags, cleaned like a filename; one stands in for the title when the filename has none.
			taggedTitles = [...new Set(tags.map(t => guessTitleText(t).title).filter(t => t && t !== guessedTitle))];
			if (!guessedTitle && taggedTitles.length) guessedTitle = taggedTitles.shift()!;
			takeDefaults();
		} catch (err) {
			// A file that can't be read (moved, or no longer readable) goes back to the drop zone, with why.
			if (picked.file === f) {
				error = err instanceof Error ? err.message : String(err);
				Object.assign(picked, { file: null, handle: null, fp: null });
				probing = false;
			}
		} finally {
			if (picked.file === f) probing = false;
		}
	}
	/** What the file's tracks and the work say, for chooseTracks (track-choice.ts), which takes the defaults below. */
	const originals = $derived((makingFor?.media?.titles ?? selectedWork?.metadata?.titles ?? series?.metadata?.titles ?? []).filter(t => t.native).map(t => t.language));
	// The languages Wikidata states the work was made in, which decide over its titles whether the spoken language is a
	// dub (likelyDub). A family's entry keeps titles only (identitySnapshot), so none is stated for a new version in it.
	const stated = $derived(makingFor ? [] : selectedWork?.metadata?.originalLanguages ?? series?.metadata?.originalLanguages ?? []);
	// The work's countries of origin, which choose between a simplified and a traditional Chinese track (spokenScript), in
	// the same order. A family's entry keeps titles but no countries (identitySnapshot), so its work is read for them, as
	// /get?work= reads its own: for a new version in it, else for the Found view's. Unknown while it loads, as they are
	// for a new file until its work is chosen. That query is heavy (the work's entries, their sources and credits), and
	// the countries change a choice only for a Chinese family in a file with a simplified and a traditional track
	// (hasScriptPair), so it is read only then; otherwise they stay unknown, which chooses the same.
	const familyEntry = $derived(makingFor ?? found?.entry);
	const familyWorkId = $derived(familyEntry?.lang === 'zh' && hasScriptPair(textChoices, 'zh') ? familyEntry.workId : undefined);
	const familyWork = useQuery(api.library.work, () => familyWorkId ? { id: familyWorkId, display: nativeLanguage.code } : 'skip');
	const familyMadeIn = (entry: { workId?: string }) =>
		familyWorkId && entry.workId && familyWork.data?.id === entry.workId ? (familyWork.data.metadata?.countries ?? []).map((c) => c.id) : [];
	const madeIn = $derived(makingFor ? familyMadeIn(makingFor) : (selectedWork?.metadata?.countries ?? series?.metadata?.countries ?? []).map((c) => c.id));
	const choiceInput = () => ({ audio, text: textChoices, spoken: SPOKEN, native: nativeLanguage.code, learning: learningLanguage.code, originals, stated, madeIn });
	// The matched family's versions, listed on Found, and whether the file has subtitles a better one could be made from
	// (better-version.ts): the notice says so above the buttons whenever it does, which counts as /watch having shown it.
	const foundLayers = useQuery(api.entries.layers, () => (found ? { entryId: found.entry._id } : 'skip'));
	const foundVersions = $derived(foundLayers.data?.sources ?? []);
	const betterTrack = $derived(found && foundLayers.data && audio.some((a) => a.number === audioTrack)
		? betterVersionTrack({ lang: found.entry.lang as SpokenLanguage, originals: (found.entry.media?.titles ?? []).filter(t => t.native).map(t => t.language), madeIn: familyMadeIn(found.entry), versions: foundVersions },
			{ audio, text: choiceInput().text }, { native: nativeLanguage.code, learning: learningLanguage.code }, SPOKEN)
		: null);
	$effect(() => { if (view === 'found' && found && betterTrack !== null) markNoticeSeen(found.entry._id); });
	// What this file can add a version of the matched family from (better-version.ts versionRows), listed on Found: its
	// full subtitle tracks in the family's language, the one a new job would take first and filled, then a subtitle file.
	const addable = $derived(found && foundLayers.data && audio.some((a) => a.number === audioTrack)
		? versionRows({ lang: found.entry.lang as SpokenLanguage, originals: (found.entry.media?.titles ?? []).filter(t => t.native).map(t => t.language), madeIn: familyMadeIn(found.entry), versions: foundVersions },
			{ audio, text: choiceInput().text }, { native: nativeLanguage.code, learning: learningLanguage.code }, SPOKEN)
		: []);
	// The spoken text the form held before a row opened it: Cancel puts it back, so the row's choice goes with its form
	// and the plain button, or another row, doesn't open on it.
	let beforeRow: { src: SubSource; chosen: boolean } | null = null;
	/** A new source in the family, from a row: its track or file is the spoken text, as if chosen on the form. The row
	 * pressed is what the form shows, even a track read before and found to have no dialogue, which the form says and
	 * Start waits on. A drop isn't held to the file row's `accept`: anything but a subtitle file (the video, say, which
	 * would be read whole as text) is left where it fell. */
	function makeFrom(row: NonNullable<typeof found>, spoken: { track: number } | { file: File }) {
		if ('file' in spoken && !isSubtitleFile(spoken.file)) return;
		makeInFamily(row, true);
		beforeRow ??= { src: srcSubs, chosen: spokenChosen };
		chooseSpoken('file' in spoken ? { kind: 'file', file: spoken.file } : { kind: 'track', number: spoken.track });
	}
	function cancelMaking() {
		if (beforeRow) {
			({ src: srcSubs, chosen: spokenChosen } = beforeRow);
			// The texts may have been read while the row held the spoken line, which was then not picked again: the line put
			// back is picked again now, with them, unless the viewer had chosen it, and the translation beside it.
			if (!spokenChosen) pickSpokenSubtitles();
			if (!trChosen) pickTranslation();
		}
		beforeRow = null; makingFor = null; redoTiming = false; separateFor = null;
	}
	/** The file's defaults, as on arrival: what the audio tracks say is spoken (a series' languages first, then the language
	 * the viewer is learning, then the tracks' own order, their own language last; a track that says only Chinese is the
	 * series' or learner's Chinese variety); else, when they don't say, the language the viewer is learning; else nothing,
	 * and the viewer chooses. Then the track and subtitles for it (pickDefaults). The viewer hasn't chosen the language. */
	function takeDefaults(preferred: SpokenLanguage[] = []) {
		const decided = chooseTracks({ ...choiceInput(), preferred }).lang;
		lang = decided.value; langRule = decided.rule; langTouched = false;
		pickDefaults();
	}
	function pickDefaults() {
		audioTrack = chooseTracks({ ...choiceInput(), lang }).audioTrack.value ?? 0;
		pickSubtitles();
	}
	function pickSubtitles() {
		trChosen = false; trLanguagePick = null;
		pickSpokenSubtitles();
		pickTranslation();
	}
	/** A dub's subtitles in its language are most likely a translation of the original, so it's transcribed unless the viewer chooses otherwise. */
	const dub = $derived(chooseSubtitles({ ...choiceInput(), lang }).dub);
	let spokenChosen = $state(false);
	// Whether the viewer chose the translation (a track, a file or none, or its language): then it isn't picked again.
	let trChosen = $state(false);
	/** The spoken subtitles the defaults choose, of the tracks other than a translation track the viewer chose. */
	function pickSpokenSubtitles() {
		spokenChosen = false;
		const translation = trChosen && trSubs.kind === 'track' ? trSubs.number : null;
		const src = chooseSubtitles({ ...choiceInput(), text: textChoices.filter((t) => t.number !== translation), lang }).srcSubs.value;
		srcSubs = src != null ? { kind: 'track', number: src } : { kind: 'none' };
	}
	/** The translation the defaults choose (translation subtitles are never in the spoken language: when that's the
	 * viewer's own, none is chosen for them), of the tracks other than the spoken line's: one track as both would be a
	 * learnsub translated by its own words. */
	function pickTranslation() {
		trChosen = false;
		const spoken = srcSubs.kind === 'track' ? srcSubs.number : null;
		const tr = chooseSubtitles({ ...choiceInput(), text: textChoices.filter((t) => t.number !== spoken), lang }).trSubs.value;
		trSubs = tr !== null ? { kind: 'track', number: tr } : { kind: 'none' };
	}
	// Choosing the work can settle whether this is a dub, or where it was made, which chooses between a simplified and a
	// traditional Chinese track, and the file's subtitles, once read, say what language and script each is in: all after
	// the file's defaults were picked. Unless the viewer has chosen them, the spoken subtitles and the translation are
	// picked again. The texts are read once a file, so this runs once for them. Not while making: Make took the choices
	// as they were when pressed, and the form shows what it took; if it stops there, the texts are applied then.
	const madeInScript = $derived(spokenScript(madeIn));
	$effect(() => { dub; madeInScript; textsRead; if (making) return; untrack(() => { if (!spokenChosen) pickSpokenSubtitles(); if (!trChosen) pickTranslation(); }); });
	/** The spoken subtitles the viewer chose (a row on Found counts): a default translation is chosen again beside them,
	 * since it was chosen leaving out the spoken track before. One chosen by hand stays, even on the same track. */
	function chooseSpoken(s: SubSource) {
		srcSubs = s; spokenChosen = true;
		if (!trChosen) pickTranslation();
	}
	/** The track chosen: its language (audioIn: its tag, read with its title where the tag says only Chinese), if a spoken
	 * one, is what's spoken, unless the language chosen fits it already (audioFits: a track that says only Chinese leaves
	 * Mandarin or Cantonese as it is). An untagged track leaves the language. A language the track set is no longer the one
	 * a series or the defaults chose (langRule), so a series' word no longer holds back the caution. Then the family the
	 * track is found in, if any, has its say (followFamily). */
	function followTrack() {
		const current = audio.find((a) => a.number === audioTrack), language = current ? audioIn(current) : '';
		if (!(current && lang && audioFits(current, lang)) && isSpoken(language) && language !== lang) { lang = language; langRule = 'track'; pickSubtitles(); }
		followFamily();
	}
	/** The language of the family the track chosen is found in (`found`), where the track fits it (audioFits) and it isn't
	 * the language already: a family on the file is stronger evidence than a guess from the viewer's profile or a series,
	 * so Found shows the language beside the entry it is in (design part 1: a Cantonese learner's file known as a Mandarin
	 * learnsub showed "Cantonese" beside the Mandarin entry, as a track that says only Chinese fits both). Making a new
	 * version in the family takes its language anyway (makeInFamily); a file known for nothing is left as it is. */
	function followFamily() {
		const current = audio.find((a) => a.number === audioTrack), family = found?.entry.lang;
		if (current && isSpoken(family) && family !== lang && audioFits(current, family)) { lang = family; langRule = 'family'; pickSubtitles(); }
	}
	/** The language chosen from the list, and the track for it (track-choice.ts trackForChosen: this one if it fits and no
	 * other names the language, else the one that does or fits, else this one, as when correcting a mis-tagged track). */
	function followLanguage() {
		langTouched = true;
		if (lang) audioTrack = trackForChosen(audio, audioTrack, lang);
		pickSubtitles();
	}
	/** The translation subtitles' language: the viewer's choice, else what the track's tag or name, a file's name or the
	 * text says (text-language.ts), else the viewer's own. */
	let trLanguagePick = $state<string | null>(null);
	const trLanguage = $derived.by(() => {
		const s = trSubs;
		if (trLanguagePick && isTranslationLanguage(trLanguagePick)) return trLanguagePick;
		if (s.kind === 'none') return nativeLanguage.code;
		const t = s.kind === 'track' ? textTracks.find(t => t.number === s.number) : undefined, text = subText(s);
		return subtitleLanguage({ tag: t?.language, name: t?.name, fileName: s.kind === 'file' ? s.file.name : undefined },
			text ? dialogueTexts(text) : undefined, nativeLanguage.code);
	});
	// "Translated into": the viewer's own language, then the browser's others in its order (native-language.svelte.ts
	// ownLanguages), then the rest by name in the site's language (language-order.ts ownFirst).
	const translationLanguages = $derived(ownFirst((i18n.tag, LANGUAGES.filter((code) => code !== lang)).sort((a, b) => languageName(a).localeCompare(languageName(b), displayLocales())), ownLanguages(), (code) => code));

	/** A subtitle track's label, its language named by what the track is (design part 2): as its text was read, where that
	 * decides between Chinese and Cantonese (textChoices, trackLanguage), else as its tag or name says, not the raw tag;
	 * its name left out where it only names that language over again (track-choice.ts repeatsLanguage: "#6 · English"). */
	const trackLabel = (track: MkvSubTrack) => {
		const choice = textChoices.find((c) => c.number === track.number) ?? { ...track, name: track.name ?? '' };
		const code = trackLanguage(choice), language = languageName(code);
		return t('make.get.track', { number: track.number, language, name: track.name ?? '', named: repeatsLanguage(track.name, code, language) ? 'no' : 'yes', forced: track.isForced ? 'yes' : 'no' });
	};
	const subValue = (s: SubSource) => (s.kind === 'track' ? `t${s.number}` : s.kind === 'file' ? 'file' : 'none');
	const setSub = (side: 'src' | 'tr', v: string) => {
		const s: SubSource = v.startsWith('t') ? { kind: 'track', number: +v.slice(1) } : { kind: 'none' };
		if (s.kind === 'track' && textTracks.some(t => t.number === s.number && unusable(side, t))) return;
		if (side === 'src') chooseSpoken(s);
		else { trSubs = s; trLanguagePick = null; trChosen = true; }
	};
	const setSubFile = (side: 'src' | 'tr', file: File) => {
		if (side === 'src') chooseSpoken({ kind: 'file', file });
		else { trSubs = { kind: 'file', file }; trLanguagePick = null; trChosen = true; }
	};

	// A summary that can't be made is left out: it's only for problem reports.
	const streams = (file: File, sources: { src: SubSource; tr: SubSource }) => {
		try {
			return streamSummary({ file, seconds: measuredDuration, audio, subtitles: subTracks, probed: readsTextTracks(file),
				spoken: sources.src, translation: sources.tr });
		} catch { return undefined; }
	};
	watchErrors('get', () => [error, referenceWarning]);
	provide('get', () => picked.file ? {
		jobId: madeJob,
		files: error ? held : undefined, // the subtitles go along when making failed
		data: { file: picked.file, fp: picked.fp, view, probing, lang, audioTrack, trLanguage, seriesId, makingFor: makingFor?.no, addingTo: addingTo ? addTo?._id ?? null : undefined, streams: streams(picked.file, { src: srcSubs, tr: trSubs }),
			work: selectedWork && { chosen: selectedWork.title, workId: selectedWork.workId, ...selectedWork.draft },
			offer: offer.data?.kind, open: open.data, extract: making ? { step: extract.step, done: extract.done, total: extract.total } : undefined,
			separate: separateFor === picked.file, match: match.data?.map((m) => ({ no: m.entry.no, audioTrack: m.audioTrack, compatible: m.compatible })), error, referenceWarning }
	} : undefined);

	function put(url: string, body: Blob, onProgress: (f: number) => void, signal: AbortSignal) {
		return new Promise<void>((resolve, reject) => {
			if (signal.aborted) return reject(new DOMException(t('make.get.uploadCancelled'), 'AbortError'));
			const x = new XMLHttpRequest();
			const abort = () => x.abort();
			const finish = (error?: Error) => { signal.removeEventListener('abort', abort); error ? reject(error) : resolve(); };
			signal.addEventListener('abort', abort, { once: true });
			x.open('PUT', url);
			x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
			x.onload = () => finish(x.status >= 200 && x.status < 300 ? undefined : new Error(t('make.get.uploadFailedStatus', { status: x.status })));
			x.onerror = () => finish(new Error(t('make.get.uploadFailed')));
			x.onabort = () => finish(new DOMException(t('make.get.uploadCancelled'), 'AbortError'));
			x.send(body);
		});
	}

	/** The `signs` input: the signs of the subtitles chosen and of every other text track read, a set a language
	 * (signs.ts chooseSigns), each on the timeline of the input it came from. None found, or any failure, is none. */
	function filmSigns(subs: Partial<Record<'src' | 'tr', { text: string }>>, sources: { src: SubSource; tr: SubSource }, read: Map<number, string>,
		srcLanguage: string, translation: string): Blob | undefined {
		try {
			const reference = subs.src && analyseSubtitles(subs.src.text).times;
			const candidates: { language: string; from: SignsFrom; text: string }[] = [];
			if (subs.src) candidates.push({ language: srcLanguage, from: 'src_subs', text: subs.src.text });
			if (subs.tr) candidates.push({ language: translation, from: 'tr_subs', text: subs.tr.text });
			const chosen = [sources.src, sources.tr].flatMap((s) => (s.kind === 'track' ? [s.number] : []));
			for (const track of textTracks) {
				const text = read.get(track.number);
				if (text !== undefined && !chosen.includes(track.number)) candidates.push({ language: trackLanguage(track), from: 'audio', text });
			}
			const input = chooseSigns(candidates.map(({ language, from, text }) => {
				try { return { language, from, signs: signsOf(text, reference) }; } catch { return { language, from, signs: [] }; }
			}));
			const json = JSON.stringify(input);
			return !Object.keys(input).length || new TextEncoder().encode(json).length > SIGNS_BYTES ? undefined : new Blob([json], { type: 'application/json' });
		} catch {
			return undefined;
		}
	}

	/** Adds the subtitles and gloss chosen to the version chosen (addTo), as /watch adds one: a gloss alone is admitted at
	 * once; subtitles, with a gloss or not, are uploaded and then started. Each at the high shown, as make's job is. */
	async function add() {
		const version = addTo, opening = openedNow, file = picked.file!, fp = picked.fp!, handle = picked.handle;
		if (!version || !opening || 'error' in opening || !makingFor) return;
		const shown = offer.data, choice = shown?.kind === 'credit' ? topUpChoice : null, topUpKey = crypto.randomUUID();
		const made = gloss, tr = trSubs, translationLanguage = trLanguage, { key, srcChars, cues } = opening;
		const family = { lang: makingFor.lang, minutes: makingFor.minutes };
		operation?.abort(); const active = operation = new AbortController();
		error = ''; declined = false;
		if (open.data && !open.data.jobs) return void (error = t(open.data.upgrading ? 'error.make.upgrading' : 'error.make.off'));
		if (tr.kind !== 'none' && !fitsAsTranslation(translationLanguage, family.lang)) return void (error = t('error.make.badSubtitleLanguage'));
		const tab = checkoutTab(choice);
		making = true; held = []; madeJob = undefined;
		extract = extractStart();
		let jobId: Id<'jobs'> | undefined, started = false;
		const cancel = async () => {
			if (jobId && !started) await client.mutation(api.jobs.cancelUpload, { jobId, key }).catch(() => {});
		};
		const abort = () => { void cancel(); };
		active.signal.addEventListener('abort', abort, { once: true });
		const step = (name: string, done: number, total: number, unitKey: string) => { if (!active.signal.aborted) Object.assign(extract, { step: name, done, total, unitKey }); };
		try {
			let text: string | undefined;
			if (tr.kind !== 'none') {
				const read = readText(tr);
				text = typeof read === 'string' ? read : tr.kind === 'file' ? await tr.file.text()
					: (await mkvSubtitles(file, [tr.number], (f) => step('readingSubs', Math.round(f * 100), 100, 'percent'), undefined, active.signal)).get(tr.number)!.file;
				held = [{ name: `tr-${tr.kind === 'file' ? tr.file.name : `track-${tr.number}.txt`}`, text }];
			}
			if (active.signal.aborted) return;
			// As make: never above the high Start was pressed on.
			const trChars = text === undefined ? 0 : analyseSubtitles(text).chars;
			const now = await client.query(api.economy.offer, { ...family, srcChars, trChars, hasSrcSubs: false, hasTrSubs: text !== undefined, addition: true, gloss: !!made });
			if (active.signal.aborted) return;
			if (now.kind === 'signIn' || now.kind === 'paid' && (shown?.kind !== 'paid' && shown?.kind !== 'credit' || now.high > shown.high)
				|| now.kind === 'credit' && (!choice || shown?.kind !== 'credit' || now.high > shown.high || now.balance + choice.amount < now.high))
				return void (making = false);
			if (now.kind === 'credit') await topUp(client, choice!, { key: topUpKey, tab, covers: now.high, signal: active.signal });
			const upTo = shown?.kind === 'paid' || shown?.kind === 'credit' ? shown.high : 0;
			const glossed = made ? { target: made.language, ...(made.region && { targetRegion: made.region }) } : null;
			const to = { sourceId: version._id as Id<'sources'>, fp, size: file.size, key, srcChars };
			if (text === undefined) {
				jobId = await client.mutation(api.jobs.addTranslation, { ...to, ...glossed!, upTo });
				started = true; // admitted
			} else jobId = await client.mutation(api.jobs.addTranslation, { ...to, trChars,
				...(glossed ? { ...glossed, trLanguage: translationLanguage } : { target: translationLanguage, kind: 'subtitles' as const }) });
			madeJob = jobId;
			rememberKey(`job:${jobId}`, key); // the job page opens the result without asking for the video
			await rememberJobVideo(jobId, handle);
			if (active.signal.aborted) return;
			if (text !== undefined) {
				// The subtitles' signs go with them, on their timeline (signs.ts), as /watch sends them; none, or any failure
				// reading or uploading them, is none, and never stops the addition.
				let signs: Blob | undefined;
				try {
					const found = signsOf(text, cues), input: SignsInput = { [translationLanguage]: { from: 'tr_subs', signs: found } };
					const json = JSON.stringify(input);
					if (found.length && new TextEncoder().encode(json).length <= SIGNS_BYTES) signs = new Blob([json], { type: 'application/json' });
				} catch { /* none */ }
				const body = new Blob([text], { type: 'text/plain' }), total = (body.size + (signs?.size ?? 0)) / 1e6;
				let sent = 0;
				const upload = async (role: 'tr_subs' | 'signs', blob: Blob) => {
					const { url } = await client.mutation(api.jobs.uploadUrl, { jobId: jobId!, key, role, bytes: blob.size });
					await put(url, blob, (f) => step('uploading', +(sent + (f * blob.size) / 1e6).toFixed(1), +total.toFixed(1), 'mb'), active.signal);
					sent += blob.size / 1e6;
				};
				await upload('tr_subs', body);
				if (signs) try { await upload('signs', signs); } catch (err) { if (active.signal.aborted) throw err; }
				await client.mutation(api.jobs.start, { jobId, key, upTo });
				started = true;
			}
			if (!active.signal.aborted) goto(`/job/${jobId}`);
		} catch (err) {
			if (!active.signal.aborted) {
				making = false;
				error = err instanceof TopUpCancelled ? '' : errorText(err);
				declined = (err as { data?: { code?: unknown } }).data?.code === 'make.cardDeclined';
			}
		} finally {
			tab?.close();
			active.signal.removeEventListener('abort', abort);
			await cancel();
		}
	}

	async function make() {
		if (blocked || !lang) {
			tried = true;
			await tick();
			[...document.querySelectorAll<HTMLElement>('.needs')].find((e) => e.offsetParent)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
			return;
		}
		const family = makingFor;
		if (glossSame) {
			sameAsked = true;
			await tick();
			document.querySelector('.same-language')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
			return;
		}
		sameAsked = false;
		if (addingTo) return add();
		const file = picked.file!, fp = picked.fp!, handle = picked.handle;
		const selectedAudioTrack = audioTrack;
		const selectedLang = lang;
		const selectedTitle = family?.title ?? selectedWork!.title;
		const identity = family ? undefined : structuredClone($state.snapshot(selectedWork!.draft)), durationMinutes = minutes;
		const sources = { src: srcSubs, tr: trSubs };
		const shown = offer.data; // what Start was pressed on
		const topUpKey = crypto.randomUUID(), choice = shown?.kind === 'credit' ? topUpChoice : null; // one top-up for this press of Start
		// The gloss's language and the region in whose words it is made, or none, read once as Make is pressed, as the gloss
		// row shows them then: everything below sends these, so what is made, and priced, is what was said. Its tags are
		// only of a language's own regions (glossLanguages), as jobs.create requires, and would refuse after the top-up.
		const made = gloss, translationLanguage = trLanguage;
		operation?.abort(); const active = operation = new AbortController();
		error = ''; declined = false;
		if (open.data && !open.data.jobs) return void (error = t(open.data.upgrading ? 'error.make.upgrading' : 'error.make.off'));
		if (open.data && !open.data.transcribe && sources.src.kind === 'none')
			return void (error = t('error.make.transcribeOff'));
		// Translation subtitles in the spoken language (a track read as the spoken language and chosen as the translation)
		// aren't a translation, and jobs.create refuses them: said here, before Make tops up, creates or uploads anything.
		if (sources.tr.kind !== 'none' && !fitsAsTranslation(translationLanguage, selectedLang))
			return void (error = t('error.make.badSubtitleLanguage'));
		const tab = checkoutTab(choice); // before anything is awaited, while it's still the press
		making = true; held = []; madeJob = undefined;
		extract = extractStart(); // a retry starts its progress afresh
		let jobId: Id<'jobs'> | undefined, key: string | undefined, started = false;
		const cancel = async () => {
			if (jobId && key && !started) await client.mutation(api.jobs.cancelUpload, { jobId, key }).catch(() => {}); // server expiry covers a lost connection
		};
		const abort = () => { void cancel(); };
		active.signal.addEventListener('abort', abort, { once: true });
		const step = (name: string, done: number, total: number, unitKey: string) => { if (!active.signal.aborted) Object.assign(extract, { step: name, done, total, unitKey }); };
		try {
			// A new source is sealed with the family key, which this file opens the family with.
			const access = family ? await familyAccess(client, family._id, file, fp) : null;
			key = access?.key ?? await fileKey(file);
			if (active.signal.aborted) return;
			// Subtitles: what was read for the offer; tracks it couldn't read, in one pass over the file now.
			const already = { src: readText(sources.src), tr: readText(sources.tr) };
			const read = tracksRead?.file === file && 'texts' in tracksRead ? tracksRead.texts : new Map<number, string>();
			const numbers = (['src', 'tr'] as const).flatMap((side) => {
				const s = sources[side];
				return s.kind === 'track' && typeof already[side] !== 'string' ? [s.number] : [];
			});
			const fromMkv = numbers.length
				? await mkvSubtitles(file, numbers, (f) => step('readingSubs', Math.round(f * 100), 100, 'percent'), undefined, active.signal)
				: new Map();
			const subs: Partial<Record<'src' | 'tr', { text: string }>> = {};
			for (const side of ['src', 'tr'] as const) {
				const s = sources[side], text = already[side];
				if (s.kind === 'track') {
					subs[side] = { text: typeof text === 'string' ? text : fromMkv.get(s.number)!.file };
				} else if (s.kind === 'file') {
					subs[side] = { text: typeof text === 'string' ? text : await s.file.text() };
				}
			}
			held = (['src', 'tr'] as const).flatMap((side) => {
				const s = sources[side], text = subs[side]?.text;
				return text === undefined ? [] : [{ name: `${side}-${s.kind === 'file' ? s.file.name : s.kind === 'track' ? `track-${s.number}.txt` : ''}`, text }];
			});
			if (active.signal.aborted) return;
			// The high shown is a promise (the debit never exceeds it): if the subtitles cost more than the offer Start was
			// pressed on (tracks read only now, or rates changed), or now need credit or signing in, stop, so the offer line
			// shows the new figure and Start accepts it.
			const counts = { srcChars: subs.src ? analyseSubtitles(subs.src.text, subs.tr?.text).chars : 0,
				trChars: subs.tr ? analyseSubtitles(subs.tr.text, subs.src?.text).chars : 0 };
			const now = await client.query(api.economy.offer, { lang: selectedLang, minutes: durationMinutes, ...counts,
				hasSrcSubs: sources.src.kind !== 'none', hasTrSubs: sources.tr.kind !== 'none', ...(!made && { gloss: false }) });
			if (active.signal.aborted) return;
			if (now.kind === 'signIn' || now.kind === 'paid' && (shown?.kind !== 'paid' && shown?.kind !== 'credit' || now.high > shown.high)
				|| now.kind === 'credit' && (!choice || shown?.kind !== 'credit' || now.high > shown.high || now.balance + choice.amount < now.high))
				return void (making = false);
			// Not enough credit: the top-up chosen beside Start, made now, before any work; Start goes no further without it.
			if (now.kind === 'credit') await topUp(client, choice!, { key: topUpKey, tab, covers: now.high, signal: active.signal });
			const s = streams(file, sources), summary = s && { streams: s };
			jobId = await client.mutation(api.jobs.create, {
				fp, size: file.size, lang: selectedLang, title: selectedTitle,
				minutes: durationMinutes, key, audioTrack: selectedAudioTrack, formatVersion: LAYERS_VERSION,
				...(identity && { identity }), ...(family && access && { entryId: family._id, anchorOffsetSeconds: access.offset }),
				...(made ? { target: made.language, ...(made.region && { targetRegion: made.region }) } : { gloss: false as const }),
				...(sources.tr.kind !== 'none' && { trLanguage: translationLanguage }),
				...(subs.src && { srcChars: counts.srcChars }), ...(subs.tr && { trChars: counts.trChars }), ...summary
			});
			madeJob = jobId;
			rememberKey(`job:${jobId}`, key); // for the job page, when it's opened again without the video
			await rememberJobVideo(jobId, handle);
			if (active.signal.aborted) return;
			// A new source registers no reference: a family's comes from a file that opens it (the first registration stays).
			if (compatibility.data?.retention && !family) {
				try {
					step('readingReference', 0, 100, 'percent');
					const profile = await probeMedia(file, selectedAudioTrack);
					const reference = await fingerprintAudio(file, profile, undefined, p => step('readingReference', Math.round(p * 100), 100, 'percent'), active.signal);
					if (active.signal.aborted) return;
					await client.action(api.compatibility.registerJob, { jobId, key, profile, reference });
				} catch (err) {
					if (active.signal.aborted) return;
					referenceWarning = t('make.get.referenceWarning');
				}
			}
			if (active.signal.aborted) return;

			const ogg = await extractAudio(file, selectedAudioTrack, (f) => step('extractingAudio', Math.round(f * durationMinutes), durationMinutes, 'minutes'), active.signal);
			if (active.signal.aborted) return;
			const uploads: [string, Blob][] = [
				['audio', ogg],
				...Object.entries(subs).map(([side, s]) => [`${side}_subs`, new Blob([s!.text], { type: 'text/plain' })] as [string, Blob])
			];
			const signs = filmSigns(subs, sources, read, selectedLang, translationLanguage);
			const total = (uploads.reduce((a, [, b]) => a + b.size, 0) + (signs?.size ?? 0)) / 1e6;
			let sent = 0;
			const upload = async (role: 'audio' | 'src_subs' | 'tr_subs' | 'signs', blob: Blob) => {
				const { url } = await client.mutation(api.jobs.uploadUrl, { jobId: jobId!, key: key!, role, bytes: blob.size });
				await put(url, blob, (f) => step('uploading', +(sent + (f * blob.size) / 1e6).toFixed(1), +total.toFixed(1), 'mb'), active.signal);
				sent += blob.size / 1e6;
			};
			for (const [role, blob] of uploads) await upload(role as 'audio' | 'src_subs' | 'tr_subs', blob);
			// Signs are extra: one that can't be uploaded leaves the job without them (a signs input never written is read as
			// none), never stops it.
			if (signs) try { await upload('signs', signs); } catch (err) { if (active.signal.aborted) throw err; }
			// start admits it again, minutes later: never at a high above the one accepted here (0: shown free). If the cost
			// rose meanwhile it refuses (make.costChanged): the error shows, the offer line has the new figure, and the
			// upload is cancelled (finally).
			await client.mutation(api.jobs.start, { jobId, key, upTo: shown?.kind === 'paid' || shown?.kind === 'credit' ? shown.high : 0 });
			started = true;
			if (!active.signal.aborted) goto(`/job/${jobId}`);
		} catch (err) {
			if (!active.signal.aborted) {
				making = false;
				error = err instanceof TopUpCancelled ? '' : errorText(err);
				declined = (err as { data?: { code?: unknown } }).data?.code === 'make.cardDeclined';
			}
		} finally {
			tab?.close();
			active.signal.removeEventListener('abort', abort);
			await cancel();
		}
	}
</script>

{#snippet languageSelect(id: string)}
	<select {id} bind:value={lang} onchange={followLanguage} disabled={!!makingFor} class:needs={!lang} aria-invalid={!lang}>
		{#if !lang}<option value={null}>{t('make.get.choose')}</option>{/if}
		{#each spokenOptions as group, i (group[0])}{#if i}<hr />{/if}{#each group as code (code)}<option value={code}>{spokenName(code)}</option>{/each}{/each}
	</select>
{/snippet}
{#snippet audioSelect(id: string)}
	<select {id} bind:value={audioTrack} onchange={followTrack} disabled={!!makingFor}>
		{#each audio as a (a.number)}{@const title = audioTitle(a, audio)}<option value={a.number}>{t('make.get.audioTrack', { number: a.number, language: audioName(a), channels: a.channels })}{title ? ` · ${title}` : ''}</option>{/each}
	</select>
{/snippet}

<div class="mast measure">
	<h1>{t(`make.get.title.${makingFor && view === 'new' ? 'found' : view === 'new' && unknownAs === 'track' ? 'track' : view}`)}</h1>
	{#if view === 'choose'}<h2 class="insert">{t('make.get.insert')}</h2>{/if}
	{#if !makingFor || view !== 'new'}
	<p class="intro">
		{#if view === 'found'}{t('make.get.intro.found')}
		{:else if view === 'new'}{t(`make.get.intro.${unknownAs}`)}
		{:else if view === 'making'}{t('make.get.intro.making')}
		{:else}{t('make.get.intro.choose')}{/if}
	</p>
	{/if}
	{#if view === 'choose'}
	<details class="why small">
		<summary>{t('make.get.why.summary')}</summary>
		<p>{t('make.get.why.body')}</p>
	</details>
	{/if}
</div>

{#if seriesId && !seriesResult.isLoading}
	{#if series}<p class="measure"><strong>{t('make.get.addingToSeries')}</strong> <a href={`/library/${series.id}`}>{series.title}</a>{#if series.metadata}<OtherTitles metadata={series.metadata} shown={series.title} />{/if} · <a href="/get">{t('make.get.chooseDifferent')}</a></p>
	{:else}<p class="error measure" role="alert">{#each t('make.get.seriesFailed', { library: '\u0001', different: '\u0002' }).split(/([\u0001\u0002])/) as part}{#if part === '\u0001'}<a href="/listings">{t('make.get.chooseSeries')}</a>{:else if part === '\u0002'}<a href="/get">{t('make.get.chooseDifferentLower')}</a>{:else}{part}{/if}{/each}</p>{/if}
{/if}

{#if error}<p class="error">{#if declined}<CardDeclined />{:else}{error}{/if} <ReportButton category="job" detail={error} /></p>{/if}

{#if view === 'choose'}
	<section class="measure pick">
		<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
			<b>{seriesId ? t('make.get.chooseEpisode') : t('make.get.chooseFilm')}</b>
			<span>{t('make.get.dropHere', { languages: spokenNames })}</span>
		</DropZone>
	</section>
{:else if view === 'lookup'}
	<section class="measure">
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('make.get.reading')}</p>
		<p class="dim small" style="margin-top:8px">{picked.file?.name}</p>
	</section>
{:else if view === 'found' && found}
	<dl class="facts">
		<dt>{t('make.get.yourFile')}</dt><dd>{picked.file?.name}</dd>
		<dt><label for="found-lang">{t('make.get.spokenLanguage')}</label></dt><dd>{@render languageSelect('found-lang')}</dd>
		{#if audio.length}<dt><label for="found-audio">{t('make.get.audio')}</label></dt><dd>{@render audioSelect('found-audio')}</dd>{/if}
		<dt>{t('make.get.matchedEntry')}</dt><dd><a href={found.entry.workId ? titleHref(found.entry.workId, found.entry.no) : `/entry/${found.entry.no}`}>{entryNo(found.entry.no)} · {found.entry.title}</a>{#if found.entry.media}<OtherTitles metadata={found.entry.media} shown={found.entry.title} />{/if}
			{#each foundVersions as version (version._id)}<div class="version"><LevelMark level={version.level} />{versionLabel(version)}</div>{/each}</dd>
		<dt>{t('make.get.wordsTimed')}</dt><dd>{fmtN(found.entry.words)}</dd>
		{#if betterTrack === null && addable.length}<dt>{t('make.get.subsIn', { language: spokenName(found.entry.lang, 'short') })}</dt><dd>{@render versionRowList(found)}</dd>{/if}
	</dl>
	<!-- What this file can add a version from (addable), each opening the form on it. With the notice, its sentence heads
	     them and the track's row is the one filled: Watch it is drawn as the others are (mockup 4). Make another
	     version opens the same form a track's row does, so it is left out while one is listed. -->
	{#snippet versionRowList(row: NonNullable<typeof found>)}
		<div class="version-rows">{#each addable as r (r.kind === 'track' ? r.number : 'file')}
			{#if r.kind === 'track'}{@const track = textTracks.find((x) => x.number === r.number)}
				{#if track}<button class="btn small" class:alt={!r.filled} type="button" data-row="t{r.number}" onclick={() => makeFrom(row, { track: r.number })}>{trackLabel(track)}</button>{/if}
			{:else}<span data-row="file"><DropZone inline accept=".srt,.ass,.ssa,.vtt" onfiles={(fs) => makeFrom(row, { file: fs[0] })}>{t('make.get.addFile')}</DropZone></span>{/if}
		{/each}</div>
	{/snippet}
	{#if betterTrack !== null}<div class="notice-gap"><BetterVersionNotice language={found.entry.lang}>{@render versionRowList(found)}</BetterVersionNotice></div>
	{/if}
	<div class="actions" class:section={betterTrack === null} class:after-notice={betterTrack !== null}>
		<a class="btn" class:alt={betterTrack !== null} href="/watch?entry={found.entry.no}">{t('make.get.watch')}</a>
		{#if audio.some((a) => a.number === audioTrack) && !addable.some((r) => r.kind === 'track')}<button class="btn alt" type="button" onclick={() => makeInFamily(found)}>{t('make.get.makeAnother')}</button>{/if}
		<button class="btn alt" type="button" onclick={() => Object.assign(picked, { file: null, handle: null, fp: null })}>{t('make.get.chooseAnother')}</button>
	</div>
	{#if found.compatible && audio.some((a) => a.number === audioTrack)}<p class="small"><button class="linkbtn" type="button" onclick={() => { separateFor = picked.file; }}>{t('make.get.notMyVideo')}</button></p>{/if}
{/if}
{#if formMounted}
	<div hidden={view !== 'new'}>
	{#if series && seriesCheck && !makingFor}
		{#if seriesCheck.blocking}<p class="error measure needs" role="alert">{seriesCheck.blocking}</p>
		{:else if seriesCheck.warnings.length && !seriesReviewed}
			<div class="notice measure needs"><h3>{t('make.get.checkFile')}</h3>{#each seriesCheck.warnings as warning}<p>{warning}</p>{/each}<button type="button" class="btn small" onclick={() => { seriesReviewed = true; }}>{t('make.get.useSeriesAnyway')}</button></div>
		{:else}<p class="small dim measure">{t('make.get.seriesRead')}</p>{/if}
	{/if}
	{#if seriesReady && (!makingFor || formKeptFor === picked.file)}
	<div hidden={!!makingFor}>
	{#key picked.file}
		<IdentityPicker initialKind={series ? 'series' : titleAsked?.kind ?? guessedKind} initialTitle={(series ?? titleAsked)?.title ?? guessedTitle} alternateTitles={series || titleAsked ? [] : taggedTitles} initialYear={series || titleAsked ? (series ?? titleAsked)!.metadata?.years[0] : guessedYear} initialExistingId={(series ?? titleAsked)?.id as Id<'works'> | undefined} initialSeasonNumber={seriesCheck ? seriesCheck.seasonNumber : guessedSeason} initialEpisodeNumber={seriesCheck ? seriesCheck.episodeNumber : guessedEpisode} attention={tried} bind:missing={identityMissing} durationSeconds={measuredDuration} searchLanguage={lang ?? undefined} locale={nativeLanguage.code} onselect={(selection) => { selectedWork = selection; }} />
	{/key}
	</div>
	{/if}
	{#if (view === 'new' || view === 'found' && matchAssessing) && !makingFor && selectedWork?.workId && picked.file && picked.fp && lang}<MatchCandidates file={picked.file} fp={picked.fp} lang={lang} track={audioTrack} workId={selectedWork.workId} check={separateFor !== picked.file && !isSecondaryTrack(audio.find((a) => a.number === audioTrack) ?? {})} bind:assessing={matchAssessing} onmatch={(no) => goto(`/watch?entry=${no}`)} />{/if}
	<form class="facts form" onsubmit={(e) => { e.preventDefault(); make(); }}>
		<span class="dt">{t('make.get.yourFile')}</span><span class="dd">{t('make.get.fileMinutes', { name: picked.file?.name ?? '', minutes })}</span>
		{#if makingFor}<span class="dt">{t('make.get.matchedEntry')}</span><span class="dd"><a href={makingFor.workId ? titleHref(makingFor.workId, makingFor.no) : `/entry/${makingFor.no}`}>{entryNo(makingFor.no)} · {makingFor.title}</a>{#if makingFor.media}<OtherTitles metadata={makingFor.media} shown={makingFor.title} />{/if}
			<!-- Adding to a version: which, where there's a choice (the first in the viewer's order unless they choose). -->
			{#if addingTo && addableVersions.length > 1 && addTo}<span class="version-pick"><select aria-label={t('make.get.matchedEntry')} value={addTo._id} onchange={(e) => { versionPick = e.currentTarget.value; }}>
				{#each addableVersions as version (version._id)}<option value={version._id}>{versionLabel(version)}</option>{/each}</select></span>
			{:else if addingTo && addTo}<span class="version"><LevelMark level={addTo.level} />{versionLabel(addTo)}</span>{/if}
			{#if addingTo && familyLayers.data && !addTo}<span class="error small needs" style="display:block">{t('error.make.glossInProgress')}</span>{/if}
			{#if openedNow && 'error' in openedNow}<span class="error small needs" style="display:block">{openedNow.error}</span>{/if}</span>
			<span class="dt"></span><span class="dd"><label class="small"><input type="checkbox" bind:checked={redoTiming} /> {t('make.get.redoTiming')}</label></span>{/if}
		<label class="dt" for="lang">{t('make.get.spokenLanguage')}</label>
		<span class="dd">
			{@render languageSelect('lang')}
			{#if langUnknown}<span class="caution small" style="display:block"><i aria-hidden="true">!</i> {t('make.get.languageUnknown')}</span>{/if}
		</span>
		<label class="dt" for="audio">{t('make.get.audio')}</label>
		<span class="dd">
			{#if audio.length}
				{@render audioSelect('audio')}
				{#if tooShort}<span class="error small needs" style="display:block">{t('error.make.tooShort')}</span>{/if}
			{:else}<span class="error needs">{t('make.get.noAudio')}</span>{/if}
		</span>
		{#each [['src', lang ? t('make.get.subsIn', { language: spokenName(lang, 'short') }) : t('make.get.subsSpoken')], ['tr', t('make.get.subsTranslation')]] as const as [side, label] (side)}
			{#if side === 'tr' || !addingTo}
			{@const cur = side === 'src' ? srcSubs : trSubs}
			<label class="dt" for="subs-{side}">{label}</label>
			<span class="dd">
				{#if cur.kind === 'file'}
					{cur.file.name} · <button type="button" class="linkbtn" onclick={() => setSub(side, 'none')}>{t('make.get.remove')}</button>
				{:else}
					<select id="subs-{side}" value={subValue(cur)} onchange={(e) => setSub(side, e.currentTarget.value)}>
						{#each textTracks as track (track.number)}{@const a = trackAnalyses[side].get(track.number)}<option value="t{track.number}" disabled={unusable(side, track)}>{trackLabel(track)}{a ? ` · ${fmtN(a.dialogue)} ${t('make.unit.lines', { n: a.dialogue })}` : ''}{unusable(side, track) ? t('make.get.notFullDialogue') : ''}</option>{/each}
						<option value="none">{side === 'src' ? t('make.get.noneTranscribe') : t('make.get.none')}</option>
					</select>
					<DropZone inline accept=".srt,.ass,.ssa,.vtt" onfiles={(fs) => setSubFile(side, fs[0])}>{t('make.get.addFile')}</DropZone>
				{/if}
				{#if chosen[side]}{@const a = chosen[side]}
					<details class="analysis small" class:dim={a.dialogue} class:error={!a.dialogue} class:needs={!a.dialogue}>
						<summary>{fmtN(a.dialogue)} {t('make.unit.lines', { n: a.dialogue })}{a.dialogue ? ` · ${clock(a.start / 1000)}–${clock(a.end / 1000)}` : t('make.get.notFullDialogue')}</summary>
						<ul>
							{#each a.styles as s (s.name)}
								<li>{s.name} · {fmtN(s.lines)}{#if s.joined !== undefined} → {fmtN(s.joined)}{/if} · {t('make.get.styleRole', { role: s.role })}</li>
							{/each}
						</ul>
					</details>
				{/if}
				{#if side === 'src' && srcSubs.kind === 'none' && open.data?.jobs && !open.data.transcribe}<!-- when jobs are closed, that notice says why -->
					<span class="error small needs" style="display:block">{t('make.get.transcribeOffNeedSubs')}</span>
				{:else if side === 'src' && srcSubs.kind === 'none' && !dub && !spokenChosen}
					<span class="caution small">
						<i aria-hidden="true">!</i> {t('make.get.noSpokenTrack')}</span>
				{:else if side === 'src' && dub && srcSubs.kind !== 'none'}
					<span class="caution small" style="display:block"><i aria-hidden="true">!</i> {t('make.get.dubSubtitles')}</span>
				{:else if side === 'tr' && trSubs.kind !== 'none'}
					<span class="small" style="display:block"><label for="tr-language">{t('site.listings.translatedInto')}</label> <select id="tr-language" value={trLanguage} onchange={(e) => { trLanguagePick = e.currentTarget.value; trChosen = true; }}>
						{#each translationLanguages.first as code (code)}<option value={code}>{languageName(code)}</option>{/each}{#if translationLanguages.first.length}<hr />{/if}
						{#each translationLanguages.rest as code (code)}<option value={code}>{languageName(code)}</option>{/each}</select></span>
				{/if}
				{#if side === 'tr' && already.subtitles}<span class="error small needs" style="display:block">{t('error.make.alreadyHasSubtitles', { language: languageName(trLanguage) })}</span>{/if}
			</span>
			{/if}
		{/each}
		<label class="dt" for="gloss">{t('make.get.gloss')}</label>
		<span class="dd">
			<select id="gloss" value={glossTag} class:needs={tried && nothingToAdd} onchange={(e) => { glossPick = e.currentTarget.value; sameAsked = false; }}>
				<option value="">{t('make.get.none')}</option><hr />
				{#each glossList.first as tag (tag)}{@const option = parseTranslationTag(tag)!}<option value={tag}>{(i18n.tag, languageName(option.language, option.region))}</option>{/each}{#if glossList.first.length}<hr />{/if}
				{#each glossList.rest as tag (tag)}{@const option = parseTranslationTag(tag)!}<option value={tag}>{(i18n.tag, languageName(option.language, option.region))}</option>{/each}
			</select>
			{#if already.gloss}<span class="error small needs" style="display:block">{t('error.make.alreadyHasGloss')}</span>{/if}
			{#if glossSame && lang}<SameLanguage language={lang} onconfirm={() => { sameConfirmed = lang; if (sameAsked) void make(); }} onnone={() => { glossPick = ''; sameAsked = false; }} />{/if}
		</span>
		{#if subTracks.length > textTracks.length}
			<span class="dt"></span><span class="dd dim small">{t('make.get.imageSubs', { n: subTracks.length - textTracks.length })}</span>
		{/if}
		<span class="dt"></span><span class="dd"><ReportButton label="tracks" category="tracks" /></span>
		<span class="dt"></span>
		<span class="dd">
			{#if pipelineFormatVersion < LAYERS_VERSION}<p class="error needs" style="margin-top:12px">{t('make.get.processingUpdating')}</p>{/if}
			{#if open.data?.jobs === false}<p class="error needs" style="margin-top:12px">{t(open.data.upgrading ? 'error.make.upgrading' : 'error.make.off')}</p>{/if}
			{#if subsPending && lang}
				<p class="dim" style="margin-top:12px" role="status">{t('make.job.readingSubs')} {new Intl.NumberFormat((i18n.tag, displayLocales()), { style: 'percent' }).format(tracksProgress)}</p>
			{:else if offer.data}{@const o = offer.data}
				<p class:error={o.kind === 'credit'} class:needs={refused} style="margin-top:12px">
					{#if o.kind === 'anon'}{t('make.get.offerAnon', { n: o.left })}
					{:else if o.kind === 'account'}{t('make.get.offerAccount', { n: o.left })}
					{:else if o.kind === 'signIn'}{#if o.account > 0}{t('make.get.offerAccount', { n: o.account })}{' '}{/if}{t('make.get.offerSignIn')}
					{:else if o.kind === 'paid'}{t('make.get.offerPaid', { low: usd(o.low), high: usd(o.high), balance: usd(o.balance) })}
					{:else}{t('make.get.offerCredit', { high: usd(o.high), balance: usd(o.balance) })}{/if}
					{#if 'usedUp' in o && o.usedUp}{' '}{t('site.you.supportUsedUp')}{/if}
				</p>
				<!-- Here, not on the account page: everything chosen above stays as it is while the link is opened. -->
				{#if o.kind === 'signIn'}<SignIn />{/if}
			{/if}
			{#if tried && needsIdentity && identityMissing}<p class="caution" role="alert" style="margin-top:12px"><i aria-hidden="true">!</i> {identityMissing === 'details' ? t('site.picker.missing') : t('make.get.needMatch')}</p>{/if}
			<!-- Short of credit: the top-up Make makes first, just above it (Checkout, without a saved card, opens beside this
			     page, so the choices above stay). -->
			{#if offer.data?.kind === 'credit' && !subsPending && lang}<div style="margin-top:20px"><ShortCredit need={offer.data.need} bind:choice={topUpChoice} /></div>{/if}
			{#if profile.data}<p class="small" style="margin-top:20px"><label><input type="checkbox" checked={profile.data.credited !== false} onchange={(e) => client.mutation(api.credits.setCredited, { on: e.currentTarget.checked })} /> {t('make.get.credit')}</label></p>{/if}
			<div class="actions" style="margin-top:{offer.data?.kind === 'credit' && topUpChoice ? 8 : 20}px">
				<button class="btn" type="submit">{t('make.get.make')}{#if !subsPending && lang && (offer.data?.kind === 'paid' || offer.data?.kind === 'credit')}<Price low={offer.data.low} high={offer.data.high} />{/if}</button>
				{#if makingFor || separateFor === picked.file}<button class="btn alt" type="button" onclick={cancelMaking}>{t('site.picker.cancel')}</button>{/if}
				<button class="btn alt" type="button" onclick={() => Object.assign(picked, { file: null, handle: null, fp: null })}>{t('make.get.chooseAnother')}</button>
			</div>
		</span>
	</form>
	</div>
	{#if view === 'making'}
		<section class="section measure"><Stages stages={[extract]} /></section>
		{#if referenceWarning}<p class="small dim" role="status">{referenceWarning}</p>{/if}
	{/if}
{/if}

<style>
	.form {
		align-items: baseline;
		margin-top: 32px;
	}
	.form .dt {
		font: 500 12px/1.9 var(--sans);
		color: var(--dim);
	}
	.form .dd {
		overflow-wrap: anywhere;
	}
	.notice-gap {
		margin-top: 28px;
	}
	.after-notice {
		margin-top: 20px;
	}
	.version-rows {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	.facts .version, .version-pick {
		margin-top: 6px; /* clear of the entry link's underline */
	}
	.form .version, .version-pick {
		display: block;
	}
	.facts select {
		font: inherit;
		padding: 6px 8px;
		border: var(--line) solid var(--soft);
		background: var(--bg);
		color: var(--ink);
		max-width: 100%;
	}
	.insert { margin: 28px 0 0; }
	.insert + .intro { margin-top: 8px; }
	.why { margin-top: 12px; }
	.pick { margin-top: 28px; }
	.why summary { cursor: pointer; text-decoration: underline var(--line) var(--rule); text-underline-offset: 5px; list-style: none; width: fit-content; }
	.why summary:hover { text-decoration-color: var(--ink); }
	.why summary::-webkit-details-marker { display: none; }
	.why p { margin-top: 8px; }
	.analysis summary {
		cursor: pointer;
	}
	.analysis ul {
		margin: 4px 0 0;
		padding-inline-start: 1.2em;
	}
	.caution {
		display: block;
		color: var(--dim);
	}
	.caution i {
		display: inline-grid;
		place-items: center;
		width: 1.35em;
		height: 1.35em;
		margin-inline-end: 4px;
		border-radius: 50%;
		background: var(--caution);
		color: #fff;
		font: 700 0.85em/1 var(--sans);
		font-style: normal;
		vertical-align: 0.05em;
	}
</style>
