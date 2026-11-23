/** Display P3 colours for screens that show them (theme pause_colors_p3; themes/colours.md). P3 shares sRGB's white
 * point and transfer curve, so a colour's channels convert through linear light by one matrix. */

/** Whether this browser and the screen its window is on show Display P3. */
export const P3_QUERY = '(color-gamut: p3)';

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const enc = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
// linear sRGB to linear Display P3
const M = [
	[0.8224621, 0.177538, 0],
	[0.0331941, 0.9668058, 0],
	[0.0170827, 0.0723974, 0.9105199]
];

/** An sRGB colour's channels (0–255) as Display P3 channels (0–1). */
export function srgbToP3(rgb: number[]): number[] {
	const l = rgb.map((c) => lin(c / 255));
	return M.map((row) => enc(row.reduce((a, m, k) => a + m * l[k], 0)));
}

/** The channels (0–1) of a `color(display-p3 r g b)`. */
export function parseP3(css: string): number[] {
	const m = css.match(/^color\(display-p3 ([\d.]+) ([\d.]+) ([\d.]+)\)$/);
	if (!m) throw new Error(`not a display-p3 colour: ${css}`);
	return m.slice(1).map(Number);
}
