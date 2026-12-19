<script module lang="ts">
	let landed: string | null = null; // the page (path and query) the player last scrolled itself into view on
</script>

<script lang="ts">
	import { displayPlan as plan } from './pagination';
	import { still, translationOnly, type Block } from './plan';
	import { held as heldRanges, HOLD_BEFORE, HOLD_AFTER } from './hold';
	import { pausedPlan, playingPlan, studyView } from './study-view';
	// Video.js owns media controls; Learnsubs owns subtitle display and learning modes.
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { innerHeight, innerWidth } from 'svelte/reactivity/window';
	import '@videojs/html/video/player';
	import '@videojs/html/ui/container';
	import '@videojs/html/ui/play-button';
	import '@videojs/html/ui/mute-button';
	import '@videojs/html/ui/time-slider';
	import '@videojs/html/ui/volume-slider';
	import '@videojs/html/ui/slider-track';
	import '@videojs/html/ui/slider-fill';
	import '@videojs/html/ui/slider-buffer';
	import '@videojs/html/ui/slider-thumb';
	import '@videojs/html/ui/slider-preview';
	import '@videojs/html/ui/slider-value';
	import '@videojs/html/ui/time';
	import '@videojs/html/ui/hotkey';
	import type { VideoPlayerElement } from '@videojs/html/video';
	import type { Shared } from '../cowatch/telemetry';
	import { DEFAULT_THEME, hasScript, inScript, type Learnsub, type Theme, type Unit } from './learnsub';
	import { defaultTranslation, hasBothKinds, pickingRegion, upperTranslation } from '../learnsub/versions';
	import { loadTranslationPreference, saveTranslationPreference } from './translation-preference';
	import { ABOVE_SIZES, loadSubtitleSizes, saveSubtitleSizes, sizedLimits, sizedTheme, SUBTITLE_SIZES } from './subtitle-size';
	import { isChinese, languageName, readingAids as aidsOf, readingTheme } from '../languages';
	import { learningLanguage, nativeLanguage, ownLanguages, readerRegion, scriptsRead, spokenScriptsRead } from '../native-language.svelte.ts';
	import { t } from '../i18n/index.svelte';
	import { errorText } from '../errors';

	import { currentCue, mediaRange, backwardTime, forwardTime, SPEEDS, type CueRange } from './playback';
	import { fullscreenActivity } from './fullscreenActivity';
	import { toAss } from './ass';
	import { sideScript, signsScript } from './han-script';
	import LatinScript from '../LatinScript.svelte';
	import HanScript from '../HanScript.svelte';
	import { downloadName, translationTags, zipName } from '../job-labels';
	import { saveAs, saveZip } from '../saveas';
	import Subtitles from './Subtitles.svelte';
	import Signs from './Signs.svelte';
	import PlayerIcon from './PlayerIcon.svelte';
	import LineChip from './LineChip.svelte';
	import LineIcon from './LineIcon.svelte';
	import DownloadMenu from '../DownloadMenu.svelte';
	import { keepReadings, keepSigns, readings, readingsFor, signsOn } from '../picked.svelte.ts';
	import type { EmbeddedSubtitle } from '../subs/embedded';
	import { defaultSubtitles } from './track-choice';
	import SubtitleDialog from './SubtitleDialog.svelte';
	import type { MediaInfo } from './selected-media';
	import type { HeldFilm, ScrubPreview } from './scrub-preview';
	import ReportButton from '../report/ReportButton.svelte';
	import { openReport, provide, type Request } from '../report/context.svelte';

	// `src` plays a URL instead of a local file (a cowatching guest's stream), called `name` (the film's title); `sync`
	// makes the video follow a cowatching session (src/lib/cowatch/), whose chat is `side`, drawn beside the picture or, in
	// fullscreen, over it; told whether it is over the picture and whether the player fills the screen. `held`: what is here of a film played from `src`, for
	// pictures of it on the timeline (scrub-preview.ts).
	let { file, src, name: given, learnsub, lang = '', handle = null, theme = DEFAULT_THEME, sync = null, side, overlay, actions, source, foot, subtitles = [], subtitleKey = '', audioTrack, held = null, start, onready }: {
		file: File | null; src?: string; name?: string; learnsub: Learnsub | null; lang?: string; handle?: FileSystemFileHandle | null; theme?: Theme;
		held?: HeldFilm | null;
		subtitles?: readonly EmbeddedSubtitle[]; subtitleKey?: string; audioTrack?: number;
		sync?: { bind(video: HTMLVideoElement): () => void; canControl: boolean; shared?(): Shared | undefined } | null;
		side?: Snippet<[boolean, boolean]>; overlay?: Snippet; actions?: Snippet;
		/** what the film is played from (its audio track, the learnsub's source), drawn at the end of the lines' row */
		source?: Snippet;
		/** the lesser links about the film (reporting a problem, adding to it), in a row under the actions */
		foot?: Snippet; onready?: () => void;
		/** where the film starts, in seconds (a /watch link's ?t=); not while watching together */
		start?: number | null;
	} = $props();
	const name = $derived(file?.name ?? given ?? 'video');

	let player: VideoPlayerElement;
	let video: HTMLVideoElement;
	let box: HTMLElement;
	let controls: HTMLElement;
	let time = $state(0), duration = $state(0), offset = $state<number | undefined>(0);
	let paused = $state(true), muted = $state(false), rate = $state(1);
	let isFullscreen = $state(false), expanded = $state(false), controlsHeight = $state(0);
	const fullscreenActive = $derived(isFullscreen || expanded);
	let fullscreenUi = $state({ visible: false, cursorHidden: false, touch: false });
	let showSrc = $state(DEFAULT_THEME.show_src), ar = $state(16 / 9), error = $state('');
	// A film spoken in a language the viewer reads (ownLanguages) whose translations are all in ones they neither read nor
	// learn (an English viewer of an English film with only a Chinese gloss) opens with its translations, and the glosses
	// while paused, off: the switches below, kept in this browser, are on such a film its own, and what the viewer chooses
	// there is for that film alone.
	const unread = $derived.by(() => {
		if (!learnsub || !ownLanguages().includes(lang)) return false;
		const read = [...ownLanguages(), learningLanguage.code];
		return !learnsub.translations.some((x) => read.includes(x.language));
	});
	/** A switch kept in this browser under `key` (on unless kept off), off on a film whose translations are `unread`. */
	function filmSwitch(key: string) {
		let kept = $state((() => { try { return localStorage.getItem(key) !== '0'; } catch { return true; } })());
		let film = $state<boolean | null>(null);
		return {
			get on() { return film ?? (kept && !unread); },
			set on(on: boolean) {
				if (unread) { film = on; return; }
				kept = on;
				try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* private window */ }
			},
			reset() { film = null; }
		};
	}
	// Whether the translations are drawn: off, only the spoken words are.
	const translations = filmSwitch('player-translation');
	// Whether pausing shows the study look (study-view.ts): each line's sets in their colours, its spoken words' glosses.
	const pausedGloss = filmSwitch('player-paused-gloss');
	$effect(() => { void learnsub?.translations.map((x) => x.language).join(); void lang; translations.reset(); pausedGloss.reset(); }); // another film's own choice
	const showTr = $derived(translations.on);
	let loop = $state<CueRange | null>(null);
	let loopSeeking = false;
	const plain = $derived(learnsub === null);
	const selectedAudio = $derived(audioTrack ?? learnsub?.audioTrack);
	const fileOffset = $derived(selectedAudio === learnsub?.audioTrack && Number.isFinite(learnsub?.subtitleOffsetSeconds)
		? learnsub!.subtitleOffsetSeconds! : 0);
	// What this browser keeps per file with its own subtitles: the track, whether it shows, and its timing offset. A
	// learnsub is timed by the offset it carries for the audio track it was made from.
	function keptFor(key: string): { track?: number; visible?: boolean; offset?: number } {
		try { const raw: unknown = JSON.parse(localStorage.getItem(`plain-subs:${key}`) ?? '{}'); if (raw && typeof raw === 'object') return raw; } catch { /* no saved preference */ }
		return {};
	}
	const keep = (key: string, value: object) => { try { localStorage.setItem(`plain-subs:${key}`, JSON.stringify(value)); } catch { /* private window */ } };
	let subtitleDialog = $state<SubtitleDialog>();
	let subtitleMenuOpen = $state(false);
	let selectedSubtitle = $state<number | null>(null), subtitlesVisible = $state(true);
	const subtitleTrack = $derived(subtitles.find((t) => t.number === selectedSubtitle && t.supported));
	$effect(() => {
		if (!plain) return;
		const tracks = subtitles, key = subtitleKey;
		untrack(() => {
			const kept = keptFor(key);
			selectedSubtitle = tracks.some((t) => t.number === kept.track && t.supported) ? kept.track! : defaultSubtitles(tracks, nativeLanguage.code);
			subtitlesVisible = typeof kept.visible === 'boolean' ? kept.visible : true;
			offset = typeof kept.offset === 'number' && Number.isFinite(kept.offset) ? kept.offset : 0;
		});
	});
	$effect(() => {
		if (!plain || !subtitleKey || !subtitles.length) return;
		keep(subtitleKey, { ...keptFor(subtitleKey), track: selectedSubtitle, visible: subtitlesVisible, offset: safeOffset });
	});
	const safeOffset = $derived(!plain ? fileOffset : Number.isFinite(offset) ? offset! : 0);
	// Reading aids are offered for any spoken language that has them; they start off for the viewer's own (readingsFor).
	const aids = $derived(plain ? undefined : aidsOf(lang)), readingAids = $derived(!!aids);
	const readingsOn = $derived(readingsFor(lang, nativeLanguage.code));
	const chooseReading = (aid: 'above' | 'below', on: boolean) => { readings[aid] = on; keepReadings(); };
	let th = $derived({ ...theme, show_src: showSrc, show_tr: showTr, ...readingTheme(lang, readingAids ? readingsFor(lang, nativeLanguage.code) : null) });
	const sizes = $state(loadSubtitleSizes());
	$effect(() => saveSubtitleSizes(sizes));
	let shownTh = $derived(sizedTheme(th, sizes));
	let selectedTranslation = $state(0);
	let showBoth = $state(false);
	// Not reactive: read when a film opens or "Show both" changes, written when the viewer picks.
	const preference = loadTranslationPreference();
	const bothKinds = $derived(!!learnsub && hasBothKinds(learnsub, nativeLanguage.code));
	// The region whose words the viewer reads their language in: a Taiwan reader opens on the Taiwan gloss. It changes with
	// the script the viewer reads (the switch below), and the effect below then chooses the translation again by the rule a
	// film opens with; so it is taken only where it picks a translation (versions.ts pickingRegion), since on any other
	// film that would undo what the viewer chose for this viewing (a translation, or both shown) for a press that changes
	// nothing else.
	const region = $derived(learnsub ? pickingRegion(learnsub, nativeLanguage.code, readerRegion()) : undefined);
	function showTranslations(both: boolean) {
		selectedTranslation = learnsub ? defaultTranslation(learnsub, nativeLanguage.code, both ? preference.lower : preference.alone, region) : 0;
		showBoth = both;
	}
	const translationName = (i: number) => { const x = learnsub?.translations[i]; return x ? t('translation.label', { language: languageName(x.language, x.region), kind: x.kind }) : ''; };
	/** Keeps the lower translation's kind as how films open, alone or under another. */
	const keptKind = () => { const kind = learnsub?.translations[selectedTranslation]?.kind; return kind && (showBoth ? { lower: kind } : { alone: kind }); };
	/** Shows the other translation at the picture's top, or takes it away: the lower one stays. Kept from a film with both
	 * kinds in the viewer's language; elsewhere there was no such choice to make. */
	function setShowBoth(both: boolean) {
		showBoth = both;
		if (bothKinds) saveTranslationPreference(Object.assign(preference, { both }, keptKind()));
	}
	function chooseTranslation(index: number) {
		selectedTranslation = index;
		saveTranslationPreference(Object.assign(preference, keptKind()));
	}
	$effect(() => { showTranslations(preference.both && bothKinds); });
	// The other kind of translation, in the same language where possible, and in the viewer's region's words.
	const topTranslation = $derived(learnsub ? upperTranslation(learnsub, selectedTranslation, region) : 0);
	const dual = $derived(showBoth && (learnsub?.translations.length ?? 0) > 1);
	const topShown = $derived(dual && showTr);
	// A line stored in more than one script is read in the viewer's (learnsub.ts inScript): Latin where they read it, and
	// Chinese in one of two scripts (2026-11-25 design, part 7): translation words and the glosses under spoken words in
	// the one the viewer reads (native-language.svelte.ts scriptsRead), spoken words in the one the spoken line is drawn
	// in (spokenScriptsRead), which follows the reader's until the viewer sets it apart. The lines are planned, drawn and
	// saved from these units, so the three agree.
	const read = $derived(scriptsRead()), readSpoken = $derived(spokenScriptsRead());
	const storedUnits = $derived(learnsub?.translations[selectedTranslation]?.units ?? []);
	const selectedUnits = $derived(inScript(storedUnits, read, readSpoken));
	const trLang = $derived(learnsub?.translations[selectedTranslation]?.language ?? '');
	const storedTop = $derived(dual ? learnsub?.translations[topTranslation]?.units ?? [] : []);
	const topUnits = $derived(inScript(storedTop, read, readSpoken));
	const hasLatin = $derived(hasScript(storedUnits, 'Latn') || hasScript(storedTop, 'Latn'));
	// A Chinese line with a rendering in the other script (stage 1's pipeline writes one; nothing made before it has one),
	// among those the switch sets, so that pressing it changes some line drawn. On a film in Chinese or Cantonese the
	// switch is the spoken line's (HanScript.svelte `sets`): it is offered while the spoken words are shown and have a
	// rendering, whatever the translations have, since the script the viewer reads their own language in is chosen on
	// /you. On any other film it is the reader's: the lower translation's words, and the upper translation's while the
	// dual view shows it (`storedTop` is empty otherwise); the spoken words, in no Chinese, have none.
	const chineseFilm = $derived(isChinese(lang));
	const rendered = (units: Unit[], side: 'src_words' | 'tr_words') =>
		units.some((u) => u[side].some((w) => !!w.scripts && (Object.hasOwn(w.scripts, 'Hans') || Object.hasOwn(w.scripts, 'Hant'))));
	const hasHan = $derived(chineseFilm
		? showSrc && (rendered(storedUnits, 'src_words') || rendered(storedTop, 'src_words'))
		: rendered(storedUnits, 'tr_words') || rendered(storedTop, 'tr_words'));
	const topLang = $derived(learnsub?.translations[topTranslation]?.language ?? '');
	// Text in the picture, in the language watched: the lower translation's. With both shown, the card goes under the top
	// translation's lines, `topReach` px down the picture; it stays above the dialogue's, `bottomReach` px up from its bottom.
	const signs = $derived(learnsub?.signs?.[trLang] ?? []);
	let topReach = $state(0), bottomReach = $state(0);
	// Chinese text is tagged and drawn with the glyphs of the script on screen (han-script.ts sideScript): the rendering
	// read where a side has one (the spoken line's by readSpoken, a translation's by read), else the script its layer
	// records, else read from its words.
	const trStored = $derived(learnsub?.translations[selectedTranslation]?.script);
	const srcScript = $derived(learnsub ? sideScript(selectedUnits, 'src_words', lang, learnsub.sourceScript, readSpoken) : null);
	const trScript = $derived(sideScript(selectedUnits, 'tr_words', trLang, trStored, read));
	const topScript = $derived(dual ? sideScript(topUnits, 'tr_words', topLang, learnsub?.translations[topTranslation]?.script, read) : null);
	// The scripts of the Chinese lines on screen that the switch sets: on a Chinese or Cantonese film the spoken line's
	// (offered only while it is shown), on any other each translation shown.
	const drawnHan = $derived((chineseFilm ? [srcScript] : [trScript, topScript]).filter((s) => s !== null));
	let hasReadings = $derived({
		above: [...selectedUnits, ...topUnits].some((u) => u.src_words.some((w) => w.above)),
		below: [...selectedUnits, ...topUnits].some((u) => u.src_words.some((w) => w.below))
	});
	// Advanced view (off unless turned on): the study look while playing too. Kept in this browser.
	let advanced = $state((() => { try { return localStorage.getItem('player-advanced') === '1'; } catch { return false; } })());
	$effect(() => { try { localStorage.setItem('player-advanced', advanced ? '1' : '0'); } catch { /* private window */ } });
	// Subtitle hold (hold.ts): lines drawn up to 1 s early and 3 s late into empty screen time. Only what is drawn is
	// held; the lines' own times still drive navigation, repeat and the download.
	let hold = $state((() => { try { return localStorage.getItem('player-hold') === '1'; } catch { return false; } })());
	$effect(() => { try { localStorage.setItem('player-hold', hold ? '1' : '0'); } catch { /* private window */ } });
	const holding = (bs: Block[]) => hold ? heldRanges(bs.map((b) => ({ start: b.t0, end: b.t1 }))).map((r, k) => ({ ...bs[k], t0: r.start, t1: r.end })) : bs;
	// The study look (study-view.ts) while paused or with Advanced view. `blocks` are what the film is played, navigated and
	// repeated by; paused without Advanced view, the same pages are drawn with room for their glosses (`pausedBlocks`,
	// planned only when drawn). The `.ass` download is made from `th`, without them.
	const view = $derived(studyView(paused, advanced, pausedGloss.on));
	let blocks = $derived(playingPlan(selectedUnits, shownTh, trLang, sizedLimits(sizes), advanced));
	const pausedBlocks = $derived(pausedPlan(selectedUnits, shownTh, trLang, sizedLimits(sizes)));
	const shownBlocks = $derived(view.pausedPlan ? pausedBlocks : blocks);
	// Over the gloss, the provided subtitles are their translated text alone and still: the gloss below carries the spoken
	// words, their readings and the lighting up. Otherwise the top translation is drawn as the lower one is.
	const topAlone = $derived(dual && learnsub?.translations[selectedTranslation]?.kind === 'gloss' && learnsub.translations[topTranslation]?.kind === 'subtitles');
	const topPlaying = $derived(playingPlan(topUnits, shownTh, topLang, sizedLimits(sizes), advanced));
	const topPaused = $derived(pausedPlan(topUnits, shownTh, topLang, sizedLimits(sizes)));
	let topBlocks = $derived(topAlone
		? plan(topUnits, translationOnly(shownTh), topLang, sizedLimits(sizes)).map(still)
		: view.pausedPlan ? topPaused : topPlaying);
	// These are the renderer's complete display intervals, not speech/word or raw cue timings.
	// The bottom translation drives navigation, repeat and the single-track ASS download.
	let frames = $derived(plain ? (subtitleTrack?.cues ?? []).map((c) => ({ start: c.start / 1000, end: c.end / 1000 })) : blocks.map((b) => ({ start: b.t0, end: b.t1 })));
	// While a line is held past its own time, it is the line repeated, over its own time.
	const heldBlocks = $derived(holding(shownBlocks)), heldTop = $derived(holding(topBlocks));
	const heldFrames = $derived(hold ? heldRanges(frames) : frames);
	const lineAt = (at: number) => currentCue(frames, at) ?? (hold ? heldLine(at) : null);
	let selected = $derived(lineAt(time));
	function heldLine(at: number) {
		let line: CueRange | null = null;
		for (let k = 0; k < frames.length; k++)
			if (heldFrames[k].start <= at && at < heldFrames[k].end && (!line || frames[k].start > line.start)) line = frames[k];
		return line;
	}
	const plainCues = $derived.by(() => {
		const cues = subtitleTrack?.cues ?? [];
		if (!hold) return cues;
		const shown = heldRanges(cues, HOLD_BEFORE * 1000, HOLD_AFTER * 1000);
		return cues.map((c, k) => ({ ...c, ...shown[k] }));
	});
	let repeatRange = $derived(selected && mediaRange(selected, safeOffset, duration));
	let loopRange = $derived(loop && mediaRange(loop, safeOffset, duration));
	let url = $derived(src ?? (file ? URL.createObjectURL(file) : ''));
	$effect(() => { const u = url; if (!src) return () => URL.revokeObjectURL(u); });
	let resumeAudio: { source: Blob | string; time: number; paused: boolean } | undefined;
	// `start` is gone to once for each film, when it has loaded: an audio track chosen after resumes where it was.
	let startedFor: Blob | string | undefined;
	function goToStart(source: Blob | string) {
		if (!start || sync || startedFor === source) return;
		startedFor = source;
		const at = start;
		// Before metadata, setting currentTime only records a deferred seek (as selected-media.ts waits for it).
		if (video.readyState >= 1) video.currentTime = at;
		else video.addEventListener('loadedmetadata', () => { if ((src ?? file) === source) video.currentTime = at; }, { once: true });
	}
	let mediaInfo = $state.raw<MediaInfo | null>(null); // how selected audio is played (selected-media.ts)
	let media: typeof import('./selected-media') | undefined; // once it has loaded
	function setSpeed(speed: number) {
		// At another speed the audio is played through an audio context (stretched-audio.ts), which some browsers start
		// only in a gesture.
		if (speed !== 1) media?.prepareStretchedAudio(video);
		void player.store.setPlaybackRate(speed);
	}
	$effect(() => {
		const source = src ?? file, track = selectedAudio;
		if (!source || track == null) return;
		const resume = resumeAudio?.source === source ? resumeAudio : undefined;
		const abort = new AbortController();
		let dispose: (() => void) | undefined;
		error = ''; mediaInfo = null;
		void import('./selected-media').then((loaded) => (media = loaded).selectMedia(video, source, track, {
			signal: abort.signal, onError: (e) => { if (!abort.signal.aborted) error = e.message; },
			onInfo: (info) => { if (!abort.signal.aborted) mediaInfo = info; }
		})).then((stop) => {
			if (abort.signal.aborted) return stop();
			dispose = stop;
			if (resume && !sync) {
				video.currentTime = resume.time;
				if (!resume.paused) void video.play().catch((e: unknown) => { if (!abort.signal.aborted) error = t('watch.player.cantResume', { reason: errorText(e) }); });
			} else goToStart(source);
		})
			.catch((e: unknown) => {
				// selected-media's UnsupportedVideo: the video is what can't play, not the audio.
				const what = e instanceof Error && e.name === 'UnsupportedVideo' ? 'watch.fail.openVideo' : 'watch.player.cantPlayAudio';
				if (!abort.signal.aborted) error = t(what, { reason: errorText(e) });
			});
		return () => {
			resumeAudio = { source, time: video.currentTime, paused: video.paused };
			abort.abort(); dispose?.();
		};
	});
	$effect(() => { const s = sync; if (s) return untrack(() => s.bind(video)); });
	const locked = $derived(!!sync && !sync.canControl);
	// Watching together, the timeline's buffer is the session's (telemetry.ts shared), taken every second: as far as every
	// peer holds film; or, where one has fallen behind further than it holds, a sliver back to where that one plays.
	let together = $state<Shared | undefined>();
	$effect(() => {
		const s = sync;
		if (!s?.shared) return;
		const take = () => { together = s.shared!(); };
		take();
		const timer = setInterval(take, 1000);
		return () => { clearInterval(timer); together = undefined; };
	});
	const togetherAhead = $derived(together && 'ahead' in together && duration ? Math.min(1, together.ahead / duration) : 0);
	const togetherBehind = $derived(together && 'behind' in together && duration ? together.behind / duration : null);

	// Over the timeline, at the pointer or under a drag: the time there, and a picture of the film at it where one can
	// be had (scrub-preview.ts). Video.js's slider says where the pointer is (its --media-slider-pointer) and whether it
	// is on it or dragging; the film seeks only when a drag is let go. Where that picture would take more than half the
	// film's width or height (a phone, a small window), it is drawn over the film instead, at the film's size, and the
	// time alone stays at the pointer.
	const PREVIEW_WIDTH = 352; // CSS pixels
	let slider: HTMLElement, filmBox: HTMLElement, playButton: HTMLElement, sideBox = $state<HTMLElement>();
	let previewCanvas = $state<HTMLCanvasElement>(), pictureCanvas = $state<HTMLCanvasElement>();
	let scrubbing = $state(false), pictured = $state(false), inPicture = $state(false);
	$effect(() => {
		const sized = new ResizeObserver(([e]) => { inPicture = e.contentRect.width < 2 * PREVIEW_WIDTH || e.contentRect.height < 1.25 * PREVIEW_WIDTH; });
		sized.observe(filmBox);
		return () => sized.disconnect();
	});
	let scrub: ScrubPreview | undefined; // for problem reports
	$effect(() => {
		const from = file ?? held;
		if (!from) return;
		const scale = Math.min(2, window.devicePixelRatio || 1);
		let preview: ScrubPreview | undefined, loading = false, gone = false, wanted: number | null = null;
		const show = (seconds: number, picture: ImageBitmap | null) => {
			if (!scrubbing || !previewCanvas || seconds !== wanted && !picture) return; // a time left behind with nothing to draw
			// Drawn in both places, so that the one shown has it when the player changes size under a drag.
			if (picture) for (const canvas of [previewCanvas, pictureCanvas]) {
				if (!canvas) continue;
				if (canvas.width !== picture.width || canvas.height !== picture.height) { canvas.width = picture.width; canvas.height = picture.height; }
				canvas.getContext('2d')?.drawImage(picture, 0, 0);
			}
			if (picture) previewCanvas.style.width = `${picture.width / scale}px`;
			pictured = !!picture;
		};
		const want = (seconds: number) => {
			wanted = seconds;
			if (preview) return preview.want(seconds);
			if (loading) return;
			loading = true;
			void import('./scrub-preview').then(({ ScrubPreview }) => {
				if (gone) return;
				scrub = preview = new ScrubPreview(from, Math.round(PREVIEW_WIDTH * scale), show);
				if (wanted !== null) preview.want(wanted);
			}).catch(() => { loading = false; }); // not loaded: tried again at the pointer's next move
		};
		const measure = () => {
			const on = slider.hasAttribute('data-pointing') || slider.hasAttribute('data-dragging');
			if (!on) {
				if (scrubbing) { scrubbing = pictured = false; wanted = null; preview?.rest(); }
				return;
			}
			const percent = parseFloat(slider.style.getPropertyValue('--media-slider-pointer'));
			if (!Number.isFinite(percent) || !(video.duration > 0) || !Number.isFinite(video.duration)) return;
			scrubbing = true;
			const seconds = Math.min(1, Math.max(0, percent / 100)) * video.duration;
			if (seconds !== wanted) want(seconds);
		};
		const watcher = new MutationObserver(measure);
		watcher.observe(slider, { attributes: true, attributeFilter: ['style', 'data-pointing', 'data-dragging'] });
		return () => { gone = true; watcher.disconnect(); preview?.close(); if (scrub === preview) scrub = undefined; scrubbing = pictured = false; };
	});

	// The chat panel: shown or not, and in fullscreen over the picture or beside it (narrowing it), at a width the
	// viewer drags. Kept in this browser.
	// Tight display (on unless turned off): no black bars above and below the film, so the settings under it stay in view.
	// The film is never taller than the window allows; one too tall for it keeps its bars at the sides. Kept in this browser.
	let tight = $state((() => { try { return localStorage.getItem('player-tight') !== '0'; } catch { return true; } })());
	$effect(() => { try { localStorage.setItem('player-tight', tight ? '1' : '0'); } catch { /* private window */ } });
	const chatPrefs = (() => { try { return JSON.parse(localStorage.getItem('cowatch-chat') ?? '{}'); } catch { return {}; } })();
	let chatOn = $state(chatPrefs.on ?? true), chatBeside = $state(chatPrefs.beside ?? false), chatWidth = $state(chatPrefs.width ?? 320);
	$effect(() => { try { localStorage.setItem('cowatch-chat', JSON.stringify({ on: chatOn, beside: chatBeside, width: chatWidth })); } catch { /* private window */ } });
	// In a window at least 1.65 times as tall as it's wide (a phone held upright), the chat goes under the film: the film
	// at the top, the chat under it, its input, then the controls. In fullscreen, only where the film at full width
	// leaves the chat CHAT_ROOM px; a taller film has the chat over it, as on its side. A keyboard that shrinks the window
	// while the chat is typed in doesn't change that; turning the phone on its side does.
	const CHAT_ROOM = 200;
	const upright = new MediaQuery('(max-aspect-ratio: 100/165)');
	const portrait = new MediaQuery('(orientation: portrait)');
	let typing = $state(false), stacked = $state(false);
	$effect(() => {
		const roomy = !fullscreenActive || (innerHeight.current ?? 0) - (innerWidth.current ?? 0) / ar - controlsHeight >= CHAT_ROOM;
		const s = !!side && chatOn && upright.current && roomy;
		if (s || !typing || !portrait.current) stacked = s;
	});
	const chatOverlay = $derived(fullscreenActive && !chatBeside && !stacked);
	// Stacked, the controls are under the chat, not over the picture, and stay.
	const autoHide = $derived(fullscreenActive && !subtitleMenuOpen && !stacked);
	const controlsHidden = $derived(autoHide && !fullscreenUi.visible);
	function dragChat(e: PointerEvent) {
		const handle = e.currentTarget as HTMLElement;
		handle.setPointerCapture(e.pointerId);
		const right = box.getBoundingClientRect().right;
		const move = (m: PointerEvent) => { chatWidth = Math.round(Math.max(200, Math.min(box.clientWidth * 0.6, right - m.clientX))); };
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', () => handle.removeEventListener('pointermove', move), { once: true });
	}
	function chatKey(e: KeyboardEvent) {
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			e.preventDefault(); e.stopPropagation();
			chatWidth = Math.max(200, Math.min(box.clientWidth * 0.6, chatWidth + (e.key === 'ArrowLeft' ? 24 : -24)));
		}
	}
	// A new source, layout or timing alignment invalidates the previously selected frame.
	$effect(() => { void file; void frames; void safeOffset; loop = null; });
	$effect(() => {
		if (!expanded) return;
		const previous = document.body.style.overflow;
		const focused = document.activeElement;
		const background: { element: HTMLElement; inert: boolean }[] = [];
		for (let surface: HTMLElement = box; surface.parentElement; surface = surface.parentElement) {
			for (const sibling of surface.parentElement.children) {
				if (sibling instanceof HTMLElement && sibling !== surface) {
					background.push({ element: sibling, inert: sibling.inert });
					sibling.inert = true;
				}
			}
		}
		document.body.style.overflow = 'hidden';
		box.focus();
		return () => {
			document.body.style.overflow = previous;
			for (const { element, inert } of background) element.inert = inert;
			if (focused instanceof HTMLElement && focused.isConnected) focused.focus();
		};
	});
	$effect(() => {
		if (autoHide) return fullscreenActivity(box, controls, playButton, (state) => fullscreenUi = state);
	});

	// On a phone, the first time a page shows the player it scrolls to the player's top: the header, title and breadcrumb
	// give way to the picture. Not once the viewer has scrolled past it, nor again for another film on that page.
	onMount(() => {
		const here = location.pathname + location.search;
		if (landed === here || box.getBoundingClientRect().top < 0 || !matchMedia('(max-width: 700px)').matches) return;
		landed = here;
		box.scrollIntoView({ block: 'start' });
	});

	onMount(() => {
		const sync = () => {
			paused = player.store.paused;
			muted = player.store.muted;
			rate = player.store.playbackRate;
			isFullscreen = player.store.isFullscreen;
		};
		sync();
		const unsubscribe = player.store.subscribe(sync);
		box.addEventListener('keydown', keydown);
		document.addEventListener('keydown', pageKeydown);
		document.addEventListener('focusin', focusin);
		let raf = 0;
		const tick = () => { updateTime(); raf = requestAnimationFrame(tick); };
		raf = requestAnimationFrame(tick);
		return () => { unsubscribe(); cancelAnimationFrame(raf); box.removeEventListener('keydown', keydown); document.removeEventListener('keydown', pageKeydown); document.removeEventListener('focusin', focusin); };
	});

	/** Where playback is, for starting a cowatching session from it. */
	export function playback() {
		return { duration: Number.isFinite(video.duration) ? video.duration : 0, paused: video.paused, pos: video.currentTime, rate: video.playbackRate };
	}
	/** Copy-specific metadata for co-watching, including manual adjustment. */
	export function subtitleTiming() {
		return { ...(selectedAudio !== undefined && { audioTrack: selectedAudio }), subtitleOffsetSeconds: safeOffset };
	}

	// Problem reports: how the video is playing, and which subtitles are on. The form can't open over the expanded
	// player (it makes the rest of the page inert) or in fullscreen, so those end first.
	provide('player', () => ({ data: {
		source: file ? 'file' : 'stream', name, playback: video && playback(), plain, selectedAudio, mediaInfo, stretchedAudio: media?.stretchedAudioState(), preview: scrub?.state, offset: safeOffset, fileOffset,
		video: video && { readyState: video.readyState, networkState: video.networkState, error: video.error && { code: video.error.code, message: video.error.message },
			buffered: Array.from({ length: Math.min(video.buffered.length, 10) }, (_, i) => [video.buffered.start(i), video.buffered.end(i)]),
			width: video.videoWidth, height: video.videoHeight },
		subtitle: plain ? { selected: selectedSubtitle, visible: subtitlesVisible, cues: subtitleTrack?.cues.length ?? 0 } : undefined,
		translation: learnsub ? { selected: selectedTranslation, language: trLang, kind: learnsub.translations[selectedTranslation]?.kind, dual, showSrc, showTr,
			units: selectedUnits.length } : undefined,
		fullscreen: isFullscreen, expanded, locked, error, saveError
	} }));
	async function report(request: Request) {
		if (expanded) expanded = false;
		else if (isFullscreen) await player.store.exitFullscreen().catch(() => {});
		await tick();
		openReport(request);
	}

	function updateTime() {
		if (!video) return;
		if (loopRange && !video.paused && !video.seeking && !loopSeeking && video.currentTime >= loopRange.end) {
			restartLoop();
		}
		time = video.currentTime + safeOffset;
	}
	async function seek(target: number) {
		try { await player.store.seek(target); }
		catch (e) { error = t('watch.player.cantSeek', { reason: errorText(e) }); }
	}
	async function restartLoop() {
		if (!loopRange || loopSeeking) return;
		const resume = video.ended;
		loopSeeking = true;
		try {
			await player.store.seek(loopRange.start);
			if (resume && loop) await player.store.play();
		} catch (e) { loop = null; error = t('watch.player.cantRepeat', { reason: errorText(e) }); }
		finally { loopSeeking = false; }
	}
	function onSeeking() {
		// Seeking within a loop is useful; scrubbing outside it exits repeat mode.
		if (loopRange && (video.currentTime < loopRange.start - 0.001 || video.currentTime >= loopRange.end)) loop = null;
		updateTime();
	}
	function toggleLoop() {
		if (loop) { loop = null; return; }
		const frame = lineAt(video.currentTime + safeOffset);
		if (frame && mediaRange(frame, safeOffset, duration)) {
			loop = frame;
			void player.store.play().catch((e: unknown) => { error = t('watch.player.cantPlayNow', { reason: errorText(e) }); });
		}
	}
	function back() {
		loop = null;
		void seek(backwardTime(frames, video.currentTime, safeOffset, duration));
	}
	function next() {
		loop = null;
		void seek(forwardTime(frames, video.currentTime, safeOffset, duration));
	}
	function onLoaded() {
		if (video.videoWidth) ar = video.videoWidth / video.videoHeight;
		duration = Number.isFinite(video.duration) ? video.duration : 0;
		error = '';
		const source = src ?? file;
		if (selectedAudio == null && source) goToStart(source); // played as it is: with a track, once it's attached
		updateTime();
	}
	async function fullscreen() {
		if (expanded) { expanded = false; return; }
		if (isFullscreen) { await player.store.exitFullscreen().catch(() => {}); return; }
		// Native video fullscreen on iPhone loses DOM subtitles. Keep the whole surface in-page there.
		if (document.fullscreenEnabled) {
			try { await box.requestFullscreen(); return; } catch { /* fall back to filling the viewport */ }
		}
		expanded = true;
	}
	function keydown(e: KeyboardEvent) {
		if (e.defaultPrevented) return;
		if (e.key === 'Escape' && expanded) { expanded = false; e.preventDefault(); return; }
		if (e.key === 'Tab' && expanded) {
			const controls = [...box.querySelectorAll<HTMLElement>('button,select,input,[tabindex]')]
				.filter((el) => el.tabIndex >= 0 && !el.matches(':disabled,[disabled]') && el.getClientRects().length);
			const first = controls[0], last = controls.at(-1);
			if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
				e.preventDefault(); (last ?? box).focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault(); (first ?? box).focus();
			}
			return;
		}
		if (!plainKey(e) || locked) return;
		if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
		if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
		if (e.key.toLowerCase() === 'r' && !e.repeat) { e.preventDefault(); toggleLoop(); }
	}
	function plainKey(e: KeyboardEvent) {
		return !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
			&& !e.composedPath().some((el) => el instanceof HTMLElement && (el.matches('input,select,textarea,[role="slider"],[role="combobox"]') || el.isContentEditable));
	}
	// Alt+K, Alt+Q, Alt+A and Alt+D, unlike K, Q, A and D, also work while typing (in the chat, say). On a Mac, Option+K
	// types a character, so e.key isn't "k" there and the key's position stands in; AltGr (Ctrl+Alt on Windows) keeps its characters.
	function altKey(e: KeyboardEvent, letter: 'k' | 'q' | 'a' | 'd') {
		return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing && e.keyCode !== 229
			&& (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === letter : e.code === `Key${letter.toUpperCase()}`);
	}
	// Space and K play and pause from anywhere on the page but a text field or list. Space still presses a button, link or
	// checkbox the keyboard went to; one a click focused (Safari doesn't focus it at all) gives Space to the film. How focus
	// came is asked as it arrives (:focus-visible), since any key pressed on an element makes it match from then on.
	// Alt+Space isn't offered: Windows and GNOME open the window menu on it, KDE its launcher.
	const TYPED = 'textarea,select,[role="combobox"],input:not([type="checkbox"],[type="radio"],[type="button"],[type="submit"],[type="reset"],[type="range"],[type="color"],[type="file"])';
	const PRESSED = 'button,a[href],summary,[role="button"],input[type="checkbox"],input[type="radio"],input[type="button"],input[type="submit"]';
	let clickFocused: EventTarget | null = null;
	function focusin(e: FocusEvent) { clickFocused = e.target instanceof Element && !e.target.matches(':focus-visible') ? e.target : null; }
	function playKey(e: KeyboardEvent) {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== ' ' && e.key.toLowerCase() !== 'k')) return false;
		return !e.composedPath().some((el) => el instanceof HTMLElement
			&& (el.matches(TYPED) || el.isContentEditable || (e.key === ' ' && el.matches(PRESSED) && el !== clickFocused)));
	}
	// In fullscreen, Escape first leaves the chat (Chat.svelte takes the key) and only a second one ends fullscreen.
	// Browsers end it themselves on Escape unless the key is locked (Chromium); elsewhere one Escape still does both.
	$effect(() => {
		if (!isFullscreen) return;
		const keyboard = (navigator as Navigator & { keyboard?: { lock(keys: string[]): Promise<void>; unlock(): void } }).keyboard;
		keyboard?.lock(['Escape']).catch(() => {});
		return () => keyboard?.unlock();
	});
	// Like Space and K, F, C, Q (the word-by-word gloss) and A and D (back and on, as ← and → do with the player focused)
	// work anywhere on the page, not only while the player has focus.
	function pageKeydown(e: KeyboardEvent) {
		if (e.defaultPrevented || subtitleMenuOpen) return;
		if (e.key === 'Escape' && isFullscreen) { e.preventDefault(); void player.store.exitFullscreen().catch(() => {}); return; }
		if (altKey(e, 'k') || playKey(e)) { e.preventDefault(); if (!locked && !e.repeat) playButton.click(); return; }
		if (altKey(e, 'q') || (plainKey(e) && e.key.toLowerCase() === 'q')) {
			if (learnsub) { e.preventDefault(); if (!e.repeat) pausedGloss.on = !pausedGloss.on; }
			return;
		}
		if (altKey(e, 'a') || altKey(e, 'd')) {
			e.preventDefault(); // Alt+D would otherwise take the address bar
			if (!locked) (altKey(e, 'a') ? back : next)();
			return;
		}
		if (!plainKey(e)) return;
		if (e.key.toLowerCase() === 'f' && !e.repeat) { e.preventDefault(); void fullscreen(); }
		if (e.key.toLowerCase() === 'c' && !e.repeat && side) { e.preventDefault(); void openChat(); }
		if (e.key.toLowerCase() === 'a' && !locked) { e.preventDefault(); back(); }
		if (e.key.toLowerCase() === 'd' && !locked) { e.preventDefault(); next(); }
	}
	async function openChat() {
		chatOn = true;
		await tick();
		sideBox?.querySelector('textarea')?.focus();
	}

	let saveError = $state('');
	const tags = $derived(learnsub ? translationTags(learnsub.translations) : []);
	function saveSubs() {
		const u = URL.createObjectURL(new Blob([toAss(plan(selectedUnits, th, trLang), th, lang, safeOffset, trLang, { src: srcScript, tr: trScript })], { type: 'text/x-ssa' }));
		saveAs(u, downloadName(file?.name ?? null, name, tags[selectedTranslation]), handle)
			.then(() => (saveError = ''), (e) => (saveError = t('watch.player.cantSaveSubs', { reason: errorText(e) })))
			.finally(() => URL.revokeObjectURL(u));
	}
	/** Each translation as saveSubs makes the selected one, zipped. */
	function saveAllSubs() {
		const l = learnsub!;
		saveZip(async () => l.translations.map((x, i) => {
			const units = inScript(x.units, read, readSpoken);
			const scripts = { src: sideScript(units, 'src_words', lang, l.sourceScript, readSpoken), tr: sideScript(units, 'tr_words', x.language, x.script, read) };
			return { name: downloadName(file?.name ?? null, name, tags[i]), text: toAss(plan(units, th, x.language), th, lang, safeOffset, x.language, scripts) };
		}), zipName(file?.name ?? null, name), handle).then(() => (saveError = ''), (e) => (saveError = t('watch.player.cantSaveSubs', { reason: errorText(e) })));
	}
</script>

<video-player bind:this={player}>
	<media-container bind:this={box} class="learn-player" class:expanded class:tight class:controls-hidden={controlsHidden} class:touch-hidden={controlsHidden && fullscreenUi.touch} class:cursor-hidden={autoHide && fullscreenUi.cursorHidden} role="group" aria-label={t('watch.player.label')} style="--ar:{ar}; --controls-h:{controlsHeight}px">
		<div class="stage" class:with-side={side && chatOn} class:side-over={chatOverlay} class:stacked>
		<div class="main">
		<div class="viewport">
			<div class="picture" bind:this={filmBox}>
				<!-- svelte-ignore a11y_media_has_caption: the animated captions are the overlay -->
				<video bind:this={video} src={selectedAudio == null ? url : undefined} playsinline preload="auto" onloadedmetadata={onLoaded} ondurationchange={onLoaded} onloadeddata={() => onready?.()}
					onerror={() => { if (selectedAudio == null) error = t('watch.player.cantPlay', { name }); }}
					ontimeupdate={updateTime} onseeking={onSeeking} onended={() => loopRange && restartLoop()}></video>
				{#if plain}
					<div class="plain-subtitles" style:--size={sizes.plain / 100}>{#if subtitlesVisible}{#each plainCues.filter((c) => c.start <= time * 1000 && time * 1000 < c.end) as cue}<div dir="auto">{cue.text}</div>{/each}{/if}</div>
				{:else}
					<Subtitles blocks={heldBlocks} {time} theme={shownTh} {lang} {trLang} {srcScript} {trScript} study={view.study} stilled={view.stilled} bind:reach={bottomReach} />
					{#if topShown}<Subtitles blocks={heldTop} {time} theme={shownTh} {lang} trLang={topLang} {srcScript} trScript={topScript} position="top" study={view.study} stilled={view.stilled} bind:reach={topReach} />{/if}
				{/if}
				<canvas class="scrub-picture" class:shown={scrubbing && pictured && inPicture} bind:this={pictureCanvas} width="1" height="1" aria-hidden="true"></canvas>
			</div>
			{#if !plain && signs.length && signsOn.on}<Signs {signs} {time} top={topShown ? topReach : 0} bottom={bottomReach} lang={trLang} script={signsScript(signs, trLang, trStored, storedUnits)} font={shownTh.font} />{/if}
			{@render overlay?.()}
		</div>
		<div class="controls" dir="ltr" bind:this={controls} bind:clientHeight={controlsHeight}>
			<media-time-slider bind:this={slider} aria-label={t('watch.player.seek')} class="seek-slider" inert={locked}>
				<media-slider-track>
					<media-slider-buffer style:width={sync?.shared ? `${togetherAhead * 100}%` : undefined}></media-slider-buffer><media-slider-fill></media-slider-fill>
					{#if togetherBehind !== null}
						<span class="behind" aria-hidden="true" style:left="{togetherBehind * 100}%" style:width="{Math.max(0, time / duration - togetherBehind) * 100}%"></span>
					{/if}
					{#if loopRange && duration}
						<span class="loop-range" aria-hidden="true" style:left="{loopRange.start / duration * 100}%" style:width="{(loopRange.end - loopRange.start) / duration * 100}%"></span>
					{/if}
				</media-slider-track>
				<media-slider-thumb></media-slider-thumb>
				<media-slider-preview class="scrub-preview" class:scrubbing class:pictured class:in-picture={inPicture} aria-hidden="true">
					<canvas bind:this={previewCanvas} width="1" height="1"></canvas>
					<media-slider-value type="pointer"></media-slider-value>
				</media-slider-preview>
			</media-time-slider>
			<div class="control-row">
				<media-play-button bind:this={playButton} class="icon-button play" inert={locked} title={paused ? t('watch.player.play') : t('watch.player.pause')}>
					<PlayerIcon name={paused ? 'play' : 'pause'} />
				</media-play-button>
				<button class="icon-button fullscreen" type="button" onclick={fullscreen} aria-label={expanded || isFullscreen ? t('watch.player.fullscreenExit') : t('watch.player.fullscreen')} title={expanded || isFullscreen ? t('watch.player.fullscreenExitTitle') : t('watch.player.fullscreenTitle')} aria-keyshortcuts="f">
					<PlayerIcon name={expanded || isFullscreen ? 'collapse' : 'expand'} />
				</button>
				<button class="icon-button" type="button" inert={locked} onclick={back} disabled={!duration || !frames.length} aria-label={t('watch.player.back')} title={t('watch.player.backTitle')} aria-keyshortcuts="ArrowLeft a Alt+a">
					<PlayerIcon name="back" />
				</button>
				<button class="icon-button repeat" type="button" inert={locked} onclick={toggleLoop} aria-label={t('watch.player.repeat')} aria-pressed={!!loop} disabled={!loop && !repeatRange} aria-keyshortcuts="r" title={loopRange ? t('watch.player.stopRepeatTitle', { start: loopRange.start.toFixed(2), end: loopRange.end.toFixed(2) }) : t('watch.player.repeatTitle')}>
					<PlayerIcon name="repeat" />
					{#if loop}<span class="active-dot" aria-hidden="true"></span>{/if}
				</button>
				<div class="volume-controls">
					<media-mute-button class="icon-button" title={muted ? t('watch.player.unmute') : t('watch.player.mute')}>
						<PlayerIcon name={muted ? 'muted' : 'volume'} />
					</media-mute-button>
					<media-volume-slider aria-label={t('watch.player.volume')}>
						<media-slider-track><media-slider-fill></media-slider-fill></media-slider-track><media-slider-thumb></media-slider-thumb>
					</media-volume-slider>
				</div>
				<span class="clock"><media-time type="current"></media-time><span class="duration"> / <media-time type="duration"></media-time></span></span>
				<span class="spacer"></span>
				<div class="speed-control" title={t('watch.player.speed')} inert={locked}>
					<select aria-label={t('watch.player.speed')} value={rate} onchange={(e) => setSpeed(Number(e.currentTarget.value))}>
					{#each SPEEDS as speed}<option value={speed}>{speed}×</option>{/each}
					</select>
					<PlayerIcon name="chevron" />
				</div>
				{#if plain}
					<button class="icon-button subtitle-toggle" type="button" onclick={() => subtitleDialog?.open()} aria-label={t('watch.subtitles')} title={t('watch.subtitles')} aria-haspopup="dialog"><PlayerIcon name="subtitles" /></button>
				{/if}
				<button class="icon-button report-flag" type="button" onclick={() => report({ category: sync ? 'together' : 'playback' })} aria-label={t('report.link')} title={t('report.link')}>
					<PlayerIcon name="flag" />
				</button>
				<button class="icon-button" type="button" onclick={() => (advanced = !advanced)} aria-label={t('watch.player.advanced')} aria-pressed={advanced} title={t('watch.player.advanced')}>
					<PlayerIcon name="advanced" />
				</button>
				<button class="icon-button" type="button" onclick={() => (hold = !hold)} aria-label={t('watch.player.hold')} aria-pressed={hold} title={t('watch.player.hold')}>
					<PlayerIcon name="hold" />
				</button>
				{#if side}
					<button class="icon-button chat-toggle" type="button" onclick={() => (chatOn = !chatOn)} aria-label={t('watch.player.chat')} aria-pressed={chatOn} title={chatOn ? t('watch.player.chatHide') : t('watch.player.chatShow')}>
						<PlayerIcon name="chat" />
					</button>
				{/if}
				<!-- The one control that only one way of showing the film has, last, so that nothing else moves between them:
					Tight display windowed, and in fullscreen the chat over the picture or beside it. -->
				{#if !fullscreenActive}
					<button class="icon-button tight-toggle" type="button" onclick={() => (tight = !tight)} aria-label={t('watch.player.tight')} aria-pressed={tight} title={t('watch.player.tight')}>
						<PlayerIcon name="tight" />
					</button>
				{:else if side && chatOn && !stacked}
					<button class="icon-button" type="button" onclick={() => (chatBeside = !chatBeside)} aria-label={t('watch.player.chatBeside')} aria-pressed={chatBeside} title={chatBeside ? t('watch.player.chatOver') : t('watch.player.chatShowBeside')}>
						<PlayerIcon name="side" />
					</button>
				{/if}
			</div>
		</div>
		</div>
		{#if side && chatOn}
			<div class="side" bind:this={sideBox} class:over={chatOverlay} style:--chat-w="{chatWidth}px" onfocusin={(e) => (typing = e.target instanceof HTMLTextAreaElement)} onfocusout={() => (typing = false)}>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions: a splitter, moved with the arrow keys -->
				<div class="grip" role="separator" aria-orientation="vertical" aria-label={t('watch.player.chatWidth')} aria-valuenow={chatWidth} tabindex="0" onpointerdown={dragChat} onkeydown={chatKey}></div>
				{@render side(chatOverlay, fullscreenActive)}
			</div>
		{/if}
		</div>
		{#if plain}<SubtitleDialog bind:this={subtitleDialog} tracks={subtitles} selected={selectedSubtitle} visible={subtitlesVisible} bind:offset onopen={(open) => subtitleMenuOpen = open} onreport={() => report({ category: 'tracks', about: 'tracks' })} onselect={(track) => { if (track === null) subtitlesVisible = false; else { selectedSubtitle = track; subtitlesVisible = true; } }} />{/if}
		<span class="sr-only" role="status">{#if loopRange}{t('watch.player.repeating', { start: loopRange.start.toFixed(2), end: loopRange.end.toFixed(2) })}{/if}</span>
		<media-hotkey keys="m" action="toggleMuted"></media-hotkey>
	</media-container>
</video-player>
{#if error}<p class="error small" role="alert">{error} <ReportButton category={sync ? 'together' : 'playback'} detail={error} /></p>{/if}
<!-- The subtitle lines, each a chip: the translation, the spoken words, the reading over them, the romanized line, the
	signs. Then what the film is played from: at the row's end where it fits, and otherwise on a row of its own. -->
<div class="player-bar">
	<div class="lines">
	{#if plain}
		{#if subtitles.length}<LineChip bind:size={sizes.plain} sizes={SUBTITLE_SIZES} sizeLabel={t('watch.player.subtitleSize')}><span><LineIcon name="lower" />{t('watch.subtitles')}</span></LineChip>{/if}
	{:else if learnsub}
		<LineChip label={t('watch.player.translation')} bind:size={sizes.translation} sizes={SUBTITLE_SIZES} sizeLabel={t('watch.player.translationSize')}>
			{#if learnsub.translations.length > 1}
				<label><input type="checkbox" bind:checked={translations.on} aria-label={t('watch.player.translation')} /><LineIcon name="lower" /></label>
				<label><select aria-label={dual ? t('watch.player.lowerTranslation') : t('watch.player.translation')} value={selectedTranslation} onchange={(e) => chooseTranslation(Number(e.currentTarget.value))}>{#each learnsub.translations as _, i (i)}<option value={i}>{translationName(i)}</option>{/each}</select><PlayerIcon name="chevron" /></label>
			{:else if learnsub.translations.length}
				<label><input type="checkbox" bind:checked={translations.on} /><LineIcon name="lower" />{translationName(selectedTranslation)}</label>
			{/if}
			{#if learnsub.translations.length > 1}
				<button type="button" class="swap" aria-label="{t('watch.player.lowerTranslation')}: {translationName(topTranslation)}" title="{t('watch.player.lowerTranslation')}: {translationName(topTranslation)}" onclick={() => chooseTranslation(topTranslation)}>⇅</button>
				<button type="button" aria-pressed={showBoth} onclick={() => setShowBoth(!showBoth)}><LineIcon name="upper" />{translationName(topTranslation)}</button>
			{/if}
		</LineChip>
		<LineChip bind:size={sizes.spoken} sizes={SUBTITLE_SIZES} sizeLabel={t('watch.player.spokenSize')}>
			<label><input type="checkbox" bind:checked={showSrc} /><LineIcon name="spoken" />{t('watch.player.spokenWords')}</label>
		</LineChip>
		<LineChip><label><input type="checkbox" bind:checked={pausedGloss.on} /><LineIcon name="below" />{t('watch.player.pausedGloss')}<kbd>Q</kbd></label></LineChip>
		{#if aids?.above}
			{@const name = t(`site.reading.${aids.above.id}`)}
			{#snippet above()}<label title={hasReadings.above ? undefined : t('site.readings.missing', { aids: name })}><input type="checkbox" checked={readingsOn.above && hasReadings.above} disabled={!hasReadings.above} onchange={(e) => chooseReading('above', e.currentTarget.checked)} /><LineIcon name={aids.above!.draw === 'ruby' ? 'above' : 'spoken'} />{name}</label>{/snippet}
			{#if aids.above.draw === 'ruby'}<LineChip bind:size={sizes.above} sizes={ABOVE_SIZES} sizeLabel={name}>{@render above()}</LineChip>{:else}<LineChip>{@render above()}</LineChip>{/if}
		{/if}
		{#if aids?.below}
			{@const name = t(`site.reading.${aids.below.id}`)}
			<LineChip><label title={hasReadings.below ? undefined : t('site.readings.missing', { aids: name })}><input type="checkbox" checked={readingsOn.below && hasReadings.below} disabled={!hasReadings.below} onchange={(e) => chooseReading('below', e.currentTarget.checked)} /><LineIcon name="below" />{name}</label></LineChip>
		{/if}
		{#if hasLatin}<LineChip><LatinScript /></LineChip>{/if}
		<!-- The script the Chinese lines on screen are drawn in, where one of them is: on a Chinese or Cantonese film the
			spoken line's, on any other the translations'. -->
		{#if hasHan && drawnHan.length}<LineChip><HanScript drawn={drawnHan} sets={chineseFilm ? 'spoken' : 'reader'} /></LineChip>{/if}
		<!-- "Signs": text in the picture translated (signs, captions, screens, titles), as subtitlers call it; not road signs,
			signatures or sign language. -->
		{#if signs.length}<LineChip><label><input type="checkbox" bind:checked={signsOn.on} onchange={keepSigns} /><LineIcon name="signs" />{t('watch.player.signs')}</label></LineChip>{/if}
	{/if}
	</div>
	{#if source}<div class="source">{@render source()}</div>{/if}
</div>
<!-- What can be done with the film. -->
{#if !plain || actions}
	<div class="actions player-actions">
		{@render actions?.()}
		{#if !plain}<DownloadMenu subtitles={saveSubs} all={(learnsub?.translations.length ?? 0) > 1 ? saveAllSubs : undefined} />{/if}
	</div>
{/if}
{#if foot}<div class="player-foot">{@render foot()}</div>{/if}
{#if saveError}<p class="error small">{saveError} <ReportButton detail={saveError} /></p>{/if}

<style>
	/* The lines' chips at the row's start and the source at its end; where the two don't fit one row, the source takes the
	   next one, from its start. */
	.player-bar { gap: 10px; justify-content: space-between; }
	.lines, .source { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; min-width: 0; }
	.lines:empty { display: none; }
	.player-bar .swap { padding: 0 8px; font-size: 15px; }
	/* The chip's key, dim after its name. */
	.lines kbd { margin-inline-start: -2px; font: inherit; font-size: 12px; color: var(--dim); }
	.player-actions { margin-top: 12px; }
	/* The actions' borders are as quiet as the chips': the film is what the page is for. */
	.player-actions :global(.btn:not(:disabled)) { border-color: color-mix(in srgb, var(--ink) 28%, var(--bg)); }
	.player-actions :global(.btn:hover:not(:disabled)) { border-color: var(--ink); }
	.player-foot { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: center; margin-top: 12px; font-size: 14px; }
	.player-foot:empty { display: none; }
	.source { font-size: 14px; }
	/* Windowed, the film takes the page's width and the window's height under the header and the controls. */
	video-player { display: block; margin-top: 8px; }
	.learn-player:not(:fullscreen):not(.expanded) .viewport { --fit-h: max(180px, calc(100dvh - var(--player-head) - 88px)); flex: none; height: var(--fit-h); aspect-ratio: auto; }
	.learn-player.tight:not(:fullscreen):not(.expanded) .viewport { height: auto; aspect-ratio: var(--ar); max-height: var(--fit-h); }
	.learn-player { --hl: #ececea; --bar: 50px; --seek: calc(var(--bar) / 2); display: flex; flex-direction: column; background: var(--player-frame); color: #f5f5f5; width: 100%; overflow: hidden; }
	/* The chat, when there is one, runs the stage's full height beside the picture and its controls. */
	.stage { display: flex; min-height: 0; }
	.main { position: relative; flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
	.viewport { position: relative; flex: 1; min-width: 0; aspect-ratio: var(--ar); container-type: size; background: #000; min-height: 0; }
	.side { position: relative; flex: 0 0 var(--chat-w); max-width: 60%; display: flex; min-height: 0; contain: size; background: var(--player-side); }
	.side.over { position: absolute; right: 0; top: 0; bottom: 0; z-index: 1; max-width: 60%; width: var(--chat-w); background: transparent; pointer-events: none; }
	.side.over > :global(*) { pointer-events: auto; }
	.grip { flex: 0 0 6px; cursor: col-resize; background: #ffffff0c; touch-action: none; }
	.grip:hover, .grip:focus-visible { background: #ffffff30; }
	.side.over .grip { background: transparent; }
	.side.over .grip:hover, .side.over .grip:focus-visible { background: #ffffff30; }
	.controls [inert] { opacity: .45; }
	@media (max-width: 700px) {
		.stage.with-side:not(.side-over) { flex-direction: column; }
		.stage.with-side:not(.side-over) .side { flex-basis: 260px; max-width: none; }
		.stage.with-side:not(.side-over) .grip { display: none; }
		.learn-player:not(:fullscreen):not(.expanded) .viewport { height: auto; aspect-ratio: var(--ar); }
		.icon-button.tight-toggle { display: none; } /* narrow, the film is always at its own height */
	}
	.picture { position: absolute; width: min(100cqw, calc(100cqh * var(--ar))); height: min(100cqh, calc(100cqw / var(--ar))); left: 50%; top: 50%; transform: translate(-50%, -50%); container-type: size; }
	video { display: block; width: 100%; height: 100%; }
	.plain-subtitles { position: absolute; bottom: 6%; left: 4%; right: 4%; pointer-events: none; text-align: center; white-space: pre-line; font-size: calc(clamp(14px, 4cqh, 42px) * var(--size)); line-height: 1.3; color: oklch(.97 0 0); text-shadow: 0 1px 3px oklch(.1 0 0), 1px 0 2px oklch(.1 0 0), -1px 0 2px oklch(.1 0 0); }
	.controls { position: relative; flex-shrink: 0; padding: 0; background: var(--player-controls); color-scheme: dark; }
	.control-row { display: flex; align-items: center; }
	.icon-button, select { font: inherit; color: #d5cdc9; background: transparent; border: 0; cursor: pointer; transition: background 120ms, color 120ms; }
	.icon-button { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 40px; height: var(--bar); padding: 0; flex-shrink: 0; }
	.play { color: #fff; }
	.icon-button:disabled { opacity: 0.3; cursor: default; }
	.icon-button[aria-pressed="true"] { color: var(--hl); background: color-mix(in srgb, var(--hl) 9%, transparent); }
	.active-dot { position: absolute; bottom: 3px; width: 3px; height: 3px; border-radius: 50%; background: currentColor; }
	.volume-controls { display: flex; align-items: center; }
	.clock { margin-left: 12px; white-space: nowrap; font: 12px var(--sans); font-variant-numeric: tabular-nums; color: #eae5e3; }
	.duration { color: #a69992; }
	.spacer { flex: 1; }
	.speed-control { position: relative; display: flex; align-items: center; }
	.speed-control :global(svg) { position: absolute; width: 12px; height: 12px; right: 5px; pointer-events: none; color: #a69992; }
	select { appearance: none; height: var(--bar); padding: 0 20px 0 8px; min-width: 65px; font-size: 12px; font-variant-numeric: tabular-nums; }
	option { color: #f5f5f5; background: #2b2420; }
	/* Where the browser draws a select's menu in the page (Chromium), the speeds open as a list of the player's own, upwards
	   from the control wherever that is at the screen's foot: with Tight display off, and in full screen. The system's menu
	   opens over the control and is cut off by the screen's edge there. Tight, or on a phone, the controls are mid-page and
	   the list opens on the side with more room. */
	@supports (appearance: base-select) {
		.speed-control select, .speed-control select::picker(select) { appearance: base-select; }
		.speed-control select { align-items: center; }
		.speed-control select::picker-icon { display: none; }
		.speed-control select::picker(select) { margin-block: 4px; padding: 4px; border: 0; background: #2b2420; box-shadow: 0 6px 24px #0008; }
		.speed-control option { padding: 6px 10px; font-size: 12px; font-variant-numeric: tabular-nums; }
		.speed-control option:hover, .speed-control option:focus-visible { background: #ffffff14; outline: none; }
		.speed-control option:checked { color: #fff; }
		.learn-player:is(:fullscreen, .expanded) .speed-control select::picker(select) { position-area: block-start span-inline-end; position-try-fallbacks: none; }
		@media (min-width: 701px) {
			.learn-player:not(.tight) .speed-control select::picker(select) { position-area: block-start span-inline-end; position-try-fallbacks: none; }
		}
	}
	media-time-slider, media-volume-slider { position: relative; display: flex; align-items: center; height: var(--bar); cursor: pointer; touch-action: none; }
	media-time-slider { height: var(--seek); }
	media-volume-slider { width: 64px; }
	media-slider-track { position: absolute; left: 0; right: 0; height: var(--line); background: #ffffff24; }
	/* The timeline is drawn as tall as it can be grabbed. */
	media-time-slider media-slider-track { height: 100%; }
	media-slider-buffer, media-slider-fill { position: absolute; left: 0; height: 100%; }
	media-slider-buffer { width: var(--media-slider-buffer); background: var(--player-buffered); }
	media-slider-fill { width: var(--media-slider-fill); background: var(--player-dim); }
	.behind { position: absolute; top: 0; height: 100%; background: var(--player-behind); pointer-events: none; }
	media-volume-slider media-slider-fill { background: #bcb0aa; }
	media-slider-thumb { position: absolute; left: var(--media-slider-fill); width: 10px; height: 10px; border-radius: 50%; background: #fff; transform: translateX(-50%); opacity: 0; transition: opacity 120ms; }
	media-time-slider:hover media-slider-thumb, media-time-slider:focus-within media-slider-thumb,
	media-volume-slider:hover media-slider-thumb, media-volume-slider:focus-within media-slider-thumb { opacity: 1; }
	/* The time under the pointer on the timeline, and a picture of the film there: above the timeline, over the foot of
	   the picture. */
	.scrub-preview { bottom: calc(100% + 4px); z-index: 3; display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 3px 6px; background: #1b1614; box-shadow: 0 2px 12px #0009; font: 12px var(--sans); font-variant-numeric: tabular-nums; color: #eae5e3; visibility: hidden; }
	.scrub-preview.scrubbing { visibility: visible; }
	.scrub-preview.pictured:not(.in-picture) { padding: 4px 4px 3px; }
	.scrub-preview canvas { display: none; }
	.scrub-preview.pictured:not(.in-picture) canvas { display: block; }
	/* ... or over the film, covering its subtitles, which are of where it plays. */
	.scrub-picture { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; visibility: hidden; }
	.scrub-picture.shown { visibility: visible; }
	.loop-range { position: absolute; top: 0; height: 100%; background: color-mix(in srgb, var(--hl) 25%, transparent); border-inline: 2px solid var(--hl); pointer-events: none; box-sizing: border-box; }
	.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
	:global(.learn-player :focus-visible) { outline: 2px solid var(--hl); outline-offset: 1px; }
	.learn-player:fullscreen, .learn-player.expanded { width: 100%; height: 100%; }
	/* The frame runs to the page's edges (the body's width, which leaves out a scrollbar). */
	.learn-player:not(:fullscreen):not(.expanded) { width: 100cqw; margin-inline: calc(50% - 50cqw); }
	.learn-player.expanded { position: fixed; inset: 0; width: 100vw; height: 100dvh; z-index: 1000; }
	.learn-player:fullscreen .stage, .learn-player.expanded .stage { flex: 1; position: relative; }
	.learn-player:fullscreen .viewport, .learn-player.expanded .viewport { flex: 1; aspect-ratio: auto; }
	/* In fullscreen the controls are where they are windowed, at the picture's foot, over it: the subtitles under them
	   take no pointer events, and the controls hide when the pointer is still. The chat over the picture stops above them. */
	.learn-player:fullscreen .side.over, .learn-player.expanded .side.over { bottom: var(--controls-h); }
	.learn-player:fullscreen .controls, .learn-player.expanded .controls { position: absolute; bottom: 0; left: 0; right: 0; z-index: 2; background: color-mix(in srgb, var(--player-controls) 95%, transparent); }
	.controls-hidden .controls { visibility: hidden; pointer-events: none; }
	/* Hidden, play still works where it is; and after a touch nothing else does, so that a touch only brings them back. */
	.controls-hidden .controls .play { visibility: visible; opacity: 0; pointer-events: auto; }
	.touch-hidden .stage, .touch-hidden .stage :global(*) { pointer-events: none !important; }
	.learn-player.touch-hidden .controls .play { pointer-events: auto !important; }
	.cursor-hidden, .cursor-hidden :global(*) { cursor: none !important; }
	@media (hover: hover) {
		.icon-button:not(:disabled):hover, select:hover { background: #ffffff0e; color: #fff; }
		.icon-button[aria-pressed="true"]:hover { color: var(--hl); background: color-mix(in srgb, var(--hl) 15%, transparent); }
	}
	/* On a phone: the icons a size up. Where the row is too long, they close up before it takes a second line. */
	@media (max-width: 700px), (pointer: coarse) and (max-height: 500px) {
		.learn-player { --bar: 52px; --seek: 26px; }
		.control-row { flex-wrap: wrap; padding: 0 4px; }
		.icon-button { flex: 1 1 32px; width: auto; max-width: 44px; } /* wrapping goes by the basis: they grow up to 44 px */
		.spacer { flex-grow: .01; }
		.icon-button :global(svg) { width: 24px; height: 24px; }
		media-volume-slider { display: none; }
		.clock { margin-left: 4px; }
		select { min-width: 48px; padding-left: 6px; }
		.duration { display: none; }
	}
	/* Stacked (a window held upright): the film, the chat, then the controls, in a column; in fullscreen the chat takes
	   what the film leaves. */
	.stage.stacked { flex-direction: column; }
	.stage.stacked .main { display: contents; }
	.learn-player .stage.stacked .viewport { order: 0; flex: none; height: auto; aspect-ratio: var(--ar); }
	.stage.stacked .side { order: 1; flex-basis: 260px; max-width: none; }
	.learn-player:is(:fullscreen, .expanded) .stage.stacked .side { flex: 1 1 0; }
	.stage.stacked .grip { display: none; }
	.learn-player .stage.stacked .controls { order: 2; position: relative; }
	@media (hover: none) {
		media-slider-thumb { opacity: 1; }
	}
	@media (prefers-reduced-motion: reduce) {
		.icon-button, select, media-slider-thumb { transition: none; }
	}
</style>
