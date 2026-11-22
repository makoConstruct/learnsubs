import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { DEFAULT_THEME, type Theme, type Unit, type Word } from './learnsub';
import { visible, type Block } from './plan';
import { displayPlan, type PageLimits } from './pagination';
import { glossed, pausedPlan, playingPlan, studyView } from './study-view';
import { toAss } from './ass';
import Subtitles from './Subtitles.svelte';
import { ENGLISH } from '../i18n/index.svelte';
import { review } from '../../../scripts/catalogue';

const th: Theme = { ...DEFAULT_THEME, lead_in: 0, lead_out: 0, attack: 0, release: 0 };
const limits: PageLimits = { maxSeconds: 4, maxHeight: 300, maxLines: 8, boundary: 'natural' };
const GLOSSES = ['the first one of them', 'a second thing here', 'the third of the lot', 'and a fourth again'];
/** Four spoken words over 8 s, two sentences, each word with a gloss that wraps; `shift` moves it later and gives it
 * another id. */
function dialogue(id = 42, shift = 0, glosses = true): Unit {
	return { id, start: shift, end: shift + 8,
		src_words: ['one', 'two.', 'three', 'four.'].map((surface, i): Word => ({ surface, core: surface, start: shift + i * 2, end: shift + i * 2 + 1,
			...(glosses && { gloss: GLOSSES[i] }) })),
		tr_words: ['First', 'sentence.', 'Second', 'sentence.'].map((surface, i) => ({ surface, core: surface, br: i % 2 === 0 })),
		influence: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
}
/** A block as it can be compared: its curves sampled. */
const TIMES = [0, 0.5, 1.5, 2.5, 4.5, 6.5, 9, 10.5];
const shape = (b: Block) => ({ ...b, srcAct: b.srcAct.map((f) => TIMES.map(f)), trAct: b.trAct.map((f) => TIMES.map(f)) });
/** The words a block shows, by their places in its unit. */
const words = (b: Block) => ({ id: b.unit.id, t0: b.t0, t1: b.t1, slot: b.slot, src: b.srcLines.flat(), below: b.belowLines.flat(), tr: b.trLines.flat() });

describe('the study look in the player', () => {
	it('is asked for while paused or with Advanced view, at rest while paused, and from the paused plan only without Advanced view', () => {
		expect(studyView(false, false)).toEqual({ study: false, stilled: false, pausedPlan: false });
		expect(studyView(true, false)).toEqual({ study: true, stilled: true, pausedPlan: true });
		expect(studyView(false, true)).toEqual({ study: true, stilled: false, pausedPlan: false });
		expect(studyView(true, true)).toEqual({ study: true, stilled: true, pausedPlan: false });
	});

	it('plays without Advanced view from exactly today’s plan, with no room for glosses', () => {
		const units = [dialogue(), dialogue(43, 9)];
		const playing = playingPlan(units, th, 'en', limits, false);
		expect(playing.map(shape)).toEqual(displayPlan(units, th, 'en', limits).map(shape));
		expect(playing.length).toBeGreaterThan(2);
		expect(playing.every((b) => !b.gloss)).toBe(true);
		const html = render(Subtitles, { props: { blocks: playing, time: 0.5, theme: th, lang: 'en', trLang: 'en', ...studyView(false, false) } }).body;
		expect(html).not.toContain(GLOSSES[0]);
	});

	it('paused without Advanced view, shows the words it showed playing, the same page of a unit over several, with room for their glosses', () => {
		const unit = dialogue();
		const playing = playingPlan([unit], th, 'en', limits, false);
		expect(playing.map((b) => b.srcLines.flat())).toEqual([[0, 1], [2, 3]]);
		// Pages that just fit their height playing: planned with their glosses, the unit would be cut otherwise.
		const tight = { ...limits, maxHeight: Math.max(...playing.map((b) => b.height)) };
		const play = playingPlan([unit], th, 'en', tight, false), paused = pausedPlan([unit], th, 'en', tight);
		expect(playingPlan([unit], th, 'en', tight, true).map((b) => b.srcLines.flat())).not.toEqual(play.map((b) => b.srcLines.flat()));
		expect(paused.map(words)).toEqual(play.map(words));
		for (const [k, b] of paused.entries()) {
			expect(b.gloss).toBe(true);
			expect(b.height).toBeGreaterThan(play[k].height);
			expect(b.margin).toBe(th.margin_bottom); // at its edge of the picture
		}
		for (const t of [0.5, 2.5, 4.5, 6.5]) {
			expect(visible(paused, t).map(words)).toEqual(visible(play, t).map(words));
			const html = render(Subtitles, { props: { blocks: paused, time: t, theme: th, lang: 'en', trLang: 'en', ...studyView(true, false) } }).body;
			const [shown] = visible(paused, t);
			for (const k of shown.srcLines.flat()) expect(html).toContain(GLOSSES[k]);
			for (const k of [0, 1, 2, 3].filter((k) => !shown.srcLines.flat().includes(k))) expect(html).not.toContain(GLOSSES[k]);
		}
	});

	it('draws each gloss once in each layer, the outline’s under the fill’s (the e2e counts `.fill .gl`)', () => {
		const paused = pausedPlan([dialogue()], th, 'en', limits);
		const html = render(Subtitles, { props: { blocks: paused, time: 0.5, theme: th, lang: 'en', trLang: 'en', ...studyView(true, false) } }).body;
		const layers = html.split(/<span class="layer /).slice(1);
		expect(layers.map((l) => l.split(' ')[0])).toEqual(['outline', 'fill', 'outline', 'fill']); // the spoken line, then the translated one
		const glosses = (l: string) => [...l.matchAll(/<span class="gl[ "][^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
		expect(layers.filter((l) => l.startsWith('fill')).flatMap(glosses)).toEqual([GLOSSES[0], GLOSSES[1]]);
		expect(layers.filter((l) => l.startsWith('outline')).flatMap(glosses)).toEqual([GLOSSES[0], GLOSSES[1]]);
		expect([...html.matchAll(/class="gl[ "]/g)]).toHaveLength(4);
	});

	it('paused without Advanced view, lays blocks on screen at once out again with their paused heights, so none overlap', () => {
		const units = [dialogue(42, 0), dialogue(43, 0.5)];
		const loose = { ...limits, maxSeconds: 30 };
		const play = playingPlan(units, th, 'en', loose, false), paused = pausedPlan(units, th, 'en', loose);
		expect(paused.map(words)).toEqual(play.map(words));
		const [lower, upper] = paused;
		expect([lower.slot, upper.slot]).toEqual([0, 1]);
		expect(lower.margin).toBe(th.margin_bottom);
		expect(upper.margin).toBe(lower.margin + lower.height + th.stack_gap);
		expect(upper.margin).toBeGreaterThan(play[1].margin); // the upper block moved up for the lower one's glosses
	});

	it('with Advanced view, plans room for the glosses the whole time, so nothing moves when paused', () => {
		const units = [dialogue(), dialogue(43, 9)];
		const advanced = playingPlan(units, th, 'en', limits, true);
		expect(advanced.map(shape)).toEqual(displayPlan(units, glossed(th), 'en', limits).map(shape));
		expect(advanced.every((b) => b.gloss)).toBe(true);
		// Playing and paused alike, the player draws this plan.
		expect(studyView(false, true).pausedPlan).toBe(false);
		expect(studyView(true, true).pausedPlan).toBe(false);
		const html = render(Subtitles, { props: { blocks: advanced, time: 0.5, theme: th, lang: 'en', trLang: 'en', ...studyView(false, true) } }).body;
		expect(html).toContain(GLOSSES[0]);
	});

	it('plans a unit without glosses the same playing and paused', () => {
		const units = [dialogue(42, 0, false)];
		expect(pausedPlan(units, th, 'en', limits).map(shape)).toEqual(playingPlan(units, th, 'en', limits, false).map(shape));
		expect(playingPlan(units, th, 'en', limits, true).map(shape)).toEqual(playingPlan(units, th, 'en', limits, false).map(shape));
	});

	it('leaves the theme it is given alone: the .ass download is made from it, never with room for glosses', () => {
		const units = [dialogue(42, 0), dialogue(43, 0.5)], before = structuredClone(th);
		const ass = toAss(displayPlan(units, th, 'en'), th, 'en', 0, 'en');
		playingPlan(units, th, 'en', limits, true);
		pausedPlan(units, th, 'en', limits);
		expect(th).toEqual(before);
		expect(th.show_gloss).toBeUndefined();
		expect(toAss(displayPlan(units, th, 'en'), th, 'en', 0, 'en')).toBe(ass);
		// Made with glosses, it would stack its lines otherwise.
		expect(toAss(displayPlan(units, glossed(th), 'en'), glossed(th), 'en', 0, 'en')).not.toBe(ass);
	});
});

describe('the Advanced view button’s message', () => {
	const dir = new URL('../i18n/messages/', import.meta.url).pathname;
	const read = (path: string): Record<string, string> => JSON.parse(readFileSync(path, 'utf8'));
	it('is in English, beside Tight display', () => {
		expect(ENGLISH['watch.player.advanced']).toBe('Advanced view');
		expect(read(join(dir, 'en', 'watch.json'))['watch.player.advanced']).toBe('Advanced view');
	});
	it('is in English only: another language shows it in English, behind and not a problem', () => {
		const others = readdirSync(dir).filter((name) => name.endsWith('.json'));
		expect(others.length).toBeGreaterThan(70);
		for (const name of others) expect([name, 'watch.player.advanced' in read(join(dir, name))]).toEqual([name, false]);
		for (const name of readdirSync(join(dir, 'sources'))) expect([name, 'watch.player.advanced' in read(join(dir, 'sources', name))]).toEqual([name, false]);
		const { problems, behind } = review('fr', ENGLISH, read(join(dir, 'fr.json')), read(join(dir, 'sources', 'fr.json')));
		expect(problems).toEqual([]);
		expect(behind).toContain('watch.player.advanced');
	});
});
