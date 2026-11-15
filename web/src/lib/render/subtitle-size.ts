/** How large the player draws subtitles, in percent, kept in this browser. Only what's on screen: saved files keep the
 * theme's sizes. */
import type { Theme } from './learnsub';
import { DEFAULT_LIMITS, type PageLimits } from './pagination';

export const SUBTITLE_SIZES = [75, 100, 125, 150, 200];
/** The sizes of the reading aid drawn over the spoken words (furigana, pinyin), in proportion to them. The theme draws it
 * large, so its scale stops at 5/3 of that: 40 over words of 32. */
export const ABOVE_SIZES = [75, 100, 125, 150, 167];
export type SubtitleSizes = { spoken: number; translation: number; above: number; plain: number };
const KEY = 'subtitle-sizes';

export function parseSubtitleSizes(raw: string | null): SubtitleSizes {
	let x: unknown;
	try { x = JSON.parse(raw ?? '{}'); } catch { x = null; }
	const o = x && typeof x === 'object' ? x as Record<string, unknown> : {};
	const size = (v: unknown, offered = SUBTITLE_SIZES) => offered.includes(v as number) ? v as number : 100;
	return { spoken: size(o.spoken), translation: size(o.translation), above: size(o.above, ABOVE_SIZES), plain: size(o.plain) };
}
export function loadSubtitleSizes(): SubtitleSizes {
	try { return parseSubtitleSizes(localStorage.getItem(KEY)); } catch { return parseSubtitleSizes(null); }
}
export function saveSubtitleSizes(s: SubtitleSizes) {
	try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private window */ }
}

/** `th` at these sizes. Lines don't wrap on screen, so their column limits shrink as their text grows. The romanized line is drawn
 * at the spoken size, and the aid over the words at its own size of theirs. */
export function sizedTheme(th: Theme, { spoken, translation, above }: SubtitleSizes): Theme {
	const s = spoken / 100, t = translation / 100;
	return {
		...th,
		src_size: th.src_size * s, above_size: th.above_size * s * above / 100, tr_size: th.tr_size * t,
		max_src_cols: th.max_src_cols / s, max_tr_cols: th.max_tr_cols / t, max_below_cols: th.max_tr_cols / s
	};
}

/** Page limits at these sizes: `base`, which assumes 100% text, scaled. Left alone, larger text would split into pages of a
 * word or two. */
export function sizedLimits({ spoken, translation }: SubtitleSizes, base: PageLimits = DEFAULT_LIMITS): PageLimits {
	const scale = Math.max(spoken, translation) / 100;
	return { ...base, maxHeight: base.maxHeight * scale, maxLines: Math.ceil(base.maxLines * scale) };
}
