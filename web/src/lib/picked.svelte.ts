import { HAN_SCRIPTS, type HanScript } from './learnsub/v3';

/** What the visitor brought, kept while they move between pages. The video never leaves the browser, but its
 * fingerprint is looked up in the archive, per audio track (entries.byFile), as soon as it's chosen on the Get and Watch
 * pages (a watching session's controller is asked first; a video this browser remembered is looked up again on a plain player); a job
 * sends its extracted audio, subtitle text and fingerprint. */
export const picked: {
	file: File | null;
	handle: FileSystemFileHandle | null; // where the browser offers one: lets outputs be saved beside the video
	fp: string | null;
	// A version to be made of recording `no` from the video `file`, chosen on its title's page: the spoken text it is to
	// be made from (a subtitle track of the video, or a subtitle file; none: the form's defaults). /get takes it on
	// arrival, once, and only for that video.
	making: { no: number; file: File; spoken?: { track: number } | { file: File } } | null;
} = $state({
	file: null,
	handle: null,
	fp: null,
	making: null
});

/** Which learner readings go with the spoken words (languages.ts READING_AIDS: `above` is the aid over or in place of the
 * words, such as furigana or pinyin; `below` the romanized line under them), on screen and in saved .ass files. Kept in this
 * browser; a switch the viewer hasn't touched is unset, and goes by readingsFor's default. Kept as `furigana` and `romaji`
 * until 2026-11: those are read where the new names aren't there. */
const stored = (() => { try { return JSON.parse(localStorage.getItem('readings') ?? '{}'); } catch { return {}; } })();
const choice = (value: unknown) => (typeof value === 'boolean' ? value : undefined);
export const readings: { above?: boolean; below?: boolean } = $state({ above: choice(stored.above ?? stored.furigana), below: choice(stored.below ?? stored.romaji) });
export const keepReadings = () => { try { localStorage.setItem('readings', JSON.stringify(readings)); } catch { /* private window */ } };
/** The readings on for words spoken in `lang`: the viewer's choice, or on unless it's their own language (`native`). */
export function readingsFor(lang: string, native: string): { above: boolean; below: boolean } {
	const fallback = lang !== native;
	return { above: readings.above ?? fallback, below: readings.below ?? fallback };
}

/** Whether a learnsub's signs (text in the picture, translated) are shown. Kept in this browser; untouched, they are. */
export const signsOn: { on: boolean } = $state({ on: (() => { try { return localStorage.getItem('signs') !== 'false'; } catch { return true; } })() });
export const keepSigns = () => { try { localStorage.setItem('signs', String(signsOn.on)); } catch { /* private window */ } };

/** Whether a family's film opens on its best version (source-choice.ts `ranked`), whatever was chosen before, without
 * asking which. Kept in this browser; untouched, it is off. */
export const bestVersion: { on: boolean } = $state({ on: (() => { try { return localStorage.getItem('best-version') === 'true'; } catch { return false; } })() });
export const keepBestVersion = () => { try { localStorage.setItem('best-version', String(bestVersion.on)); } catch { /* private window */ } };

/** Whether what is stored in two scripts is read in Latin: a translation in a language with a second script
 * (languages.json `second`; Serbian, stored in Cyrillic), and the site's own text in such a language. Kept in this
 * browser; untouched, it is on (DESIGN.md: Serbian is written in Latin script). */
const keptLatin = (() => { try { return localStorage.getItem('latinScript'); } catch { return null; } })();
const script: { latin?: boolean } = $state({ latin: keptLatin === 'true' ? true : keptLatin === 'false' ? false : undefined });
export const latinScript = () => script.latin ?? true;
export function setLatinScript(on: boolean) {
	script.latin = on;
	try { localStorage.setItem('latinScript', String(on)); } catch { /* private window */ }
}

const keptHanScript = (key: string) => { try { const kept = localStorage.getItem(key); return HAN_SCRIPTS.find((s) => s === kept); } catch { return undefined; } };
const keepHanScript = (key: string, script: HanScript | null) => {
	try { if (script) localStorage.setItem(key, script); else localStorage.removeItem(key); } catch { /* private window */ }
};

/** The script the viewer chose to read Chinese in, simplified or traditional: their own language's (the site's catalogue
 * for a Chinese reader), every Chinese translation line and the word glosses under spoken words (design: "The reader's
 * script"; 2026-11-25 design, part 7). Kept in this browser; untouched, it is unset, and native-language.svelte.ts
 * readerScript derives one from the viewer's language and their browser's tag for it. Anything else kept there reads as
 * unset. */
const han: { script?: HanScript; spoken?: HanScript } = $state({ script: keptHanScript('chineseScript'), spoken: keptHanScript('spokenChineseScript') });
export const chosenChineseScript = () => han.script;
/** `null` forgets the choice. */
export function setChineseScript(script: HanScript | null) {
	han.script = script ?? undefined;
	keepHanScript('chineseScript', script);
}

/** The script the viewer chose to draw a film's spoken Chinese or Cantonese line in, apart from the one they read their
 * own language in (2026-11-25 design, part 7: a Mandarin reader learning Cantonese reads its line as Hong Kong writes it,
 * and their translation and the site stay simplified). Set by the player's script switch on a film in Chinese or
 * Cantonese. Kept in this browser; untouched, it is unset, and native-language.svelte.ts spokenLineScript follows the
 * reader's script, so a browser that kept only `chineseScript` draws every line as it did. Anything else kept there reads
 * as unset. */
export const chosenSpokenChineseScript = () => han.spoken;
/** `null` forgets the choice. */
export function setSpokenChineseScript(script: HanScript | null) {
	han.spoken = script ?? undefined;
	keepHanScript('spokenChineseScript', script);
}
