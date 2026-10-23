import { afterEach, describe, expect, it } from 'vitest';
import { fmtN } from './format';
import { setDisplayLocale } from './languages';

afterEach(() => setDisplayLocale('en'));

describe('fmtN', () => {
	it('writes counts the site language\'s way', () => {
		expect(fmtN(1234.4)).toBe('1,234');
		setDisplayLocale('de');
		expect(fmtN(1234.4)).toBe('1.234');
	});
});
