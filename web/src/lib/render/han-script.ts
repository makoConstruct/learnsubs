/** Which Chinese script each side the player draws is in, so it is tagged and drawn with that script's glyph shapes
 * (languages.ts scriptFont, langTag): the rendering the viewer reads where there is one, else the script the layer
 * records (stage 1's pipeline writes it), else, for a layer made before that, guessed from its words. */
import { HAN_SCRIPTS, type Cue, type HanScript } from '../learnsub/v3';
import { info, isChinese } from '../languages';
import type { Unit } from './learnsub';

/** Traditional/simplified character pairs, each traditional character then its simplified form: from OpenCC's
 * TSCharacters, the 100 most frequent in one episode's simplified, traditional and transcribed subtitles, and a few
 * more common ones (實 長 覺 應 處 經 東 錢 謝). A pair is left out where either character is also written in the other script,
 * Taiwan and Hong Kong forms included (著/着, 裡/里, 後/后, 隻/只, 乾/干, 牀/床, 麼/么, 眞/真). */
const PAIRS =
	'這这說说來来會会還还時时媽妈沒没個个別别過过們们點点總总戲戏發发財财開开變变現现' +
	'話话聽听給给寶宝務务兒儿記记陸陆數数嗎吗剛刚關关電电賣卖對对問问從从報报無无樣样' +
	'將将頭头爲为間间動动論论誰谁機机讓让緊紧車车趕赶負负該该燙烫揮挥幫帮帶带寫写學学' +
	'兩两導导為为腦脑滾滚請请續续夠够飯饭閨闺錯错選选進进輕轻責责謊谎誤误評评見见褲裤' +
	'裝装繼继監监當当淨净況况業业揀拣態态喬乔儀仪債债備备亂乱聲声燈灯氣气擔担內内夢梦' +
	'實实長长覺觉應应處处經经東东錢钱謝谢';
const SCRIPT = new Map<string, 'Hant' | 'Hans'>();
for (let k = 0; k < PAIRS.length; k += 2) SCRIPT.set(PAIRS[k], 'Hant').set(PAIRS[k + 1], 'Hans');

/** At least this many characters of one script, and this many times the other's, decide it. */
const MIN = 5, RATIO = 4;

/** 'Hant' or 'Hans' when the texts are clearly in one script, or null (mixed, or too little to tell: the language's
 * default script then). */
export function hanScript(texts: Iterable<string>): 'Hans' | 'Hant' | null {
	let t = 0, s = 0;
	for (const text of texts)
		for (const ch of text) {
			const script = SCRIPT.get(ch);
			if (script === 'Hant') t++;
			else if (script === 'Hans') s++;
		}
	if (t >= MIN && t >= RATIO * s) return 'Hant';
	if (s >= MIN && s >= RATIO * t) return 'Hans';
	return null;
}

/** The script a Chinese language is written in where nothing else says: its record's (`zh` simplified, `yue`
 * traditional, which a model always writes Cantonese in). */
const ownScript = (code: string) => info(code)!.script as HanScript;

/** The script one side of `units` is drawn in, where its language `code` is Chinese (Mandarin or Cantonese), else null:
 * for scriptFont and langTag. `units` are as drawn (learnsub.ts inScript), and `read` is the list that side was drawn
 * by: for 'src_words' the scripts the spoken line is drawn in (native-language.svelte.ts spokenScriptsRead), for
 * 'tr_words' those the viewer reads in (scriptsRead). So the side is in the first Han script of `read` that some word of
 * it has a form in; where none has, it is as
 * written, in `stored`, the script its layer records (Learnsub.sourceScript, RenderTranslation.script); a layer made
 * before layers recorded one is read from its words (hanScript), and where they cannot tell, the language's own.
 * Read once per layer and translation, not per frame. */
export function sideScript(units: readonly Unit[], side: 'src_words' | 'tr_words', code: string | null | undefined, stored?: HanScript | null,
	read: readonly string[] = []): HanScript | null {
	if (!isChinese(code)) return null;
	const rendered = read.find((script): script is HanScript => HAN_SCRIPTS.includes(script as HanScript)
		&& units.some((u) => u[side].some((w) => !!w.scripts && Object.hasOwn(w.scripts, script))));
	return rendered ?? stored ?? hanScript(surfaces(units, side)) ?? ownScript(code!);
}

/** The words of one side of `units`, as they are in the units given. */
function* surfaces(units: readonly Unit[], side: 'src_words' | 'tr_words') {
	for (const u of units) for (const w of u[side]) yield w.surface;
}

/** The script a language's signs (text in the picture) are drawn in, where `code` is Chinese, else null. Signs have no
 * rendering and are drawn as written, so their script is read from their texts, never from the translation's rendering
 * the viewer may be reading; where the texts cannot tell (a few characters written alike in both), `stored`, the
 * translation's recorded script; for a translation made before layers recorded one, the script read from its words
 * (`units` as stored, not as drawn: the rendering the viewer reads says nothing of how the signs were written), as
 * signs were tagged before; else the language's own. Without that guess the signs of an older traditional translation
 * whose own text is a few shared characters, or none ("OK 2024"), would be drawn in Mandarin's simplified shapes. */
export function signsScript(signs: readonly Cue[], code: string | null | undefined, stored?: HanScript | null,
	units: readonly Unit[] = []): HanScript | null {
	if (!isChinese(code)) return null;
	return hanScript(signs.map((sign) => sign[2])) ?? stored ?? hanScript(surfaces(units, 'tr_words')) ?? ownScript(code!);
}
