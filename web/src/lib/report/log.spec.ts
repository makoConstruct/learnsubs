import { beforeEach, describe, expect, it } from 'vitest';
import { ConvexError } from 'convex/values';
import { clear, describe as describeError, entries, install, note, record } from './log';

beforeEach(clear);

describe('the report log', () => {
	it('keeps the last 50 entries, counting repeats instead of adding them', () => {
		for (let i = 0; i < 60; i++) record('note', `n${i}`);
		record('note', 'n59'); record('note', 'n59');
		const log = entries();
		expect(log).toHaveLength(50);
		expect(log[0].text).toBe('n10');
		expect(log[49]).toMatchObject({ text: 'n59', n: 3 });
	});
	it('says what an error was: a server error\'s code, else its name, message and a few frames', () => {
		expect(describeError(new ConvexError({ code: 'make.off', params: {} }))).toBe('make.off {}');
		expect(describeError(new TypeError('bad'))).toMatch(/^TypeError: bad @ /);
		note('get', new DOMException('stop', 'AbortError'));
		note('get', 'Upload failed');
		expect(entries().map((e) => e.text)).toEqual(['get: Upload failed']);
	});
	it('records uncaught errors and rejections, without URLs, until uninstalled', () => {
		const target = new EventTarget() as unknown as Window;
		const stop = install(target);
		target.dispatchEvent(Object.assign(new Event('error'), { error: new Error('at https://r2.example/x?sig=1') }));
		target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'nope' }));
		stop();
		target.dispatchEvent(Object.assign(new Event('error'), { error: new Error('later') }));
		expect(entries().map((e) => [e.kind, e.text.split(' @ ')[0]])).toEqual([['error', 'Error: at [url]'], ['rejection', 'nope']]);
	});
});
