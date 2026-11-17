import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { chooseSigns, signsOf, signStylesOf, type Sign } from './signs';

const read = (name: string) => readFileSync(`src/lib/subs/fixtures/${name}`, 'utf8');
const CASES: { name: string; fixture?: string; subs?: string; other?: string; styles: string[] }[] = JSON.parse(readFileSync('../tests/sign_style_cases.json', 'utf8'));
const SUBTITLE_CASES: { name: string; subs: string }[] = JSON.parse(readFileSync('../tests/subtitle_cases.json', 'utf8'));

const HEAD = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n'
	+ 'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n'
	+ 'Style: Sign,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n\n'
	+ '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const clock = (ms: number) => `${Math.floor(ms / 3_600_000)}:${String(Math.floor(ms / 60_000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
const line = (start: number, end: number, style: string, text: string) => `Dialogue: 0,${clock(start)},${clock(end)},${style},,0,0,0,,${text}\n`;
const texts = (signs: Sign[]) => signs.map(([, , t]) => t);

describe('signStylesOf', () => {
	it('agrees with ingest.sign_only_styles', () => {
		for (const c of CASES) {
			const other = c.other === undefined ? [] : lineStarts(read(c.other));
			expect([...signStylesOf(c.subs ?? read(c.fixture!), other)].sort(), c.name).toEqual(c.styles);
		}
	});
});

/** A track's line starts, ms, sorted, as the other side's are given. */
function lineStarts(text: string) {
	return [...text.matchAll(/^Dialogue:[^,]*,([^,]*),/gm)].map(([, t]) => {
		const [h, m, s] = t.split(':');
		return Math.round(((+h * 60 + +m) * 60 + +s) * 1000);
	}).sort((a, b) => a - b);
}

describe('signsOf', () => {
	it('reduces Link Click to its signs: no drawings, motion frames merged, phone group in reading order', () => {
		const s = signsOf(read('signs-link-click.ass'));
		expect(s.some(([, , t]) => t === '')).toBe(false);
		expect(s.filter(([, , t]) => t === 'Time Photo Studio')).toEqual([[115_510, 115_720, 'Time Photo Studio']]);
		const phone = s.filter(([start]) => start === 820_220);
		expect(texts(phone).map((t) => t.split('\n')[0])).toEqual(['Mom', 'Darling, are you home yet?', "I'm so sorry", "It's just that I worry about whether you're"]);
		expect(phone.every(([, end]) => end === 825_220)).toBe(true);
		expect(texts(s)).toContain('FEMALE BODY FOUND IN RIVER'); // a caption, not a song
		// the newscast: the photo's caption above the banner, the banner read left to right
		expect(texts(s)).toEqual(['Time Photo Studio', 'Emma', ...texts(phone), 'PHOTO OF DECEASED', 'Breaking News', 'FEMALE BODY FOUND IN RIVER']);
	});

	it('reads signs that start within 100 ms of each other as starting together, from the first start', () => {
		// Link Click's phone mid-scroll (13:35.75): "Darling..." is written 40 ms after the rest, "Mom" again 90 ms after
		const s = signsOf(read('signs-link-click.ass') + read('signs-link-click-scroll.ass'));
		const scroll = s.filter(([start]) => start >= 815_000 && start < 816_000);
		expect(scroll.map(([start, end, t]) => [start, end, t.split('\n')[0]])).toEqual([
			[815_750, 817_340, 'Darling, are you home yet?'], [815_750, 817_340, "I'm so sorry"], [815_750, 817_340, 'Mom'],
			[815_750, 816_170, "It's just that I worry about whether you're"]
		]);
	});

	it('orders pieces of one sign by position, top to bottom then left to right', () => {
		const s = signsOf(read('signs-evangelion.ass'));
		expect(texts(s.filter(([start]) => start === 96_360))).toEqual(['Shinji', 'Feast your eyes', 'on this!', 'Wait for me', 'until I get there', "'kay?"]);
		// a form: pieces within a row's height (2% of PlayResY) are one row, read left to right; "Ikari, Shinji" written
		// three times is one sign, placed where it was first written
		expect(texts(s.filter(([start]) => start === 1_559_820))).toEqual(['Tokyo-3 Geo-Front District F', 'Resident Registration', 'Ikari, Shinji', 'Change of address', 'Male', 'Head of household', 'Former location omitted']);
	});

	it('orders unplaced signs by their alignment and margins: top row, middle, bottom, each left to right', () => {
		// a sign style (most of its lines placed) with lines aligned by \an, or by the style (2: bottom centre)
		const an = (n: number) => line(10_000, 12_000, 'Sign', `{\\an${n}\\fad(100,100)}an${n}`);
		const signs = [3, 1, 5, 9, 7].map(an).join('') + line(10_000, 12_000, 'Sign', '{\\fad(100,100)}style') + line(10_000, 12_000, 'Sign', '{\\pos(320,200)}placed')
			+ Array.from({ length: 8 }, (_, i) => line(13_000 + i * 100, 13_050 + i * 100, 'Sign', `{\\pos(${i * 70},${i * 40})}later ${i}`)).join('');
		const dialogue = Array.from({ length: 40 }, (_, i) => line(20_000 + i * 3000, 22_000 + i * 3000, 'Default', `line ${i}`)).join('');
		expect(texts(signsOf(HEAD + signs + dialogue)).slice(0, 7)).toEqual(['an7', 'an9', 'an5', 'placed', 'an1', 'style', 'an3']);
	});

	it('keeps no karaoke but keeps the title and Next Time', () => {
		expect(signsOf(read('signs-apothecary.ass'))).toEqual([[93_150, 97_150, 'Episode 2: Chilly Apothecary'], [1_355_950, 1_370_970, 'Next Time']]);
	});

	it('gives no signs for a plain dialogue track or an SRT', () => {
		for (const name of ['plain SRT', 'comments and blank lines', 'a lyric in two scripts, styles not named for it'])
			expect(signsOf(SUBTITLE_CASES.find((c) => c.name === name)!.subs), name).toEqual([]);
	});

	it('treats a track whose signs would be most of its lines as dialogue', () => {
		const placed = Array.from({ length: 10 }, (_, i) => line(500 + i * 4000, 1500 + i * 4000, 'Sign', `{\\pos(${i * 50},${i * 30})}sign ${i}`)).join('');
		const reference = Array.from({ length: 12 }, (_, i) => ({ start: i * 4000, end: i * 4000 + 3000 }));
		expect(signsOf(HEAD + placed, reference)).toEqual([]);
		// the same signs against a longer reference are signs
		expect(signsOf(HEAD + placed, [...reference, ...reference.map(({ start, end }) => ({ start: start + 60_000, end: end + 60_000 }))])).toHaveLength(10);
	});

	it('treats a track whose signs would cover a third of the dialogue time as dialogue', () => {
		const placed = Array.from({ length: 4 }, (_, i) => line(i * 10_000, i * 10_000 + 3000, 'Sign', `{\\pos(${i * 50},${i * 30})}sign ${i}`)).join('');
		const reference = (end: number) => Array.from({ length: 12 }, (_, i) => ({ start: i * 3000, end: i * 3000 + end }));
		expect(signsOf(HEAD + placed, reference(1000))).toEqual([]); // 12 s of signs, 12 s of dialogue
		expect(signsOf(HEAD + placed, reference(3000))).toHaveLength(4); // 12 s of signs, 36 s of dialogue: a third, not more
	});

	it('drops a language over 2,000 signs or 200 KB', () => {
		// signs bunched at the start of a long track, against a reference long enough for the dialogue guard
		const dialogue = line(0, 1000, 'Default', 'first') + line(36_000_000, 36_001_000, 'Default', 'last');
		const reference = Array.from({ length: 5000 }, (_, i) => ({ start: i * 7000, end: i * 7000 + 6000 }));
		const signs = (n: number, text = (i: number) => `sign ${i}`) => Array.from({ length: n }, (_, i) => line(1000 + i * 10, 1005 + i * 10, 'Sign', `{\\pos(${i % 640},${i % 360})}${text(i)}`)).join('');
		expect(signsOf(HEAD + dialogue + signs(2000), reference)).toHaveLength(2000);
		expect(signsOf(HEAD + dialogue + signs(2001), reference)).toEqual([]);
		const long = (i: number) => `${i} ${'x'.repeat(1000)}`;
		expect(signsOf(HEAD + dialogue + signs(190, long), reference)).toHaveLength(190);
		expect(signsOf(HEAD + dialogue + signs(210, long), reference)).toEqual([]);
	});

	it('merges the same text when it touches within 100 ms, not 101', () => {
		const dialogue = Array.from({ length: 40 }, (_, i) => line(10_000 + i * 3000, 12_000 + i * 3000, 'Default', `line ${i}`)).join('');
		const track = (gap: number) => HEAD + dialogue + line(0, 1000, 'Sign', '{\\pos(10,10)}A') + line(1000 + gap, 2000, 'Sign', '{\\pos(12,10)}A') + line(500, 1500, 'Sign', '{\\pos(10,300)}B');
		expect(signsOf(track(100))).toEqual([[0, 2000, 'A'], [500, 1500, 'B']]);
		expect(signsOf(track(101))).toEqual([[0, 1000, 'A'], [500, 1500, 'B'], [1101, 2000, 'A']]);
	});

	it('leaves out a sign that ends before it starts, keeping the rest', () => {
		const dialogue = Array.from({ length: 40 }, (_, i) => line(10_000 + i * 3000, 12_000 + i * 3000, 'Default', `line ${i}`)).join('');
		const track = HEAD + dialogue + line(0, 1000, 'Sign', '{\\pos(10,10)}A') + line(5000, 4000, 'Sign', '{\\pos(10,10)}Back')
			+ line(1050, 900, 'Sign', '{\\pos(10,10)}A') + line(6000, 7000, 'Sign', '{\\pos(10,10)}C');
		expect(signsOf(track)).toEqual([[0, 1000, 'A'], [6000, 7000, 'C']]);
	});

	it('reads a sign as its plain text: tags and drawings out, \\h a space, \\N a line break, rows trimmed', () => {
		const dialogue = Array.from({ length: 40 }, (_, i) => line(10_000 + i * 3000, 12_000 + i * 3000, 'Default', `line ${i}`)).join('');
		const sign = line(0, 1000, 'Sign', '{\\pos(10,10)\\c&HFFFFFF&}OPEN {\\i1}24\\hHOURS{\\i0} \\NCome in{\\p1}m 0 0 l 10 0 10 10{\\p0}!');
		expect(signsOf(HEAD + dialogue + sign)).toEqual([[0, 1000, 'OPEN 24 HOURS\nCome in!']]);
	});
});

describe('chooseSigns', () => {
	const one: Sign[] = [[0, 1000, 'A']], three: Sign[] = [[0, 1000, 'A'], [1000, 2000, 'B'], [2000, 3000, 'C']];
	it('chooses the supplied translation, else the most signs, per language', () => {
		expect(chooseSigns([{ language: 'en', from: 'audio', signs: three }, { language: 'en', from: 'tr_subs', signs: one }]))
			.toEqual({ en: { from: 'tr_subs', signs: one } });
		expect(chooseSigns([{ language: 'eng', from: 'audio', signs: one }])).toEqual({ en: { from: 'audio', signs: one } });
		expect(chooseSigns([{ language: 'und', from: 'audio', signs: one }, { language: 'fr', from: 'audio', signs: [] }])).toEqual({});
		expect(chooseSigns([{ language: 'en-US', from: 'audio', signs: one }, { language: 'eng', from: 'src_subs', signs: three }, { language: 'fre', from: 'audio', signs: one }]))
			.toEqual({ en: { from: 'src_subs', signs: three }, fr: { from: 'audio', signs: one } });
		expect(chooseSigns([{ language: 'en', from: 'audio', signs: one }, { language: 'en', from: 'src_subs', signs: [[5, 6, 'Z']] }]))
			.toEqual({ en: { from: 'audio', signs: one } }); // first on ties
	});
});
