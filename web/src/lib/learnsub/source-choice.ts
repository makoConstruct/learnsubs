import type { Level } from './level';

/** A version (a family's source) as the order of preference sees it. `making`: the job that made it is still queued or
 * running, so its translations may not be there yet (entries.layers). */
export type Version = { _id: string; level: Level; createdAt: number; translations: { language: string }[]; making?: boolean };
/** A viewer's choice of version for a family, and when they made it (ms). */
export type Remembered = { id: string; at: number };

/** The order of preference, best first: versions with a translation in the viewer's language before those without,
 * then the higher level, then the newer. */
export function ranked<V extends Version>(versions: readonly V[], viewer: string): V[] {
	const theirs = (v: V) => (v.translations.some((x) => x.language === viewer) ? 1 : 0);
	return [...versions].sort((a, b) => theirs(b) - theirs(a) || b.level - a.level || b.createdAt - a.createdAt);
}

/** Whether a family's film opens on a version or asks which, in the order of preference. With one version there is
 * nothing to ask; with `alwaysBest` the best opens. Otherwise the remembered choice opens, unless it's gone or a better
 * version is ready that wasn't there when it was chosen: one made since, of a higher level, above it in the order (so with
 * a translation in the viewer's language if it has one), and no longer being made. A family with no versions asks of
 * none. */
export function opening<V extends Version>(versions: readonly V[], viewer: string, remembered: Remembered | null,
	alwaysBest: boolean): { open: string } | { ask: V[] } {
	const order = ranked(versions, viewer);
	if (order.length === 1 || (alwaysBest && order.length)) return { open: order[0]._id };
	const chosen = remembered && order.find((v) => v._id === remembered.id);
	if (chosen && !order.slice(0, order.indexOf(chosen)).some((v) => !v.making && v.level > chosen.level && v.createdAt > remembered.at))
		return { open: chosen._id };
	return { ask: order };
}

/** When a choice among `versions` is remembered as made: the browser's clock, or the newest version's creation (the
 * server's clock) if that is later. A browser clock running behind would otherwise date a choice before versions it was
 * made over, and they would ask again. */
export const chosenAt = (versions: readonly { createdAt: number }[], now = Date.now()) =>
	versions.reduce((at, v) => Math.max(at, v.createdAt), now);

/** The player's offset for a member showing a source: a source keeps the times it was made with, from a member that may
 * differ from the anchor. */
export const sourceOffset = (member: number, source: number) => member - source;

/** The viewer's choice for a family, kept in this browser as `{ id, at }`. One kept before its time was (the bare id)
 * reads as chosen before every version. */
export const rememberedSource = (entryId: string): Remembered | null => {
	let kept: string | null;
	try { kept = localStorage.getItem(`learnsub-source:${entryId}`); } catch { return null; /* private window */ }
	if (kept === null) return null;
	try {
		const parsed = JSON.parse(kept);
		if (typeof parsed?.id === 'string' && typeof parsed.at === 'number') return { id: parsed.id, at: parsed.at };
	} catch { /* a bare id */ }
	return { id: kept, at: 0 };
};
export const rememberSource = (entryId: string, sourceId: string, at = Date.now()) => {
	try { localStorage.setItem(`learnsub-source:${entryId}`, JSON.stringify({ id: sourceId, at })); } catch { /* private window */ }
};
export const forgetSource = (entryId: string) => {
	try { localStorage.removeItem(`learnsub-source:${entryId}`); } catch { /* private window */ }
};
