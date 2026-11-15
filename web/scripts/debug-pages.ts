// The pages the player shows of a translation, for the learnsub debugger (learnsubs/debug/pages.py): reads
// {source, translation, limits?} (a source layer, one of its translation layers, and page limits to start from) as JSON
// on stdin, and prints the pages paginate makes of the units the Watch page makes of them (assembleTimings, rebuild),
// with the theme and limits composed as Player.svelte composes them at the player's default subtitle size.
//   node --import tsx scripts/debug-pages.ts < layers.json
// Word indices and matrices are by place in the layer's own unit (its `src` and `tr`): rebuild drops words with no
// text, and each unit says which it kept (`kept`). Times are seconds, as the player has them.
import { readingAids, readingTheme } from '../src/lib/languages';
import { assembleTimings, type SourceLayer, type TranslationLayer } from '../src/lib/learnsub/layers';
import { DEFAULT_THEME, inScript } from '../src/lib/render/learnsub';
import { DEFAULT_LIMITS, lineCount, paginate, type PageLimits } from '../src/lib/render/pagination';
import { planUnit } from '../src/lib/render/plan';
import { keptUnits, rebuild } from '../src/lib/render/rebuild';
import { parseSubtitleSizes, sizedLimits, sizedTheme } from '../src/lib/render/subtitle-size';

type Input = { source: SourceLayer; translation: TranslationLayer; limits?: Partial<PageLimits> | null };
const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const { source, translation, limits }: Input = JSON.parse(Buffer.concat(chunks).toString('utf8'));

const lang = source.lang, trLang = translation.language;
const timings = assembleTimings({ lang, source, translations: [translation] });
const units = inScript(rebuild(timings, 0).learnsub.units, 'Latn'); // latinScript() is on until the viewer turns it off
const kept = keptUnits(timings, 0);

// The player's theme: the spoken words shown, and the reading aids its language has, on for a viewer whose own language
// isn't the spoken one (picked.svelte.ts readingsFor, untouched; the viewer's language is the translation's here).
const sizes = parseSubtitleSizes(null); // the player's default: every size 100%
const readings = { above: lang !== trLang, below: lang !== trLang };
const theme = sizedTheme({ ...DEFAULT_THEME, show_src: DEFAULT_THEME.show_src,
	...readingTheme(lang, readingAids(lang) ? readings : null) }, sizes);
// sizedLimits scales DEFAULT_LIMITS for the sizes: limits given are scaled the same way (at 100%, not at all).
const base: PageLimits = { ...DEFAULT_LIMITS, ...(limits ?? {}) }, sized = sizedLimits(sizes);
const effective: PageLimits = { ...base, maxHeight: base.maxHeight * sized.maxHeight / DEFAULT_LIMITS.maxHeight,
	maxLines: Math.ceil(base.maxLines * sized.maxLines / DEFAULT_LIMITS.maxLines) };

const pages = paginate(units, theme, effective, [], trLang).map((p) => {
	const { src, tr } = kept[p.groupId].kept, words = units[p.groupId].tr_words;
	return { unit: p.groupId, part: p.part, t0: p.block.t0, t1: p.block.t1,
		text: p.translationWords.map((i) => words[i].surface).join(p.block.trJoiner), source_words: p.sourceWords.map((j) => src[j]),
		translation_words: p.translationWords.map((i) => tr[i]), ending: p.ending, warnings: p.warnings,
		lines: lineCount(p.block), height: p.block.height };
});
const out = units.map((unit, k) => {
	const { kept: { src, tr }, unit: stored } = kept[k], layer = translation.units[k];
	const planned = planUnit(unit, theme, trLang);
	// The sharpened influence the player draws by, [translation word][source word] of the layer's unit, 0 for a word dropped.
	const sharp = planned?.sharp ? layer.tr.map(() => layer.src.map(() => 0)) : null;
	planned?.sharp?.forEach((row, i) => row.forEach((x, j) => { sharp![tr[i]][src[j]] = x; }));
	return { words: { src: layer.src.length, tr: layer.tr.length }, kept: { src, tr }, src_text: stored.src_words.map((w) => w.surface), tr_text: stored.tr_words.map((w) => w.surface),
		planned: planned !== null, sharp };
});
process.stdout.write(JSON.stringify({ limits: effective, base_limits: base, subtitle_size: sizes,
	theme: { show_src: theme.show_src, show_above: theme.show_above, show_below: theme.show_below,
		reading_inline: theme.reading_inline ?? false, native: trLang },
	units: out, pages }) + '\n');
