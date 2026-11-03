export const TAP_KEY = 'cowatch-tap';
export type TapSetting = { port: number; token: string };

/** This browser's setting for the debugging tap (tap.ts), if someone turned it on from the console; a link can't. */
export function tapSetting(): TapSetting | null {
	try {
		const s: unknown = JSON.parse(localStorage.getItem(TAP_KEY) ?? 'null');
		if (!s || typeof s !== 'object') return null;
		const { port, token } = s as Record<string, unknown>;
		return Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536 && typeof token === 'string' && token ? { port: port as number, token } : null;
	} catch { return null; }
}
