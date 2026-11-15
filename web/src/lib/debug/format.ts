// Numbers in the debugger's rail.

/** A check's value or threshold: integers whole, others to three significant figures. */
export const num = (v: number | null) => v === null ? '—' : Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(3)));

/** A duration: tenths of a second under 10 s, whole seconds under 2 min, else minutes and seconds (rounded once). */
export function seconds(ms: number): string {
	if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
	const s = Math.round(ms / 1000);
	return s < 120 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}
