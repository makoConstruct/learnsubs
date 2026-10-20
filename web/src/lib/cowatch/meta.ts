import { parseLearnsub, type Learnsub } from '../render/learnsub';
import type { EmbeddedSubtitle } from '../subs/embedded';

/** What the film's source sends each peer besides the film. */
export type Meta = { title: string } & (
	| { kind?: 'learnsub'; learnsub: Learnsub; lang: string }
	| { kind: 'plain'; audioTrack?: number; subtitles: readonly EmbeddedSubtitle[] }
);

const bad = (what: string): never => { throw new Error(`The film’s details from the other peer are invalid: ${what}.`); };
const text = (v: unknown, max: number, what: string) => (typeof v === 'string' && v.length <= max ? v : bad(what));
const flag = (v: unknown, what: string) => (typeof v === 'boolean' ? v : bad(what));
const track = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : bad('a track number'));

function subtitles(raw: unknown): EmbeddedSubtitle[] {
	if (!Array.isArray(raw) || raw.length > 256) return bad('the subtitle tracks');
	const out = raw.map((t): EmbeddedSubtitle => {
		if (!t || typeof t !== 'object' || !Array.isArray(t.cues)) return bad('a subtitle track');
		const cues = t.cues.map((c: { start?: unknown; end?: unknown; text?: unknown } | null) =>
			c && Number.isFinite(c.start) && Number.isFinite(c.end) && typeof c.text === 'string'
				? { start: c.start as number, end: c.end as number, text: c.text } : bad('a subtitle cue'));
		return {
			number: track(t.number), codec: text(t.codec, 100, 'a codec'), language: text(t.language, 35, 'a language'),
			name: text(t.name ?? '', 500, 'a track name'), isDefault: flag(t.isDefault, 'a default flag'), isForced: flag(t.isForced, 'a forced flag'),
			cues, supported: flag(t.supported, 'a supported flag'), ...(t.reason !== undefined && { reason: text(t.reason, 500, 'a reason') })
		};
	});
	if (new Set(out.map((t) => t.number)).size !== out.length) bad('duplicate subtitle tracks');
	return out;
}

/** Meta as a peer sent it, checked before it reaches the Player. Throws when it isn't. */
export function parseMeta(raw: unknown): Meta {
	if (!raw || typeof raw !== 'object') return bad('not an object');
	const m = raw as Record<string, unknown>, title = text(m.title, 1000, 'the title');
	if (m.kind === 'plain')
		return { kind: 'plain', title, ...(m.audioTrack !== undefined && { audioTrack: track(m.audioTrack) }), subtitles: subtitles(m.subtitles) };
	if (m.kind !== undefined && m.kind !== 'learnsub') return bad('its kind');
	return { ...(m.kind === 'learnsub' && { kind: 'learnsub' as const }), title, lang: text(m.lang, 35, 'the language'), learnsub: parseLearnsub(m.learnsub) };
}
