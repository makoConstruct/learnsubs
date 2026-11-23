import { describe, expect, it } from 'vitest';
import fixture from './fixtures/layers-han.json' with { type: 'json' };
import { assembleTimings, type Layers } from '../learnsub/layers';
import { hanScript, sideScript, signsScript } from './han-script';
import { rebuild } from './rebuild';
import type { Unit } from './learnsub';
import type { Cue } from '../learnsub/v3';

describe('hanScript', () => {
	it('reads traditional text as Hant', () => {
		expect(hanScript(['你快跟著我兩年了', '這裡是公司', '還是早點回家吧', '別慌跟著我說', '我從小跟爸媽在這店裡長大'])).toBe('Hant');
	});
	it('reads simplified text as Hans', () => {
		expect(hanScript(['你只有12个小时', '这里是公司', '您要不还是早点回家吧', '别慌跟着我说'])).toBe('Hans');
	});
	it('gives null for text written the same in both scripts', () => {
		expect(hanScript(['好的', 'EMMA', '第一'])).toBeNull();
		expect(hanScript([])).toBeNull();
	});
	it('gives null for a half-and-half mix', () => {
		const traditional = ['你快跟著我兩年了', '這裡是公司', '還是早點回家吧', '別慌跟著我說', '我從小跟爸媽在這店裡長大'];
		const simplified = ['你只有12个小时', '这里是公司', '您要不还是早点回家吧', '别慌跟着我说'];
		expect(hanScript([...traditional, ...simplified])).toBeNull();
	});
	it('keeps a long simplified text Hans when it quotes a few traditional characters', () => {
		const simplified = ['我的名字叫陆光', '这是我们的照相馆', '你说什么呢', '还没到时间', '他们会来的', '我们走吧', '这个问题没有关系'];
		expect(hanScript([...simplified, '招牌上写着「時光照相館」', 'EMMA'])).toBe('Hans');
	});
	it('counts characters that are the same in both scripts as neither', () => {
		// 著/着, 里, 后 and 只 are each used in both scripts: they decide nothing.
		expect(hanScript(['跟著我到裡面', '以後', '皇后', '五公里', '跟着我', '以后', '一隻貓', '只有'])).toBeNull();
	});
});

describe('sideScript', () => {
	const drawn = (selection: number) => rebuild(assembleTimings(structuredClone({ lang: 'zh', ...fixture.layers }) as unknown as Layers), selection).learnsub.units;
	const [zh, sr] = [drawn(0), drawn(1)];
	const words = (...lines: string[]): Unit[] => [{ id: 0, start: 0, end: 1, influence: null, src_words: lines.map((s) => ({ surface: s, core: s })), tr_words: [] }];
	it('is the rendering read where a word has it, else the script stored', () => {
		expect(sideScript(zh, 'src_words', 'zh', 'Hant')).toBe('Hant');
		expect(sideScript(zh, 'src_words', 'zh', 'Hant', ['Hans'])).toBe('Hans');
		expect(sideScript(zh, 'tr_words', 'zh', 'Hans', ['Hans'])).toBe('Hans');
		expect(sideScript(zh, 'tr_words', 'zh', 'Hans', ['Hant'])).toBe('Hant');
		expect(sideScript(sr, 'src_words', 'zh', 'Hant', ['Latn', 'Hans'])).toBe('Hans');
		expect(sideScript(sr, 'tr_words', 'sr', undefined, ['Latn', 'Hans'])).toBeNull();
	});
	it('is guessed from the words of a layer that records none, else the language\'s own, Cantonese too', () => {
		const traditional = words('你快跟著我兩年了', '這裡是公司', '還是早點回家吧', '別慌跟著我說');
		const simplified = words('你只有12个小时', '这里是公司', '您要不还是早点回家吧', '别慌跟着我说');
		expect(sideScript(traditional, 'src_words', 'zh')).toBe('Hant');
		expect(sideScript(simplified, 'src_words', 'yue')).toBe('Hans');
		expect(sideScript(words('好的', '第一'), 'src_words', 'zh')).toBe('Hans');
		expect(sideScript(words('好的', '第一'), 'src_words', 'yue')).toBe('Hant');
		expect(sideScript(words('好的'), 'src_words', 'ja')).toBeNull();
	});
});
describe('signsScript', () => {
	it('is read from the signs, which are drawn as written', () => {
		expect(signsScript([[0, 1000, '這裡是公司'], [0, 1000, '還是早點回家吧'], [0, 1000, '別慌跟著我說']], 'zh', 'Hans')).toBe('Hant');
		expect(signsScript([[0, 1000, '出口']], 'zh', 'Hant')).toBe('Hant'); // 出口 "exit": the same in both scripts
		expect(signsScript([[0, 1000, '出口']], 'zh')).toBe('Hans');
		expect(signsScript([[0, 1000, 'EXIT']], 'en', 'Hant')).toBeNull();
	});
	it('is, for a translation that records no script, read from its words where the signs cannot tell', () => {
		const translation = (...lines: string[]): Unit[] => [{ id: 0, start: 0, end: 1, influence: null, src_words: [], tr_words: lines.map((s) => ({ surface: s, core: s })) }];
		const traditional = translation('你快跟著我兩年了', '這裡是公司', '還是早點回家吧', '別慌跟著我說');
		const simplified = translation('你只有12个小时', '这里是公司', '您要不还是早点回家吧', '别慌跟着我说');
		const sign: Cue[] = [[0, 1000, 'OK 2024']];   // no Han character at all
		expect(signsScript(sign, 'zh', undefined, traditional)).toBe('Hant');
		expect(signsScript(sign, 'zh', undefined, simplified)).toBe('Hans');
		expect(signsScript(sign, 'zh', 'Hans', traditional)).toBe('Hans');   // the stored script still comes first
	});
});
