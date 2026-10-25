import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { OUT, emailMessages } from './email-messages';

it('convex/emailMessages.json has the catalogues\' email messages (run scripts/email-messages.ts)', () => {
	expect(readFileSync(OUT, 'utf8')).toBe(emailMessages());
});
