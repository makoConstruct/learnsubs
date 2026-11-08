import { describe, expect, it } from 'vitest';
import { ConvexError } from 'convex/values';
import { errorText, storedErrorText } from './errors';
import { userError } from '../../convex/errors';

describe('errorText', () => {
	it('shows a server error code as its message, with its parameters', () => {
		expect(errorText(userError('common.retry'))).toBe('Something went wrong. Please try again.');
	});
	it('names a language the server gave by its code', () => {
		expect(errorText(userError('make.alreadyHasSubtitles', { language: 'de' }))).toBe('This learnsub already has German subtitles.');
	});
	it('shows the text of other errors', () => {
		expect(errorText(new ConvexError('Plain server text.'))).toBe('Plain server text.');
		expect(errorText(new Error('Local failure.'))).toBe('Local failure.');
		expect(errorText(undefined)).toBe('Something went wrong. Please try again.');
	});
});

describe('storedErrorText', () => {
	it('shows a stored code as its message, and other stored text as it is', () => {
		expect(storedErrorText('metadata.timeout')).toBe('The search took too long. Try again, or continue without a match.');
		expect(storedErrorText('metadata.timeoutRetry')).toBe('The search took too long. Try again.');
		expect(storedErrorText('Metadata lookup failed.')).toBe('Metadata lookup failed.');
	});
});
