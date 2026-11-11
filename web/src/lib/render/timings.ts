/** The learnsub file (learnsubs/timings.py): timings and influences, with words referred to by position in their
 * subtitle cue. The archive's copy carries each cue's text and is sealed (sealed.ts); `rebuild` builds the units from
 * that text. */
import type { Learnsub, Word } from './learnsub';
import { defaultTranslation, type Timings } from '../learnsub/versions';
import { t } from '../i18n/index.svelte';
export type { Timings } from '../learnsub/versions';

type Runs = number[]; // [a, b, a2, b2, ...]: spans of the cue's canonical text

const CORE = /^[^\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}_]+$/gu;
const word = (text: string | null | undefined, runs: Runs): Word => {
	let s = '';
	const characters = [...(text ?? '')]; // Python references Unicode codepoints, not UTF-16 units.
	for (let k = 0; k < runs.length; k += 2) s += characters.slice(runs[k], runs[k + 1]).join('');
	s = s.replace(/\n/g, ' ');
	return { surface: s, core: s.replace(CORE, '') };
};

/** The units of one translation, from the learnsub's own text. */
function rebuildTranslation(learnsub: Timings, selection: number) {
	const translation = learnsub.translations[selection];
	if (!translation) throw new Error(t('watch.error.noSuchTranslation'));
	const texts = { src: learnsub.source.texts, tr: translation.texts };
	const also = Object.entries(translation.scripts ?? {});
	return translation.units.map((u, id) => {
		const src = u.src.map(([cue, runs, start, end], j): Word => {
			const r = u.read?.[j];
			return { ...word(texts.src?.[cue], runs), cue, start, end, ...(r && { above: r[0], below: r[1] }) };
		});
		const tr = u.tr.map(([cue, runs], i) => {
			// A word starts a line when it starts its cue, or the cue's text breaks the line since the previous word.
			const text = texts.tr?.[cue], prev = u.tr[i - 1]?.[0] === cue ? u.tr[i - 1][1] : null;
			const br = !prev || (!!text && !!prev.length && !!runs.length && [...text].slice(prev.at(-1), runs[0]).includes('\n'));
			// The word in each other script the translation is stored in: the same word, placed in that script's line.
			const forms = also.map(([script, r]) => [script, word(r.texts[cue], r.tr[id][i][1])] as const);
			return { ...word(text, runs), ...(br && { br }), ...(forms.length && { scripts: Object.fromEntries(forms) }) };
		});
		// Words with no text are dropped, with their influences.
		const keepS = src.flatMap((w, j) => (w.surface ? [j] : []));
		const keepE = tr.flatMap((w, i) => (w.surface ? [i] : []));
		const influence = u.influence && keepS.length ? keepE.map((i) => keepS.map((j) => u.influence![i][j])) : u.influence && null;
		return { id, start: u.start, end: u.end, src_words: keepS.map((j) => src[j]), tr_words: keepE.map((i) => tr[i]), influence };
	});
}

/** All callers normalize at the load boundary; rendering sees only the current format. */
export function rebuild(t: Timings, selection = defaultTranslation(t, 'en')): { learnsub: Learnsub } {
	const units = rebuildTranslation(t, selection);
	const translations = t.translations.map(({ kind, language }, i) =>
		({ kind, language, units: i === selection ? units : rebuildTranslation(t, i) }));
	return { learnsub: { version: 3, units, translations,
		...(t.audioTrack !== undefined && { audioTrack: t.audioTrack }),
		...(t.subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }) } };
}
