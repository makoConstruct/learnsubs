<script lang="ts">
	import SignIn from '#lib/SignIn.svelte';
	import { keepOpen } from '#lib/keep-open.ts';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { FunctionReturnType } from 'convex/server';
	import DropZone from '#lib/DropZone.svelte';
	import Player from '#lib/render/Player.svelte';
	import VideoDrop, { type Dropped } from '#lib/render/VideoDrop.svelte';
	import LineChip from '#lib/render/LineChip.svelte';
	import PlayerIcon from '#lib/render/PlayerIcon.svelte';
	import { rebuild, type Timings } from '#lib/render/timings.ts';
	import { bestVersion, keepBestVersion, picked } from '#lib/picked.svelte.ts';
	import { openVideo, recallVideo, referenceRefused, rememberJobVideo, rememberKey, rememberReferenceRefused, rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { defaultTranslation, hasTranslation, textChars } from '#lib/learnsub/versions.ts';
	import { LANGUAGES, SPOKEN, displayLocales, languageName, parseTranslationTag, translationKey } from '#lib/languages.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { i18n, t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { learningLanguage, nativeLanguage, ownLanguages, readerRegion } from '#lib/native-language.svelte.ts';
	import { ownFirst } from '#lib/language-order.ts';
	import { AnotherCopyError, openEntry, openForViewer, openSample } from '#lib/learnsub/open-entry.ts';
	import { sampleBySlug } from '#lib/samples.ts';
	import { chosenAt, opening, ranked, rememberedSource, rememberSource } from '#lib/learnsub/source-choice.ts';
	import { levelGlyphs } from '#lib/learnsub/level.ts';
	import { versionLabel } from '#lib/learnsub/version-label.ts';
	import VersionPanel from '#lib/learnsub/VersionPanel.svelte';
	import BetterVersionNotice from '#lib/learnsub/BetterVersionNotice.svelte';
	import { betterVersionTrack, markNoticeSeen, noticeSeen } from '#lib/learnsub/better-version.ts';
	import { madeFromTrack } from '#lib/subs/text-tracks.ts';
	import { probeMedia } from '#lib/media/probe.ts';
	import { fingerprintAudio } from '#lib/media/fingerprint-audio.ts';
	import MatchCandidates from '#lib/media/MatchCandidates.svelte';
	import { exactCopy, findArchiveMatch } from '#lib/media/archive-match.ts';
	import SameLanguage from '#lib/SameLanguage.svelte';
	import { glossLanguages, offeredTag, offeredUnasked } from '#lib/learnsub/gloss-languages.ts';
	import { glossParam, titleHref } from '#lib/library/library.ts';
	import { embeddedAudio, type AudioChoice } from '#lib/render/embedded-audio.ts';
	import { defaultAudio, isSecondaryTrack } from '#lib/render/track-choice.ts';
	import { trackLabel } from '#lib/render/track-label.ts';
	import { embeddedSubtitleFiles, embeddedSubtitleTracks, embeddedSubtitles, type EmbeddedSubtitle } from '#lib/subs/embedded.ts';
	import { offerableLanguage, translationTrackOptions } from '#lib/subs/own-subtitles.ts';
	import { signsOf, type SignsInput } from '#lib/subs/signs.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { startTime } from '#lib/start-time.ts';
	import { usd } from '#lib/money.ts';
	import ShortCredit from '#lib/ShortCredit.svelte';
	import Price from '#lib/Price.svelte';
	import { TopUpCancelled, checkoutTab, topUp, type TopUpChoice } from '#lib/top-up.ts';
	import { goto } from '$app/navigation';
	import CowatchView from '#lib/cowatch/CowatchView.svelte';
	import About from '#lib/cowatch/About.svelte';
	import Identity from '#lib/cowatch/Identity.svelte';
	import { cowatch, identity, loadIdentity, Session } from '#lib/cowatch/session.svelte.ts';
	import ReportButton from '#lib/report/ReportButton.svelte';
	import { provide, watchErrors } from '#lib/report/context.svelte.ts';
	import { describe, note, record } from '#lib/report/log.ts';
	import { showHeadTitle } from '#lib/head-title.svelte.ts';

	// ?entry=N plays an archive entry, sealed with the key of the video it was made from: it opens with the viewer's
	// copy and carries its own text. Without it, a plain video. ?sample=SLUG plays one of the films we host
	// (samples.ts): its entry, opened with the key it's published with, from our copy, so no file of the viewer's is read.
	const sample = $derived(sampleBySlug(page.url.searchParams.get('sample')));
	let no = $derived(sample ? sample.entry : page.url.searchParams.has('entry') ? Number(page.url.searchParams.get('entry')) : null);
	// ?cowatch=TOKEN is a watching-together session's page (src/lib/cowatch/).
	const guest = $derived(page.url.searchParams.get('cowatch'));
	// ?t=1m30s (start-time.ts) starts the film there; a cowatch link's session says where it is.
	const start = $derived(guest ? null : startTime(page.url.searchParams.get('t')));
	const entry = useQuery(api.entries.byNo, () => (no === null ? 'skip' : { no }));
	const client = useConvexClient();
	onMount(() => { if (!guest) void loadIdentity(client); }); // for "Watch together": whether to ask how they look
	const compatibility = useQuery(api.compatibility.status, {});
	let matchedAudioTrack = $state<number | undefined>(undefined);
	let fileMatch = $state<'exact' | 'compatible' | null>(null);
	// Whether the entry already has its reference (one made with it, or registered from here): a second registration
	// would be ignored (compatibility.storeEntry), so only an entry without one is read for it.
	const entryReference = useQuery(api.compatibility.candidates, () =>
		entry.data && fileMatch === 'exact' && compatibility.data?.retention ? { entryId: entry.data._id } : 'skip');
	const registered = $derived(entryReference.data?.[0]?.registered ?? true);
	let accessRevision = $state(0);
	// This file's key opens no layer, so it may be a compatible copy: the check (MatchCandidates) is for that. A match
	// re-opens the entry once; one that still won't open stays told so, with no check to repeat.
	let anotherCopy = $state(false), reopenedFor = $state<string | null>(null);
	const copyKey = $derived(`${entry.data?._id}:${picked.fp}`);
	let playerReadyFor = $state<File | null>(null);

	let timings = $state<Timings | null>(null);
	// The key that opened the entry's learnsub: a gloss added to it (jobs.addTranslation) is sealed with the same one.
	let entryKey = $state<string | null>(null);
	let entrySource = $state<Id<'sources'> | null>(null); // the source shown, which that gloss would be added to
	let sources = $state<FunctionReturnType<typeof api.entries.layers>['sources']>([]); // the family's, to choose from
	let asking = $state<typeof sources>([]); // the versions the panel offers, best first, while none is chosen
	let choosing = $state<Id<'sources'> | null>(null), sourceError = $state(''); // a chosen source on its way, or why it didn't come
	let choice = 0;
	let error = $state('');
	// A source with no translation yet plays as its video, with a gloss on offer below. The translation it is built on is
	// a number of its own, so that a change of the reader's region that picks the same one (the player's script switch, on
	// a film with one Chinese translation) builds no new learnsub: given one, the Player chooses its translation again.
	const firstTranslation = $derived(timings ? defaultTranslation(timings, nativeLanguage.code, undefined, readerRegion()) : 0);
	const learnsub = $derived(timings && hasTranslation(timings) ? rebuild(timings, firstTranslation).learnsub : null);
	const ready = $derived(timings !== null);
	const fail = (message: (reason: string) => string, err: unknown) => (error = message(errorText(err)));
	const plain = $derived(no === null);
	let probed = $state<File | null>(null), probing = $state(false);
	let audio = $state<readonly AudioChoice[]>([]), audioTrack = $state<number | null>(null);
	let embedded = $state<readonly EmbeddedSubtitle[]>([]), embeddedReading = $state(false), progress = $state(0);
	let subtitleError = $state('');
	const selectedAudio = $derived(audioTrack ?? matchedAudioTrack ?? timings?.audioTrack ?? entry.data?.audioTrack
		?? defaultAudio(audio, timings?.lang ?? entry.data?.lang ?? learningLanguage.code));
	// A copy's own numbering: the track in the entry's language, as the search chooses.
	const copyTrack = $derived(entry.data ? defaultAudio(audio, entry.data.lang) : null);
	const copyChecks = $derived(anotherCopy && reopenedFor !== copyKey && copyTrack !== null && !isSecondaryTrack(audio.find((a) => a.number === copyTrack) ?? {}));
	$effect(() => {
		const f = picked.file;
		if (sample) { probed = null; audio = []; audioTrack = null; return; } // our copy: its audio is the entry's track
		if (guest || !f) return;
		let cancelled = false;
		probed = null; probing = true; audio = []; audioTrack = null;
		void (async () => {
			try {
				const choices = await embeddedAudio(f);
				if (cancelled) return;
				audio = choices;
				if (choices.length && !choices.some((c) => c.supported)) throw new Error(t('watch.error.noDecodableAudio'));
				probed = f;
			} catch (err) { if (!cancelled) fail((reason) => t('watch.fail.openVideo', { reason }), err); }
			finally { if (!cancelled) probing = false; }
		})();
		return () => { cancelled = true; };
	});
	$effect(() => {
		const f = picked.file;
		if (guest || !plain || !f || probed !== f || looking === f) return;
		let cancelled = false;
		embedded = []; embeddedReading = true; progress = 0; subtitleError = '';
		void embeddedSubtitles(f, (n) => {
			if (cancelled) throw new DOMException('Video replaced.', 'AbortError');
			progress = Math.floor(n * 100);
		}).then((tracks) => { if (!cancelled) embedded = tracks; })
			.catch((err: unknown) => { if (!cancelled) subtitleError = t('watch.fail.embeddedSubtitles', { reason: errorText(err) }); })
			.finally(() => { if (!cancelled) embeddedReading = false; });
		return () => { cancelled = true; };
	});

	// Only what the timings come from: a patch to anything else in the entry (its media, its counts) must not reload
	// them, which unmounts the Player.
	const timingsSource = $derived.by(() => {
		const e = entry.data;
		return e ? JSON.stringify([e._id, e.audioTrack]) : null;
	});
	function closeEntry() {
		timings = null; matchedAudioTrack = undefined; fileMatch = null; entryKey = null; entrySource = null;
		sources = []; asking = []; choice++; choosing = null; sourceError = ''; stopReadingSubs();
		anotherCopy = false; playerReadyFor = null; settled = null; noticeDecided = false; notice = false;
	}
	$effect(() => {
		const f = picked.file, fp = picked.fp;
		accessRevision;
		// The Player link from an entry stays on this component, with the video: nothing of the entry stays.
		if (no === null) { closeEntry(); return; }
		if (!timingsSource || guest) return;
		const e = untrack(() => entry.data)!;
		closeEntry();
		if (!sample && (!f || !fp)) return;
		error = '';
		let cancelled = false;
		const viewer = untrack(() => nativeLanguage.code);
		(async () => {
			let family: typeof sources;
			try {
				family = (await client.query(api.entries.layers, { entryId: e._id })).sources;
			} catch (err) {
				if (!cancelled) fail((reason) => t('watch.fail.openLearnsub', { reason }), err);
				return;
			}
			if (cancelled) return;
			sources = family;
			// A family with several versions and none known to open asks which, in the panel, and opens nothing yet. One with
			// none has nothing to ask of: it opens as it always did, which says the learnsub isn't available.
			// A sample, there to be watched at once, opens on the best and asks nothing (the versions are under the player).
			const chosen = opening(family, viewer, rememberedSource(e._id), bestVersion.on);
			if ('ask' in chosen && chosen.ask.length && !sample) asking = chosen.ask;
			else await openVersion(e, f, fp, viewer, family, 'open' in chosen ? chosen.open as Id<'sources'> : undefined, () => !cancelled);
		})();
		return () => { cancelled = true; };
	});
	/** Opens the family's film on `first` (or the best, should it not open), unless `current` says it was left meanwhile. */
	async function openVersion(e: NonNullable<typeof entry.data>, f: File | null, fp: string | null, viewer: string, family: typeof sources,
		first: Id<'sources'> | undefined, current: () => boolean) {
		try {
			const opened = sample ? await openSample(client, e, sample.key, first ?? ranked(family, viewer)[0]?._id as Id<'sources'> | undefined)
				: await openForViewer(client, e, f!, fp!, viewer, family, first);
			if (current()) ({ timings, matchedAudioTrack, fileMatch, key: entryKey, sourceId: entrySource } = opened);
		} catch (err) {
			if (!current()) return;
			if (err instanceof AnotherCopyError) { sources = []; anotherCopy = true; } // no source would open: other copies are the way on
			fail((reason) => t('watch.fail.openLearnsub', { reason }), err);
		}
	}
	/** A version of the entry, with the viewer's file, or a sample's with its key. */
	const openWith = (e: NonNullable<typeof entry.data>, f: File | null, fp: string | null, id: Id<'sources'>) =>
		sample ? openSample(client, e, sample.key, id) : openEntry(client, e, f!, fp!, id);
	const canOpen = (f: File | null, fp: string | null) => !!sample || (!!f && !!fp);
	// A version chosen on the panel opens as one chosen from the dropdown does: that version and no other, remembered for
	// the family once it has opened (dated no earlier than the versions it was chosen over, whatever this browser's clock
	// says: chosenAt). One that won't open brings the panel back, saying why, to pick another.
	async function chooseVersion(id: Id<'sources'>) {
		const e = entry.data, f = picked.file, fp = picked.fp, offered = asking;
		if (!e || !canOpen(f, fp)) return;
		const turn = ++choice;
		asking = []; sourceError = '';
		try {
			const opened = await openWith(e, f, fp, id);
			if (turn !== choice) return;
			({ timings, matchedAudioTrack, fileMatch, key: entryKey, sourceId: entrySource } = opened);
			rememberSource(e._id, id, chosenAt(sources));
		} catch (err) {
			if (turn !== choice) return;
			if (err instanceof AnotherCopyError) { sources = []; anotherCopy = true; fail((reason) => t('watch.fail.openLearnsub', { reason }), err); } // no source would open: other copies are the way on
			else { asking = offered; sourceError = t('watch.fail.openLearnsub', { reason: errorText(err) }); }
		}
	}

	// Swaps the shown source's layers in only once they've come, so the Player stays and playback carries on. If they
	// don't, the current one stays on (`error` is for a film that won't open at all, and offers other copies).
	async function chooseSource(id: Id<'sources'>) {
		const e = entry.data, f = picked.file, fp = picked.fp;
		if (!e || !canOpen(f, fp)) return;
		const turn = ++choice;
		choosing = id; sourceError = ''; addError = ''; subsError = ''; sameAsked = false; glossChoice = ''; glossPicked = false; glossOther = false; stopReadingSubs();
		try {
			const opened = await openWith(e, f, fp, id);
			if (turn !== choice) return;
			({ timings, matchedAudioTrack, fileMatch, key: entryKey, sourceId: entrySource } = opened);
			error = ''; // what stopped the first source opening
			rememberSource(e._id, id, chosenAt(sources));
		} catch (err) {
			if (turn === choice) sourceError = t('watch.fail.openLearnsub', { reason: errorText(err) });
		} finally {
			if (turn === choice) { choosing = null; settled = null; } // the source now shown is compared with what is current
		}
	}

	// A source can have a gloss added in any language, or region of one, it has no translation in (glossOptions are
	// translationTags: 'zh-TW'): offered in the viewer's own language, in the words of the region they read it in where
	// there is one (readerRegion), when it has no translation in that language at all (a Taiwan gloss is one in Chinese),
	// and in another, or another region, on request.
	const glossOptions = $derived(entryKey && timings && !sample ? (i18n.tag, glossLanguages(timings.translations)) : []); // a job needs the viewer's file
	// The list of them: the viewer's own language, then the browser's others in its order (native-language.svelte.ts
	// ownLanguages), each with its regions, by name within the language, then the rest by name in the site's language as
	// glossLanguages gives them (language-order.ts ownFirst by the tag's language).
	const glossList = $derived(ownFirst(glossOptions, ownLanguages(), (tag) => parseTranslationTag(tag)!.language));
	// Never in the film's own spoken language: a viewer of a film in their language is offered one only from the list.
	const nativeMissing = $derived(glossOptions.includes(nativeLanguage.code) && nativeLanguage.code !== timings!.lang && offeredUnasked(timings!.translations, nativeLanguage.code));
	// A tag carried from the listing (`gloss`) starts chosen. `glossPicked`: the viewer has chosen from the list here.
	const carried = glossParam(page.url.searchParams);
	let glossOther = $state(!!carried), glossChoice = $state(carried ?? ''), glossPicked = $state(false);
	// The tag chosen. The archive's links carry the viewer's own language bare (gloss=zh: it lists by language), so until
	// they pick from the list that is the gloss in the words of the region they read it in where the list has it
	// (offeredTag), as when it is offered unasked; a tag carried with a region (zh-TW), or in another language, is taken
	// as carried.
	const chosenTag = $derived(!glossPicked && glossChoice === nativeLanguage.code ? offeredTag(glossOptions, glossChoice, readerRegion()) : glossChoice);
	// The tag of the gloss offered, its language and region, and its name: the one chosen, else the one offered unasked,
	// in the reader's region's words where the list has it ("Chinese (Taiwan)" for a Taiwan reader, offeredTag). One value
	// for the option shown selected, the button's name and what jobs.addTranslation is sent.
	const missingTag = $derived(glossOptions.includes(chosenTag) ? chosenTag : nativeMissing ? offeredTag(glossOptions, nativeLanguage.code, readerRegion()) : null);
	const missing = $derived(missingTag ? parseTranslationTag(missingTag) : null);
	const missingName = $derived(missing ? (i18n.tag, languageName(missing.language, missing.region)) : '');
	// While the job that made the source shown is queued or running, its translations may be on their way: the missing one
	// is said, but none is offered to be added (entries.layers `making`). Subscribed, so the offers come once it has ended.
	const liveLayers = useQuery(api.entries.layers, () => (entry.data && !guest ? { entryId: entry.data._id } : 'skip'));
	const liveSource = $derived(liveLayers.data?.sources.find((s) => s._id === entrySource));
	const making = $derived(!!liveSource?.making);
	// An entry is listed once its source is stored, before its translations are, and the layers shown were opened once.
	// So when the subscription says the source shown's job has ended, or that its current translations are others than
	// those opened, the layers are opened again and swapped in as a chosen source's are: the Player stays, and what is
	// offered goes by what the source really lacks. Once for each thing the subscription says (`live`): `settled` is what
	// it said when the layers shown were opened, or were last opened again (null: just opened, not yet compared).
	// `behind`: the layers shown aren't known to be the current ones, and until they are nothing is offered to be added.
	const live = $derived(liveSource ? JSON.stringify([liveSource._id, liveSource.making, liveSource.translations.map((x) => x._id)]) : null);
	let settled = $state<string | null>(null), reopening: string | null = null;
	const behind = $derived(timings !== null && live !== null && live !== settled);
	// With nothing to say about a gloss yet, the offer of one in another language is a link under the player.
	const glossLink = $derived(ready && !making && !behind && glossOptions.length > 0 && !nativeMissing && !glossOther);
	const listed = (translations: readonly { kind: string; language: string; region?: string | null }[]) => translations.map(translationKey).sort().join();
	$effect(() => {
		const now = live;
		if (!behind || now === null || choosing !== null) return;
		untrack(() => {
			// Just opened, with the translations that are current: each layer says its kind, language and region from inside.
			if (settled === null && listed(timings!.translations) === listed(liveSource!.translations)) settled = now;
			else if (reopening !== now) void reopenSource(now);
		});
	});
	async function reopenSource(now: string) {
		const e = entry.data, f = picked.file, fp = picked.fp, id = entrySource;
		if (!e || !canOpen(f, fp) || !id) return;
		const turn = ++choice;
		reopening = now;
		try {
			const opened = await openWith(e, f, fp, id);
			if (turn !== choice) return;
			({ timings, matchedAudioTrack, fileMatch, key: entryKey, sourceId: entrySource } = opened);
			sameAsked = false; // asked of a language the source may now have
		} catch (err) {
			if (turn === choice) note('layers opened again', err); // what is shown stays on
		} finally {
			if (turn === choice) settled = now; // also when it failed: once for each change
			if (reopening === now) reopening = null;
		}
	}
	// The source shown's dialogue: a free job is predicted from it (economy.ts FREE_MAX_USD), however short the film.
	const srcChars = $derived(timings ? textChars(timings.source) : 0);
	const offer = useQuery(api.economy.offer, () => (missing && entry.data
		? { lang: entry.data.lang, minutes: entry.data.minutes, srcChars, trChars: 0, hasSrcSubs: false, hasTrSubs: false, addition: true } : 'skip'));
	let adding = $state(false), addError = $state(''), sameAsked = $state(false);
	// Add gloss is never greyed out: a press while the offer or a chosen source is on its way waits for them, and one
	// the offer refuses brings the line that says why into view.
	let glossWanted = $state(false);
	// Short of credit, the press tops up first, by what's chosen beside it (ShortCredit.svelte), if there's a way to.
	let glossTopUp = $state<TopUpChoice | null>(null);
	const glossRefused = $derived(offer.data?.kind === 'signIn' || offer.data?.kind === 'credit' && !glossTopUp);
	let glossSection = $state<HTMLElement>();
	function pressGloss() {
		if (!offer.data || choosing !== null) return void (glossWanted = true);
		glossWanted = false;
		if (glossRefused) {
			const line = glossSection?.querySelector<HTMLElement>('.needs');
			line?.scrollIntoView({ behavior: 'smooth', block: 'center' });
			glossSection?.querySelector<HTMLElement>('input[type=email]')?.focus({ preventScroll: true });
			return;
		}
		if (missing?.language === entry.data?.lang) sameAsked = true;
		else void addGloss();
	}
	$effect(() => { if (glossWanted && offer.data && choosing === null) untrack(pressGloss); });
	async function addGloss() {
		const fp = picked.fp, f = picked.file, handle = picked.handle;
		const gloss = missing;
		if (!entrySource || !fp || !f || !entryKey || !gloss || choosing) return;
		const o = offer.data, choice = o?.kind === 'credit' ? glossTopUp : null, tab = checkoutTab(choice);
		adding = true; addError = '';
		try {
			// Short of credit, the top-up chosen beside the button first, as /get does.
			if (o?.kind === 'credit') await topUp(client, choice!, { key: crypto.randomUUID(), tab, covers: o.high });
			const jobId = await client.mutation(api.jobs.addTranslation, { sourceId: entrySource, fp, size: f.size, key: entryKey, target: gloss.language, ...(gloss.region && { targetRegion: gloss.region }), srcChars, upTo: o?.kind === 'paid' || o?.kind === 'credit' ? o.high : 0 });
			await rememberKey(`job:${jobId}`, entryKey); // the job page opens the result without asking for the video
			await rememberJobVideo(jobId, handle);
			await goto(`/job/${jobId}`);
		} catch (err) {
			if (!(err instanceof TopUpCancelled)) addError = errorText(err);
		} finally {
			tab?.close();
			adding = false;
		}
	}

	// The video's own text subtitle tracks can be added to the source shown, as translations, once its file has opened the
	// entry. What they say of themselves, from the file's head, decides whether to offer: reading their text means reading
	// through the file, so it waits for the click, and is kept for the file: what can be used follows the source.
	let ownHeads = $state.raw<{ file: File; tracks: Awaited<ReturnType<typeof embeddedSubtitleTracks>> } | null>(null);
	let ownTracks = $state.raw<{ file: File; tracks: Awaited<ReturnType<typeof embeddedSubtitleFiles>> } | null>(null);
	let subsReading = $state(false), subsProgress = $state(0), subsAbort: AbortController | undefined;
	const entryOpened = $derived(!!entryKey && !!timings);
	$effect(() => {
		const f = picked.file;
		if (guest || plain || sample || !f || !entryOpened || probed !== f || untrack(() => ownHeads?.file === f)) return;
		let cancelled = false;
		void embeddedSubtitleTracks(f)
			.then((tracks) => { if (!cancelled) ownHeads = { file: f, tracks }; })
			.catch((err: unknown) => { if (!cancelled) record('note', `own subtitles: ${describe(err)}`); });
		return () => { cancelled = true; };
	});
	// The notice that the video has subtitles a better version could be made from (better-version.ts): decided once each
	// time an entry opens, when the file's subtitle tracks have been read (ownHeads; tracks that can't be read show none),
	// over those /get would make the version from (text-tracks.ts: not an MP4's), and shown for that visit only to a
	// browser that hasn't been shown it for the family, here or on /get.
	let noticeDecided = $state(false), notice = $state(false);
	$effect(() => {
		const e = entry.data, heads = ownHeads, family = sources;
		if (guest || noticeDecided || !e || !entryOpened || heads?.file !== picked.file || !family.length) return;
		untrack(() => {
			noticeDecided = true;
			const track = betterVersionTrack({ lang: e.lang, originals: (e.media?.titles ?? []).filter((x) => x.native).map((x) => x.language), versions: family },
				{ audio, text: heads.tracks.filter((x) => madeFromTrack(heads.file, x)).map((x) => ({ ...x, supported: true })) }, { native: nativeLanguage.code, learning: learningLanguage.code }, SPOKEN);
			if (track === null || noticeSeen(e._id)) return;
			notice = true;
			markNoticeSeen(e._id);
		});
	});
	const subsContext = $derived(timings && {
		spoken: timings.lang, viewer: nativeLanguage.code, has: timings.translations.filter((tr) => tr.kind === 'subtitles').map((tr) => tr.language),
		sourceCues: timings.source.cues.map(([start, end]) => ({ start, end })), offsetSeconds: timings.subtitleOffsetSeconds ?? 0
	});
	const subsOfferable = $derived(!!subsContext && ownHeads?.file === picked.file && ownHeads.tracks.some((track) => offerableLanguage(track, subsContext)));
	const subsRead = $derived(ownTracks?.file === picked.file);
	const subsOptions = $derived(subsContext && subsRead ? translationTrackOptions(ownTracks?.tracks ?? [], subsContext) : []);
	function stopReadingSubs() { subsAbort?.abort(); subsAbort = undefined; subsReading = false; }
	onDestroy(stopReadingSubs);
	async function readSubtitles() {
		const f = picked.file;
		if (!f) return;
		const active = (subsAbort = new AbortController());
		subsReading = true; subsProgress = 0; subsError = '';
		try {
			const tracks = await embeddedSubtitleFiles(f, (n) => { active.signal.throwIfAborted(); subsProgress = n; });
			if (!active.signal.aborted) ownTracks = { file: f, tracks };
		} catch (err) {
			if (!active.signal.aborted) subsError = t('watch.fail.embeddedSubtitles', { reason: errorText(err) });
		} finally {
			if (subsAbort === active) stopReadingSubs();
		}
	}
	const usableSubs = $derived(subsOptions.filter((o) => o.usable));
	let subsTrack = $state<number | null>(null); // the viewer's choice; until then the first in their language, or the first
	const chosenSubs = $derived(usableSubs.find((o) => o.track.number === subsTrack) ?? usableSubs.find((o) => o.language === nativeLanguage.code) ?? usableSubs[0] ?? null);
	// The language they're added in: what the track or its text says, until the viewer says otherwise.
	let subsLanguagePick = $state<string | null>(null);
	const subsLanguage = $derived(subsLanguagePick ?? chosenSubs?.language ?? null);
	// The languages they may be added in: the viewer's own, then the browser's others in its order (native-language.svelte.ts
	// ownLanguages), then the rest by name in the site's language (language-order.ts ownFirst).
	const subsLanguages = $derived(ownFirst(subsContext ? (i18n.tag, LANGUAGES.filter((code) => code !== subsContext.spoken && !subsContext.has.includes(code)))
		.sort((a, b) => languageName(a).localeCompare(languageName(b), displayLocales())) : [], ownLanguages(), (code) => code));
	const subsOffer = useQuery(api.economy.offer, () => (chosenSubs && entry.data
		? { lang: entry.data.lang, minutes: entry.data.minutes, srcChars, trChars: chosenSubs.analysis.chars, hasSrcSubs: false, hasTrSubs: true, addition: true } : 'skip'));
	const subsLabel = (track: EmbeddedSubtitle) => t('make.get.track', { number: track.number, language: track.language, name: track.name ?? '', named: track.name ? 'yes' : 'no', forced: track.isForced ? 'yes' : 'no' });
	let addingSubs = $state(false), subsError = $state(''), subsUpload: AbortController | undefined, subsTopUp = $state<TopUpChoice | null>(null);
	onDestroy(() => subsUpload?.abort());
	$effect(() => { if (addingSubs) return keepOpen(); }); // as /get while it makes a job
	/** As /get makes a job: it's made, its text is uploaded, and start admits it at the high shown. A job that doesn't start
	 * is cancelled here, or expires if the connection went too. */
	async function addSubtitles() {
		const fp = picked.fp, f = picked.file, handle = picked.handle, key = entryKey, sourceId = entrySource, option = chosenSubs, shown = subsOffer.data;
		if (!fp || !f || !key || !sourceId || !option || !shown || choosing) return;
		const choice = shown.kind === 'credit' ? subsTopUp : null, tab = checkoutTab(choice);
		const target = subsLanguage ?? option.language, sourceTimes = subsContext?.sourceCues;
		const active = (subsUpload = new AbortController());
		addingSubs = true; subsError = '';
		let jobId: Id<'jobs'> | undefined, started = false;
		try {
			if (shown.kind === 'credit') await topUp(client, choice!, { key: crypto.randomUUID(), tab, covers: shown.high, signal: active.signal });
			jobId = await client.mutation(api.jobs.addTranslation, { sourceId, fp, size: f.size, key, target, kind: 'subtitles', trChars: option.analysis.chars, srcChars });
			await rememberKey(`job:${jobId}`, key); // the job page opens the result without asking for the video
			await rememberJobVideo(jobId, handle);
			const upload = async (role: 'tr_subs' | 'signs', body: Blob) => {
				const { url } = await client.mutation(api.jobs.uploadUrl, { jobId: jobId!, key, role, bytes: body.size });
				const put = await fetch(url, { method: 'PUT', body, signal: active.signal });
				if (!put.ok) throw new Error(t('make.get.uploadFailedStatus', { status: put.status }));
			};
			await upload('tr_subs', new Blob([option.text], { type: 'text/plain' }));
			// The track's signs go with it, on its timeline (signs.ts); none found, or any failure reading or uploading them,
			// is none (a signs input never written is read as none), and never stops the addition.
			try {
				const signs = signsOf(option.text, sourceTimes), input: SignsInput = { [target]: { from: 'tr_subs', signs } };
				if (signs.length) await upload('signs', new Blob([JSON.stringify(input)], { type: 'application/json' }));
			} catch (err) { if (active.signal.aborted) throw err; }
			await client.mutation(api.jobs.start, { jobId, key, upTo: shown.kind === 'paid' || shown.kind === 'credit' ? shown.high : 0 });
			started = true;
			await goto(`/job/${jobId}`);
		} catch (err) {
			if (!active.signal.aborted && !(err instanceof TopUpCancelled)) subsError = errorText(err);
		} finally {
			tab?.close();
			if (jobId && !started) await client.mutation(api.jobs.cancelUpload, { jobId, key }).catch(() => {});
			addingSubs = false;
		}
	}

	// An entry opened by its exact file with no reference yet gets one, in the background, once the video is ready: the
	// entry's own track, whatever is being listened to; with none known and several in the file, none. Asked once per entry per visit; a read stopped by leaving the file doesn't count.
	const referenceTrack = $derived(entry.data?.audioTrack ?? matchedAudioTrack ?? timings?.audioTrack ?? (audio.length === 1 ? audio[0].number : null));
	const referenceWanted = $derived(entry.data && picked.fp && referenceTrack !== null && fileMatch === 'exact' && compatibility.data?.retention && !registered && playerReadyFor === picked.file
		? `${entry.data._id}:${picked.fp}:${referenceTrack}` : null);
	const referenceAsked = new Set<Id<'entries'>>();
	$effect(() => {
		if (!referenceWanted) return;
		const entryId = untrack(() => entry.data!._id), f = untrack(() => picked.file!), fp = untrack(() => picked.fp!), track = untrack(() => referenceTrack!);
		if (referenceAsked.has(entryId) || referenceRefused(entryId, fp)) return;
		referenceAsked.add(entryId);
		const active = new AbortController();
		void (async () => {
			try {
				const profile = await probeMedia(f, track);
				const reference = await fingerprintAudio(f, profile, undefined, undefined, active.signal);
				const key = await fileKey(f);
				active.signal.throwIfAborted();
				await client.action(api.compatibility.registerEntry, { entryId, fp, key, profile, reference });
			} catch (err) {
				if (active.signal.aborted) referenceAsked.delete(entryId);
				else {
					record('note', `reference: ${describe(err)}`);
					if ((err as { data?: { code?: string } } | null)?.data?.code === 'cowatch.compatBadAudio') rememberReferenceRefused(entryId, fp);
				}
			}
		})();
		return () => active.abort();
	});

	// Coming back after the tab was closed: the video's handle (Chromium) was kept in this browser. Reading the handle again may need one click to allow it.
	let remembered: FileSystemFileHandle | null = $state(null);
	let letGo = false; // after "change", the viewer is choosing: don't bring the last video back
	$effect(() => {
		if (guest || sample || picked.file || letGo) return;
		recallVideo().then(async (h) => {
			if (!h || picked.file || letGo) return;
			const f = await openVideo(h).catch(() => null);
			if (picked.file || letGo) return;
			if (f) await recall(f, h);
			else remembered = h;
		}).catch((err) => fail((reason) => t('watch.fail.openLastVideo', { reason }), err));
	});
	// A video chosen on a plain player is looked up in the archive by its fingerprint, as one dropped on the player is
	// (VideoDrop `auto`): with an exact copy's learnsub its entry opens, and without one the player says so. `offerMissed`:
	// the drop already looked, and found none.
	let drop = $state<VideoDrop>(), offerFor = $state<File | null>(null), offerMissed = false;
	$effect(() => {
		if (!drop || !offerFor || offerFor !== picked.file || !picked.fp || !plain) return;
		const file = offerFor, missed = offerMissed;
		untrack(() => { offerFor = null; offerMissed = false; drop!.offer({ file, fp: picked.fp!, handle: picked.handle }, missed); });
	});

	function changeVideo() {
		letGo = true;
		remembered = null;
		Object.assign(picked, { file: null, handle: null, fp: null });
	}
	async function reopen() {
		const h = remembered!;
		try {
			const f = await openVideo(h, true);
			if (f) await recall(f, h);
		} catch (err) {
			remembered = null;
			fail((reason) => t('watch.fail.openFile', { reason, name: h.name }), err);
		}
	}

	// A remembered video put back on a plain player is looked up by its fingerprint alone, as one chosen there is, but
	// quietly: with an exact copy's learnsub its entry opens in place of the plain player, and without one it plays as it
	// is, saying nothing. `looking`: until the answer, its subtitles aren't read, which an entry's player doesn't need.
	let looking = $state<File | null>(null);
	async function recall(f: File, h: FileSystemFileHandle) {
		const look = plain;
		if (look) looking = f;
		try {
			await chooseVideo(f, h);
			if (!look || picked.file !== f || !picked.fp) return;
			const match = await findArchiveMatch(client, f, picked.fp, { signal: new AbortController().signal, onProgress: () => {} }, [exactCopy]);
			if (match && picked.file === f && plain) await goto(`/watch?entry=${match.no}`, { replaceState: true });
		} catch (err) { note('remembered video look-up', err); } // it plays as it is
		finally { if (looking === f) looking = null; }
	}
	async function chooseVideo(f: File, handle: FileSystemFileHandle | null = null, known: string | null = null) {
		error = '';
		Object.assign(picked, { file: f, handle, fp: known });
		remembered = null;
		rememberVideo(handle);
		if (known) return;
		try {
			const fp = await fingerprint(f);
			if (picked.file === f) picked.fp = fp;
		} catch (err) { if (picked.file === f) fail((reason) => t('watch.fail.readFile', { reason, name: f.name }), err); }
	}
	// Another video dropped on the player (VideoDrop): played as it is, or with its learnsub from the archive. The page
	// goes there before the file changes, so the entry that's open isn't opened again with the new file.
	async function dropped({ file, fp, handle }: Dropped, to: string | null) {
		if (to && page.url.pathname + page.url.search !== to) await goto(to);
		void chooseVideo(file, handle, fp);
	}
	// Watching together: start a new session with this film on. A session this tab was already in is left first.
	// `sharing`: while the visitor chooses a name first.
	let player: Player | undefined = $state();
	let sharing = $state(false), shareBusy = $state(false), shareError = $state('');
	const title = $derived(entry.data?.title ?? picked.file?.name ?? t('watch.defaultTitle'));
	showHeadTitle(() => entry.data && { text: entry.data.title, media: entry.data.media,
		href: entry.data.workId && titleHref(entry.data.workId, entry.data.no, glossParam(page.url.searchParams)) });

	// Problem reports (the player adds its own, and a cowatch session its own).
	watchErrors('watch', () => [error, sourceError, subtitleError, addError, subsError, shareError]);
	provide('watch', () => guest ? undefined : {
		entryNo: entry.data?.no,
		data: {
			mode: sample ? `sample:${sample.slug}` : plain ? 'plain' : 'entry', file: sample ? null : picked.file, fp: picked.fp, probing,
			audio: audio.map(({ number, codec, channels, supported, language }) => ({ number, codec, channels, supported, language })),
			selectedAudio, matchedAudioTrack, fileMatch,
			timings: timings && { version: timings.version, lang: timings.lang, audioTrack: timings.audioTrack, subtitleOffsetSeconds: timings.subtitleOffsetSeconds,
				translations: timings.translations.map((x) => ({ language: x.language, kind: x.kind })) },
			embedded: embedded.map(({ cues, ...track }) => ({ ...track, cues: cues.length })), embeddedReading,
			error, sourceError, subtitleError, addError, subsError, shareError
		}
	});
	async function share() {
		if (!player || (plain && embeddedReading)) return;
		shareBusy = true;
		shareError = '';
		try {
			const at = player.playback();
			if (!at.duration) throw new Error(t('watch.error.waitForVideo'));
			await cowatch.session?.leave();
			const s = (cowatch.session = await Session.start(client));
			const f = picked.file!;
			await s.putOn(f, picked.fp ?? (await fingerprint(f)), learnsub
				? { learnsub: { ...learnsub, ...player.subtitleTiming() }, lang: timings!.lang, title }
				: { kind: 'plain', title, ...(selectedAudio !== null && { audioTrack: selectedAudio }), subtitles: plain ? embedded : [] }, at);
			goto(`/watch?cowatch=${s.token}`);
			await navigator.clipboard.writeText(s.url).catch(() => {});
		} catch (err) {
			shareError = t('watch.fail.putOn', { reason: errorText(err) });
		} finally {
			shareBusy = false;
		}
	}
</script>

{#snippet offerLine(o: NonNullable<typeof offer.data>, signIn: string, marked = false)}
	<p class:error={o.kind === 'credit'} class:needs={marked && (o.kind === 'signIn' || o.kind === 'credit')}>
		{#if o.kind === 'anon'}{t('make.get.offerAnon', { n: o.left })}
		{:else if o.kind === 'account'}{t('make.get.offerAccount', { n: o.left })}
		{:else if o.kind === 'signIn'}{#if o.account > 0}{t('make.get.offerAccount', { n: o.account })}{' '}{/if}{signIn}
		{:else if o.kind === 'paid'}{t('make.get.offerPaid', { low: usd(o.low), high: usd(o.high), balance: usd(o.balance) })}
		{:else}{t('make.get.offerCredit', { high: usd(o.high), balance: usd(o.balance) })}{/if}
			{#if 'usedUp' in o && o.usedUp}{' '}{t('site.you.supportUsedUp')}{/if}
	</p>
	{#if o.kind === 'signIn'}<SignIn />{/if}
{/snippet}
{#snippet sourceChooser()}
	<label class="source-choice">{t('watch.source.label')} <select value={choosing ?? entrySource} onchange={(e) => chooseSource(e.currentTarget.value as Id<'sources'>)} disabled={shareBusy}>{#each sources as source (source._id)}<option value={source._id} aria-label={versionLabel(source)}>{levelGlyphs(source.level)} {versionLabel(source)}</option>{/each}</select></label>
	<!-- A switch, as the player's line switches (Signs) are: the chip is the checkbox, drawn dashed and dim while off. -->
	<LineChip><label><input type="checkbox" bind:checked={bestVersion.on} onchange={keepBestVersion} />{t('watch.source.alwaysBest')}</label></LineChip>
{/snippet}

{#if guest}
	<CowatchView token={guest} />
{:else if no !== null && !entry.isLoading && !entry.data}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kicker')}</div>
		<h1>{t('site.notFound')}</h1>
		<p class="intro">{t('site.entry.notFound')}</p>
		<p><a href="/listings">{t('site.listings.searchLabel')}</a></p>
	</div>
{:else}

<div class="mast measure">
	{#if entry.data}<div class="kicker"><a href="/entry/{entry.data.no}">{t('watch.entry', { no: entryNo(entry.data.no) })}</a></div>{/if}
	<h1 id="watch-heading">{entry.data?.title ?? t('watch.watchAVideo')}</h1>
	{#if entry.data?.media}<OtherTitles block metadata={entry.data.media} shown={entry.data.title} />{/if}
	{#if !sample}<p class="intro">{no !== null ? t('watch.intro.opening') : t('watch.intro.plain')}</p>{/if}
</div>

{#if error}<p class="error">{error} <ReportButton category="playback" detail={error} /></p>{/if}
{#if anotherCopy && entry.data && picked.file && picked.fp && probed === picked.file}
	<MatchCandidates file={picked.file} fp={picked.fp} lang={entry.data.lang} track={copyTrack ?? 0} entryId={entry.data._id} check={copyChecks} getLink onmatch={() => { reopenedFor = copyKey; accessRevision++; }} />
{/if}

{#if sample ? ready : picked.file && probed === picked.file && (ready || plain)}
	<VideoDrop bind:this={drop} auto enabled={!shareBusy && !sample} same={(fp) => fp === picked.fp} onplay={async (p, _signal, missed) => { if (p.file !== picked.file) { if (missed) { offerFor = p.file; offerMissed = true; } await dropped(p, plain ? null : '/watch'); } }} onmatch={(p, match) => dropped(p, `/watch?entry=${match.no}`)}>
		{#snippet children(prompt)}
			<Player bind:this={player} file={sample ? null : picked.file} src={sample?.video} name={title} {learnsub} lang={timings?.lang ?? ''} handle={sample ? null : picked.handle}
				subtitles={plain ? embedded : []} subtitleKey={picked.fp ?? undefined} audioTrack={selectedAudio ?? undefined} {start} onready={() => { playerReadyFor = picked.file; }}>
				{#snippet overlay()}{@render prompt()}{/snippet}
				{#snippet actions()}
					<!-- A sample is played from our copy: there's no file of the viewer's to change, or to share. -->
					{#if !sample}<button class="btn alt" disabled={shareBusy} onclick={changeVideo}>{t('watch.changeVideo')}</button>{/if}
					{#if !sharing && !sample}
						<button class="btn alt" disabled={shareBusy || (plain && embeddedReading)} onclick={() => (identity.chosen ? share() : (sharing = true))}>{t('watch.watchTogether')}</button>
					{/if}
				{/snippet}
				{#snippet source()}
					{#if sources.length > 1}{@render sourceChooser()}{/if}
					{#if audio.length}<LineChip><label title={t('watch.audio')}><PlayerIcon name="volume" /><select aria-label={t('watch.audioTrack')} value={selectedAudio} onchange={(e) => audioTrack = Number(e.currentTarget.value)} disabled={shareBusy}>{#each audio as track (track.number)}<option value={track.number} disabled={!track.supported}>{t('watch.audioOption', { label: trackLabel(track), codec: track.codec, channels: track.channels, unsupported: track.supported ? 'no' : 'yes' })}</option>{/each}</select><PlayerIcon name="chevron" /></label></LineChip>{/if}
				{/snippet}
				{#snippet foot()}
					<ReportButton label="tracks" category="tracks" />
					{#if fileMatch === 'compatible'}<ReportButton label="wrongMatch" category="match" />{/if}
					<!-- The standing way to /get's Found view for this family, which says what this file can add a version from: the
					     file goes along (picked). Not while hosting a room, which leaving this page would leave. -->
					{#if ready && entry.data && !cowatch.session && !sample}<a class="small" href="/get?entry={entry.data.no}">{t('make.get.makeAnother')}</a>{/if}
					{#if glossLink}<button type="button" class="linkbtn small" onclick={() => (glossOther = true)}>{t('watch.gloss.other')}</button>{/if}
				{/snippet}
			</Player>
		{/snippet}
	</VideoDrop>
	{#if sourceError}<p class="error small" role="alert">{sourceError} <ReportButton category="playback" detail={sourceError} /></p>{/if}
	{#if plain && embeddedReading}<p class="small dim" role="status">{t('watch.readingEmbeddedSubtitles', { progress })}</p>{/if}
	{#if plain && subtitleError}<p class="error small" role="alert">{subtitleError} <ReportButton category="tracks" detail={subtitleError} /></p>{/if}
	{#if shareError}<p class="error">{shareError} <ReportButton category="together" detail={shareError} /></p>{/if}
	{#if sharing}
		<section class="measure" style="margin-top:28px">
			<h3>{t('watch.watchTogether')}</h3>
			<p class="small dim">{t('watch.together.explainMesh')}</p>
			<About />
			<Identity action={t('watch.together.start')} busy={shareBusy || (plain && embeddedReading)} onsubmit={share} />
		</section>
	{/if}
{:else}
	<section class="measure" style="display:grid;gap:20px">
		{#if sample}
			<!-- a sample has no file of the viewer's to ask for -->
		{:else if !picked.file && remembered}
			<div class="actions">
				<button class="btn" type="button" onclick={reopen}>{t('watch.openRemembered', { name: remembered.name })}</button>
				<button class="btn alt" type="button" onclick={changeVideo}>{t('watch.chooseAnotherVideo')}</button>
			</div>
		{:else if !picked.file}
			<DropZone accept="video/*,.mkv,.mp4,.webm,.m4v,.mov" picker={VIDEO_TYPES} onfiles={(fs, h) => { offerFor = plain ? fs[0] : null; void chooseVideo(fs[0], h); }}>
				<b>{t('watch.chooseVideo')}</b><span>{t('watch.orDrop')}</span>
			</DropZone>
		{:else}
			<p>{t('watch.videoLabel')} <span class="small">{picked.file.name}</span> · <button class="linkbtn" onclick={changeVideo}>{t('watch.change')}</button></p>
		{/if}

		{#if !plain && !timings && error && sources.length > 1}
			<div class="source-options">{@render sourceChooser()}</div>
			{#if sourceError}<p class="error small" role="alert">{sourceError}</p>{/if}
		{/if}

		{#if asking.length}
			<VersionPanel labelledby="watch-heading" versions={asking} onchoose={chooseVersion} />
			{#if sourceError}<p class="error small" role="alert">{sourceError} <ReportButton category="playback" detail={sourceError} /></p>{/if}
		{:else if !plain && !timings && !error && (picked.file || sample)}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('watch.loadingTimings')}</p>
		{/if}

		{#if probing}<p class="small dim" role="status">{t('watch.readingEmbeddedTracks')}</p>{/if}
	</section>
{/if}
{#if ready && notice && entry.data}{@const e = entry.data}
	<div class="better"><BetterVersionNotice language={e.lang} onmake={() => goto(`/get?make=${e.no}`)} /></div>
{/if}
{#if ready && (making || behind)}
	{#if missing}<p class="measure add-gloss">{t('watch.gloss.missing', { language: missingName })}</p>{/if}
{:else if ready && glossOptions.length && (nativeMissing || glossOther)}
	<section class="measure add-gloss" bind:this={glossSection}>
		<p><label for="gloss-language">{t('site.listings.translatedInto')}</label> <select id="gloss-language" value={missingTag ?? ''} disabled={adding}
			onchange={(e) => { glossChoice = e.currentTarget.value; glossPicked = true; sameAsked = false; addError = ''; }}>
			{#if !missingTag}<option value="">—</option>{/if}
			{#each glossList.first as tag (tag)}{@const option = parseTranslationTag(tag)!}<option value={tag}>{(i18n.tag, languageName(option.language, option.region))}</option>{/each}{#if glossList.first.length}<!-- svelte-ignore node_invalid_placement_ssr: the <hr> is built as a template of its own and put in the <select> by DOM insertion, and the site isn't server-rendered (ssr = false, routes/+layout.ts), so no HTML parser ever reads it inside the <p> --><hr />{/if}
			{#each glossList.rest as tag (tag)}{@const option = parseTranslationTag(tag)!}<option value={tag}>{(i18n.tag, languageName(option.language, option.region))}</option>{/each}
		</select></p>
		{#if missing}
			<p>{t('watch.gloss.missing', { language: missingName })}
				<button type="button" class="btn alt small" disabled={adding} aria-busy={glossWanted} onclick={pressGloss}>{t('watch.gloss.add', { language: missingName })}{#if offer.data?.kind === 'paid' || offer.data?.kind === 'credit'}<Price low={offer.data.low} high={offer.data.high} />{/if}</button></p>
			{#if offer.data?.kind === 'credit'}<ShortCredit need={offer.data.need} bind:choice={glossTopUp} />{/if}
			{#if offer.data}{@render offerLine(offer.data, t('watch.gloss.signIn', { language: missingName }), true)}{/if}
		{/if}
		<p class="small dim">{t('watch.gloss.explain')}</p>
		{#if sameAsked && missing}<SameLanguage language={missing.language} onconfirm={addGloss} onnone={() => { sameAsked = false; }} />{/if}
		{#if addError}<p class="error small" role="alert">{addError}</p>{/if}
	</section>
{/if}
{#if ready && !making && !behind && choosing === null && (subsRead ? subsOptions.length > 0 : subsOfferable)}
	<section class="measure add-subs">
		{#if subsRead}
			<p><label>{t('make.get.subsTranslation')} <select value={chosenSubs?.track.number} disabled={addingSubs} onchange={(e) => { subsTrack = Number(e.currentTarget.value); subsLanguagePick = null; }}>{#each subsOptions as o (o.track.number)}<option value={o.track.number} disabled={!o.usable}>{subsLabel(o.track)} · {(i18n.tag, fmtN(o.analysis.dialogue))} {t('make.unit.lines', { n: o.analysis.dialogue })}{o.usable ? '' : t('make.get.notFullDialogue')}</option>{/each}</select></label>
				<button type="button" class="btn alt small" disabled={addingSubs || !chosenSubs || !subsOffer.data || subsOffer.data.kind === 'signIn' || subsOffer.data.kind === 'credit' && !subsTopUp} onclick={addSubtitles}>{t('watch.subs.add')}{#if chosenSubs && (subsOffer.data?.kind === 'paid' || subsOffer.data?.kind === 'credit')}<Price low={subsOffer.data.low} high={subsOffer.data.high} />{/if}</button></p>
			{#if chosenSubs && subsOffer.data?.kind === 'credit'}<ShortCredit need={subsOffer.data.need} bind:choice={subsTopUp} />{/if}
			{#if chosenSubs}<p class="small"><label for="subs-language">{t('site.listings.translatedInto')}</label> <select id="subs-language" value={subsLanguage} disabled={addingSubs} onchange={(e) => (subsLanguagePick = e.currentTarget.value)}>
				{#each subsLanguages.first as code (code)}<option value={code}>{(i18n.tag, languageName(code))}</option>{/each}{#if subsLanguages.first.length}<!-- svelte-ignore node_invalid_placement_ssr: the <hr> is built as a template of its own and put in the <select> by DOM insertion, and the site isn't server-rendered (ssr = false, routes/+layout.ts), so no HTML parser ever reads it inside the <p> --><hr />{/if}
				{#each subsLanguages.rest as code (code)}<option value={code}>{(i18n.tag, languageName(code))}</option>{/each}</select></p>{/if}
			{#if chosenSubs && subsOffer.data}{@render offerLine(subsOffer.data, t('watch.subs.signIn'))}{/if}
		{:else if subsReading}
			<p class="dim" role="status">{t('make.job.readingSubs')} {new Intl.NumberFormat((i18n.tag, displayLocales()), { style: 'percent' }).format(subsProgress)}</p>
		{:else}
			<p><button type="button" class="btn alt small" onclick={readSubtitles}>{t('watch.subs.add')}</button></p>
		{/if}
		{#if subsError}<p class="error small" role="alert">{subsError} <ReportButton category="job" detail={subsError} /></p>{/if}
	</section>
{/if}
{/if}

<style>
	.source-options { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; margin-top: 16px; }
	.source-choice { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; min-width: 0; }
	select { max-width: min(600px, calc(100vw - 48px)); }
	/* as /get's (.facts select): a frame of --soft, not the browser's thin outline */
	.source-choice select, .add-gloss select, .add-subs select { font: inherit; padding: 6px 8px; border: var(--line) solid var(--soft); background: var(--bg); color: var(--ink); }
	.add-gloss, .add-subs, .better { margin-top: 24px; }
</style>
