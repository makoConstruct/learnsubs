/** Copies the catalogues' email messages (messages/<code>.json, keys `email.`) to convex/emailMessages.json, which
 * the backend sends sign-in links in (convex/signins.ts): it can't load the site's catalogues whole. Run after
 * changing them; scripts/email-messages.spec.ts checks it was.
 *
 *   node --import tsx scripts/email-messages.ts
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../src/lib/i18n/messages/', import.meta.url));
export const OUT = fileURLToPath(new URL('../convex/emailMessages.json', import.meta.url));
const pick = (messages: Record<string, string>) => Object.fromEntries(Object.entries(messages).filter(([key]) => key.startsWith('email.')));
const read = (path: string): Record<string, string> => JSON.parse(readFileSync(path, 'utf8'));

export function emailMessages() {
	const out: Record<string, Record<string, string>> = { en: pick(read(join(dir, 'en', 'email.json'))) };
	for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
		const messages = pick(read(join(dir, name)));
		if (Object.keys(messages).length) out[name.slice(0, -5)] = messages;
	}
	return `${JSON.stringify(out, null, '\t')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(OUT, emailMessages());
