import type { SubCue } from './subs/parse';

/** What the visitor brought, kept while they move between pages. None of it leaves the browser unless they
 * start a job (then only the audio and subtitle files are uploaded). */
export const picked: {
	file: File | null;
	handle: FileSystemFileHandle | null; // where the browser offers one: lets outputs be saved beside the video
	fp: string | null;
	subs: { name: string; cues: SubCue[] }[];
} = $state({
	file: null,
	handle: null,
	fp: null,
	subs: []
});

/** Which learner readings go with the spoken words (languages.ts READING_AIDS: `furigana` is the aid over or in place of the
 * words, such as furigana or pinyin; `romaji` the romanized line under them), on screen and in saved .ass files. Kept in this browser. */
const stored = (() => { try { return JSON.parse(localStorage.getItem('readings') ?? '{}'); } catch { return {}; } })();
export const readings: { furigana: boolean; romaji: boolean } = $state({ furigana: !!stored.furigana, romaji: !!stored.romaji });
export const keepReadings = () => { try { localStorage.setItem('readings', JSON.stringify(readings)); } catch { /* private window */ } };

/** The console key, kept in this browser until there are accounts. */
export const accessKey = {
	get: () => { try { return localStorage.getItem('console-key') ?? ''; } catch { return ''; } },
	set: (k: string) => { try { localStorage.setItem('console-key', k); } catch { /* private window */ } }
};
