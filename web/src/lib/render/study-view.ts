/** The study look in the player (Player.svelte): each line's sets in their colours and its spoken words' glosses
 * (Subtitles.svelte `study`), while the film is paused, and while it plays too with Advanced view on. */
import type { Theme, Unit } from './learnsub';
import type { Block } from './plan';
import { displayPlan, type PageLimits } from './pagination';

/** Subtitles' `study` and `stilled`, and whether the blocks are drawn from the paused plan (`pausedPlan`) rather than
 * the playing one: the study look while paused (unless `whenPaused` is off: the player's "Word-by-word gloss when
 * paused") or with Advanced view, at rest while paused. With Advanced view the playing plan already has room for the
 * glosses, so it is drawn paused too and nothing moves. Without the study look, a paused film's lines stay as they
 * were playing. */
export const studyView = (paused: boolean, advanced: boolean, whenPaused = true) => {
	const study = advanced || paused && whenPaused;
	return { study, stilled: paused && study, pausedPlan: paused && !advanced && whenPaused };
};

/** `th` with room planned for the src words' glosses under them (plan.ts planUnit). Only for the overlay: the `.ass`
 * download is made from the theme without it. */
export const glossed = (th: Theme): Theme => ({ ...th, show_gloss: true });

/** `glossed`, with room for a gloss's idiom lines under the translation too (plan.ts planUnit): Advanced view's alone. */
export const advancedTheme = (th: Theme): Theme => ({ ...glossed(th), show_idiom: true });

/** The blocks the player plays, navigates and repeats by: without Advanced view exactly displayPlan's, and with it planned
 * with room for the glosses and the idiom lines. */
export const playingPlan = (units: Unit[], th: Theme, trLang: string, limits: PageLimits, advanced: boolean): Block[] =>
	displayPlan(units, advanced ? advancedTheme(th) : th, trLang, limits);

/** The blocks drawn while paused without Advanced view: the playing plan's pages, each showing the same words, laid out
 * with room for their glosses, and stacked again with their heights. Their times are the playing plan's. */
export const pausedPlan = (units: Unit[], th: Theme, trLang: string, limits: PageLimits): Block[] =>
	displayPlan(units, th, trLang, limits, glossed(th));
