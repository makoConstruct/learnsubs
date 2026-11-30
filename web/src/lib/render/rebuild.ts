/** The units of a learnsub file (learnsubs/timings.py), built from its own text: timings and influences, with words
 * referred to by position in their subtitle cue. Free of the site's catalogue so plain node can run it (the debugger's
 * scripts/debug-pages.ts); timings.ts is what the site imports, and says a missing translation in the viewer's words. */
import type { Learnsub, Unit, Word } from './learnsub';
import { defaultTranslation, type Timings } from '../learnsub/versions';

/** The selected translation isn't in the learnsub. */
export class NoSuchTranslation extends Error {}

type Runs = number[]; // [a, b, a2, b2, ...]: spans of the cue's canonical text

const CORE = /^[^\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}_]+$/gu;
const word = (text: string | null | undefined, runs: Runs): Word => {
	let s = '';
	const characters = [...(text ?? '')]; // Python references Unicode codepoints, not UTF-16 units.
	for (let k = 0; k < runs.length; k += 2) s += characters.slice(runs[k], runs[k + 1]).join('');
	s = s.replace(/\n/g, ' ');
	return { surface: s, core: s.replace(CORE, '') };
};

/** The units of one translation, from the learnsub's own text, each with the places in its stored unit of the words it
 * keeps (`kept`): words with no text are dropped, with their influences. */
export function keptUnits(learnsub: Timings, selection: number): { unit: Unit; kept: { src: number[]; tr: number[] } }[] {
	const translation = learnsub.translations[selection];
	if (!translation) throw new NoSuchTranslation();
	const texts = { src: learnsub.source.texts, tr: translation.texts };
	const also = Object.entries(translation.scripts ?? {});
	// The spoken lines in each other script they are rendered in (Chinese: simplified beside traditional), each line as
	// long in code points as the stored one (v3.ts validateSourceScripts), so a word's runs place it in either.
	const spokenAlso = Object.entries(learnsub.source.scripts ?? {});
	return translation.units.map((u, id) => {
		const src = u.src.map(([cue, runs, start, end], j): Word => {
			const r = u.read?.[j], gloss = u.glosses?.[j];
			// Its gloss, and the gloss in each other script that has one for it.
			const glossed = gloss ? also.flatMap(([script, s]) => { const g = s.glosses?.[id]?.[j]; return g ? [[script, g] as const] : []; }) : [];
			// The word in each rendering of the spoken line: the same runs, in that rendering's line.
			const forms = spokenAlso.map(([script, rendering]) => [script, word(rendering.texts[cue], runs)] as const);
			return { ...word(texts.src?.[cue], runs), cue, start, end, ...(r && { above: r[0], below: r[1] }),
				...(gloss && { gloss }), ...(glossed.length && { glosses: Object.fromEntries(glossed) }),
				...(forms.length && { scripts: Object.fromEntries(forms) }) };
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
		// A group keeps its kept words, at their places among them; one left without a side or with fewer than three
		// words is dropped.
		const at = (keep: number[], places: number[]) => places.flatMap((p) => { const k = keep.indexOf(p); return k < 0 ? [] : [k]; });
		const groups = (u.groups ?? []).map(([s, e]): [number[], number[]] => [at(keepS, s), at(keepE, e)])
			.filter(([s, e]) => s.length && e.length && s.length + e.length >= 3);
		// A gloss's idiom line (v3.ts TimingUnit `idiom`): its words in their line of the translation's `idioms`, in each
		// other script that has the line, their influence on the kept spoken words, and their groups kept as the unit's.
		let idiom: Unit['idiom'];
		if (u.idiom && translation.idioms) {
			const lines = translation.idioms.texts, i = u.idiom;
			const words = i.tr.map(([cue, runs], k): Word => {
				const forms = also.flatMap(([script, r]) => { const at = r.idioms?.tr[id]?.[k]; return at ? [[script, word(r.idioms!.texts[cue], at[1])] as const] : []; });
				return { ...word(lines?.[cue], runs), ...(k === 0 && { br: true }), ...(forms.length && { scripts: Object.fromEntries(forms) }) };
			});
			const keepI = words.flatMap((w, k) => (w.surface ? [k] : []));
			if (keepI.length) {
				const inf = i.influence && keepS.length ? keepI.map((k) => keepS.map((j) => i.influence![k][j])) : null;
				const ig = (i.groups ?? []).map(([s, e]): [number[], number[]] => [at(keepS, s), at(keepI, e)])
					.filter(([s, e]) => s.length && e.length && s.length + e.length >= 3);
				idiom = { words: keepI.map((k) => words[k]), influence: inf, ...(ig.length && { groups: ig }) };
			}
		}
		const unit: Unit = { id, start: u.start, end: u.end, src_words: keepS.map((j) => src[j]), tr_words: keepE.map((i) => tr[i]), influence,
			...(groups.length && { groups }), ...(idiom && { idiom }) };
		return { unit, kept: { src: keepS, tr: keepE } };
	});
}

const rebuildTranslation = (learnsub: Timings, selection: number) => keptUnits(learnsub, selection).map(({ unit }) => unit);

/** All callers normalize at the load boundary; rendering sees only the current format. */
export function rebuild(t: Timings, selection = defaultTranslation(t, 'en')): { learnsub: Learnsub } {
	const units = rebuildTranslation(t, selection);
	// Each layer's Han script, where the pipeline recorded it (v3.ts SourceTrack, Translation): what its stored text is
	// in, so the script a side is drawn in can be known rather than guessed from its words (han-script.ts sideScript,
	// still the guess for a layer made before scripts were recorded).
	// A gloss's region, where it has one, tells two glosses in one language apart (v3.ts Translation).
	const translations = t.translations.map(({ kind, language, region, script }, i) =>
		({ kind, language, ...(region !== undefined && { region }), ...(script && { script }), units: i === selection ? units : rebuildTranslation(t, i) }));
	return { learnsub: { version: 3, units, translations,
		...(t.source.script && { sourceScript: t.source.script }),
		...(t.audioTrack !== undefined && { audioTrack: t.audioTrack }),
		...(t.subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }),
		...(t.signs && { signs: t.signs }) } };
}
