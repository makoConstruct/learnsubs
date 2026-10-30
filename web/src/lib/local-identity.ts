import { actMessage, makeKey, sign, type LocalKey, type Proof } from './local-key';

// This browser's local identity (convex/people.ts): a key pair made here the first time it's needed, and whether it
// has been used, kept in localStorage. How it looks is kept beside it (cowatch/look.ts keptLook). Convex learns of it
// only from what it's used for: a cowatch session it starts, joins or comes back to records its public key.
type Kept = LocalKey & { used?: boolean };
const KEPT = 'local-identity';

function read(): Kept | null {
	try { const k = JSON.parse(localStorage.getItem(KEPT) ?? 'null'); return k?.key && k.secret ? k : null; } catch { return null; }
}
function write(k: Kept) {
	try { localStorage.setItem(KEPT, JSON.stringify(k)); } catch { /* private window: this tab's only */ }
}
/** The one this tab made, for while it can't be kept. */
let made: Promise<Kept | null> | null = null;

/** This browser's local identity, made first if `make`. Null without one, or where none can be made (no WebCrypto:
 * not a secure context). */
export async function localIdentity(make = true): Promise<Kept | null> {
	const k = read();
	if (k) return k;
	if (!make) return made && (await made);
	return (made ??= makeKey().then((k) => { write(k); return k; }, () => null));
}

/** Its signature, for a call to cowatch session `token` that records who this is (people.ts proof), at server time
 * `at`. That uses the identity. */
export async function actAs(token: string, at: number): Promise<Proof | undefined> {
	const k = await localIdentity();
	if (!k) return undefined;
	if (!k.used) write((k.used = true, k));
	return { key: k.key, at, signature: await sign(k, actMessage(k.key, token, at)) };
}

/** Once merged into an account: the next one is new. */
export function forgetLocalIdentity() {
	made = null;
	try { localStorage.removeItem(KEPT); } catch { /* private window */ }
}
