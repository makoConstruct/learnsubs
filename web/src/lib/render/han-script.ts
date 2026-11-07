/** Which Chinese script a layer is written in, from its words: the player draws traditional text with traditional glyph
 * shapes (languages.ts scriptFont, langTag). Nothing is stored; a layer is read again when it is shown. */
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

/** The script one side of `units` is written in, where its language `code` is Chinese: for scriptFont and langTag.
 * Read once per layer and translation, not per frame. */
export function sideScript(units: readonly Unit[], side: 'src_words' | 'tr_words', code: string | null | undefined) {
	if (code !== 'zh') return null;
	return hanScript((function* () { for (const u of units) for (const w of u[side]) yield w.surface; })());
}
