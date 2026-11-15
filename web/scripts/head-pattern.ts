/** Draws the header's backdrop (src/lib/HeadPattern.svelte) to src/lib/head-pattern.svg: each language's own name for
 * itself, cut to its first letters, in bold Noto, as outlines, so no viewer sees a missing-glyph box where they lack a
 * script's font. One tile of 13 × 6 cells, one for each language, which the header repeats as a mask.
 *
 *   node --import tsx scripts/head-pattern.ts
 *
 * Needs harfbuzzjs (a dev dependency) and the bold Noto fonts installed where fc-match finds them; the SVG is committed,
 * so builds don't. Rerun after changing the list or the sizes below. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import * as hb from 'harfbuzzjs';
import registry from '../../learnsubs/langs/languages.json' with { type: 'json' };

// One character in Han and Hangul, a syllable in the abugidas, two letters in alphabets; the name's start, except where
// that is a noun-class prefix (Kiswahili, isiZulu).
const PREFIXES: [string, string][] = [
	['af', 'Af'], ['am', 'አማ'], ['ar', 'عر'], ['az', 'Az'], ['be', 'Бе'], ['bg', 'Бъ'], ['bn', 'বা'], ['bs', 'Bo'],
	['ca', 'Ca'], ['cs', 'Če'], ['cy', 'Cy'], ['da', 'Da'], ['de', 'De'], ['el', 'Ελ'], ['en', 'En'], ['eo', 'Eo'],
	['es', 'Es'], ['et', 'Ee'], ['eu', 'Eu'], ['fa', 'فا'], ['fi', 'Su'], ['fil', 'Fi'], ['fr', 'Fr'], ['ga', 'Ga'],
	['gl', 'Ga'], ['gu', 'ગુ'], ['he', 'עב'], ['hi', 'हि'], ['hr', 'Hr'], ['hu', 'Ma'], ['hy', 'Հա'], ['id', 'In'],
	['is', 'Ís'], ['it', 'It'], ['ja', '日'], ['ka', 'ქა'], ['kk', 'Қа'], ['km', 'ខ្មែ'], ['kn', 'ಕ'], ['ko', '한'],
	['ky', 'Кы'], ['lo', 'ລາ'], ['lt', 'Li'], ['lv', 'La'], ['mi', 'Mā'], ['mk', 'Ма'], ['ml', 'മ'], ['mn', 'Мо'],
	['mr', 'म'], ['ms', 'Me'], ['my', 'မြ'], ['nb', 'No'], ['ne', 'ने'], ['nl', 'Ne'], ['pa', 'ਪੰ'], ['pl', 'Po'],
	['ps', 'پښ'], ['pt', 'Po'], ['ro', 'Ro'], ['ru', 'Ру'], ['si', 'සිං'], ['sk', 'Sl'], ['sl', 'Sl'], ['sq', 'Sh'],
	['sr', 'Ср'], ['sv', 'Sv'], ['sw', 'Sw'], ['ta', 'த'], ['te', 'తె'], ['th', 'ไท'], ['tr', 'Tü'], ['uk', 'Ук'],
	['ur', 'ار'], ['uz', 'Oʻ'], ['vi', 'Vi'], ['yue', '粵'], ['zh', '中'], ['zu', 'Zu'],
];
const COLS = 13, CELL_W = 64, CELL_H = 48, SIZE = 26;
// Alphabets share a baseline across a row; other scripts are centred on their ink.
const ALPHABETS = new Set(['Latn', 'Cyrl', 'Grek', 'Armn', 'Geor']);
const BASELINE = CELL_H / 2 + SIZE * 0.36;

const languages = registry.languages as Record<string, { script: string }>;
const fontOf = (script: string) => ['Latn', 'Cyrl', 'Grek'].includes(script) ? 'Noto Sans' : (registry.fonts as Record<string, string>)[script];

// fc-match's bold file for a family; a collection (the CJK .ttc) is searched for the face of that name.
const fonts = new Map<string, { font: hb.Font; upem: number }>();
function font(family: string) {
	let f = fonts.get(family);
	if (f) return f;
	const file = execFileSync('fc-match', ['-f', '%{file}', `${family}:bold`], { encoding: 'utf8' });
	const blob = new hb.Blob(readFileSync(file));
	let face = new hb.Face(blob, 0);
	if (file.endsWith('.ttc')) {
		for (let i = 0; i < 16; i++) {
			const each = new hb.Face(blob, i);
			if (each.getName(1, 'en') === family) { face = each; break; }
		}
	}
	if (!/bold/i.test(face.getName(4, 'en'))) throw new Error(`${family}: no bold face (got ${file})`);
	f = { font: new hb.Font(face), upem: face.upem };
	fonts.set(family, f);
	return f;
}

// A fixed shuffle (Park–Miller), so neighbouring tiles are mostly in different scripts.
let seed = 7;
const mixed = PREFIXES.map((p) => [p, (seed = (seed * 16807) % 2147483647)] as const)
	.sort((a, b) => a[1] - b[1]).map(([p]) => p);
if (mixed.length % COLS) throw new Error(`${mixed.length} prefixes don't fill rows of ${COLS}`);

const round = (d: string) => d.replace(/-?\d*\.?\d+(e-?\d+)?/g, (n) => String(Math.round(+n)));
const tiles = mixed.map(([code, text], i) => {
	const script = languages[code]?.script;
	if (!script) throw new Error(`${code}: not in languages.json`);
	const family = fontOf(script), { font: f, upem } = font(family);
	const buffer = new hb.Buffer();
	buffer.addText(text);
	buffer.guessSegmentProperties();
	hb.shape(f, buffer);
	let x = 0, top = -Infinity, bottom = Infinity;
	const glyphs: string[] = [];
	const positions = buffer.getGlyphPositions();
	for (const [j, info] of buffer.getGlyphInfos().entries()) {
		if (!info.codepoint) throw new Error(`${code}: ${family} has no glyph for ${text}`);
		const p = positions[j], d = f.glyphToPath(info.codepoint);
		if (d) {
			glyphs.push(`<path transform="translate(${x + p.xOffset} ${p.yOffset})" d="${round(d)}"/>`);
			for (const [, y] of d.matchAll(/[\d.e-]+[ ,]+([\d.e-]+)/g)) { top = Math.max(top, +y + p.yOffset); bottom = Math.min(bottom, +y + p.yOffset); }
		}
		x += p.xAdvance;
	}
	if (!glyphs.length) throw new Error(`${code}: ${family} draws nothing for ${text}`);
	const s = SIZE / upem;
	const cx = (i % COLS) * CELL_W + (CELL_W - x * s) / 2, row = Math.floor(i / COLS) * CELL_H;
	const base = ALPHABETS.has(script) ? row + BASELINE : row + CELL_H / 2 + ((top + bottom) / 2) * s;
	return `<g transform="translate(${cx.toFixed(1)} ${base.toFixed(1)}) scale(${+s.toFixed(5)} ${-+s.toFixed(5)})">${glyphs.join('')}</g>`;
});

const w = COLS * CELL_W, h = (mixed.length / COLS) * CELL_H;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${tiles.join('')}</svg>\n`;
writeFileSync(new URL('../src/lib/head-pattern.svg', import.meta.url), svg);
console.log(`src/lib/head-pattern.svg: ${w}×${h}, ${mixed.length} tiles, ${(svg.length / 1024).toFixed(1)} KB`);
