/** Where a /watch link starts the film (`?t=`), in seconds: `90`, `90s`, `1m30s`, `1h2m3s`, `1:30` or `1:02:03`, with
 * decimals on the seconds. Anything else, or nothing, is null: the film starts where it would. */
export function startTime(t: string | null): number | null {
	if (!t) return null;
	const s = t.trim().toLowerCase();
	let n: number;
	const colon = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(s);
	const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/.exec(s);
	if (colon) n = Number(colon[1] ?? 0) * 3600 + Number(colon[2]) * 60 + Number(colon[3]);
	else if (units && /\d/.test(s)) n = Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
	else return null;
	return Number.isFinite(n) && n > 0 ? n : null;
}
