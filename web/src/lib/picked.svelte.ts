/** What the visitor brought, kept while they move between pages. The video never leaves the browser, but its
 * fingerprint is looked up in the archive (entries.byFile) as soon as it's chosen; a job sends its extracted audio,
 * subtitle text, file name (the entry's edition) and fingerprint (see /get's "What will be sent"). */
export const picked: {
	file: File | null;
	handle: FileSystemFileHandle | null; // where the browser offers one: lets outputs be saved beside the video
	fp: string | null;
} = $state({
	file: null,
	handle: null,
	fp: null
});

/** Which learner readings go with the spoken words (languages.ts READING_AIDS: `furigana` is the aid over or in place of the
 * words, such as furigana or pinyin; `romaji` the romanized line under them), on screen and in saved .ass files. Kept in this browser. */
const stored = (() => { try { return JSON.parse(localStorage.getItem('readings') ?? '{}'); } catch { return {}; } })();
export const readings: { furigana: boolean; romaji: boolean } = $state({ furigana: !!stored.furigana, romaji: !!stored.romaji });
export const keepReadings = () => { try { localStorage.setItem('readings', JSON.stringify(readings)); } catch { /* private window */ } };
