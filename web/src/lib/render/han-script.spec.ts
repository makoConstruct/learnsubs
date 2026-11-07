import { describe, expect, it } from 'vitest';
import { hanScript } from './han-script';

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
