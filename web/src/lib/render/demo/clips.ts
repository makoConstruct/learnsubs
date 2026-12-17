/** The home page's preview clips (Demo.svelte), each a film's lines cut into one muted clip on a loop, a 4:1 band of each
 * shot, with its learnsub on the clip's own clock. Their sources and build scripts are in work/demo/ (Tange Sazen) and
 * work/demo/charade/ (Charade). */
import { info } from '../../languages';
import tangeSazen from './tange_sazen.learnsub.json';
import tangePoster from './tange_sazen.poster.jpg?inline';
import charade from './charade.learnsub.json';
import charadePoster from './charade.poster.jpg?inline';

const FRAME = 1001 / 24000;

export type DemoClip = {
	video: string;
	/** a tiny still of its first frame, shown until the video can play */
	poster: string;
	learnsub: unknown;
	/** what is spoken in it */
	lang: string;
	/** its length (s) */
	length: number;
	/** Where it pauses on its own (s): the ends of some of its lines, spread round the loop, each on its speaker's shot and
	 * clear of a cut. */
	pauses: number[];
	/** Its widest line, in the band's units (900 by 225), measured in a browser playing and paused, with a little to spare. */
	widest: number;
};

/** Tange Sazen and the Pot Worth a Million Ryo (1935): Japanese, glossed in English. */
export const TANGE_SAZEN: DemoClip = {
	video: '/demo/tange-sazen.mp4', poster: tangePoster, learnsub: tangeSazen, lang: 'ja', length: 2296 * FRAME,
	pauses: [181, 383, 661, 853, 1022, 1366, 1617, 1801, 1976, 2277].map((frame) => frame * FRAME), widest: 880
};

/** Charade (1963): English, glossed in Chinese and in Russian, for visitors learning English. */
export const CHARADE: DemoClip = {
	video: '/demo/charade.mp4', poster: charadePoster, learnsub: charade, lang: 'en', length: 991 * FRAME,
	pauses: [129, 275, 540, 742, 974].map((frame) => frame * FRAME), widest: 810
};

/** The clip for a viewer: Charade for one learning English, or learning nothing in particular whose own language isn't
 * English (as samples.ts `suits` reads it); Tange Sazen for everyone else. */
export const demoClip = (native: string, learning: string | null): DemoClip =>
	native !== 'en' && (learning ? learning === 'en' : true) ? CHARADE : TANGE_SAZEN;

/** Which of a clip's glosses a viewer reads: the one in their language, else one written in their language's script
 * (Russian for a Ukrainian; Chinese for a Japanese reader, whose kanji are Han), else the first. */
export function closestGloss(languages: readonly string[], native: string): number {
	const script = (code: string) => { const s = info(code)?.script; return s === 'Hans' || s === 'Hant' || s === 'Jpan' ? 'Han' : s; };
	const own = languages.indexOf(native);
	if (own >= 0) return own;
	const near = languages.findIndex((code) => script(code) !== undefined && script(code) === script(native));
	return near >= 0 ? near : 0;
}
