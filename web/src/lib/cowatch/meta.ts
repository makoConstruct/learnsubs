import { parseLearnsub, type Learnsub } from '../render/learnsub';
import type { EmbeddedSubtitle } from '../subs/embedded';
import { Fault } from '../fault';
import type { Index } from './head';

/** Bytes [start, end) of the film. */
export type Range = readonly [number, number];
/** What the film's source sends each peer besides the film. `index`: its video's keyframe times and byte offsets, when
 * the source could read them (film-index.ts), for the swarms to map time to bytes (head.ts). `cues`: where a Matroska
 * or WebM film's Cues are, which its player reads at its first seek (Swarm.holdsCues). */
export type Meta = { title: string; index?: Index; cues?: Range } & (
	| { kind?: 'learnsub'; learnsub: Learnsub; lang: string }
	| { kind: 'plain'; audioTrack?: number; subtitles: readonly EmbeddedSubtitle[] }
);

// What is wrong, as a code (fault.ts): a peer's bad details are a failed transfer to the viewer (Session.load).
const bad = (what: string): never => { throw new Fault(`meta.${what}`); };
const text = (v: unknown, max: number, what: string) => (typeof v === 'string' && v.length <= max ? v : bad(what));
const flag = (v: unknown, what: string) => (typeof v === 'boolean' ? v : bad(what));
const track = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : bad('trackNumber'));

function subtitles(raw: unknown): EmbeddedSubtitle[] {
	if (!Array.isArray(raw) || raw.length > 256) return bad('tracks');
	const out = raw.map((t): EmbeddedSubtitle => {
		if (!t || typeof t !== 'object' || !Array.isArray(t.cues)) return bad('track');
		const cues = t.cues.map((c: { start?: unknown; end?: unknown; text?: unknown } | null) =>
			c && Number.isFinite(c.start) && Number.isFinite(c.end) && typeof c.text === 'string'
				? { start: c.start as number, end: c.end as number, text: c.text } : bad('cue'));
		return {
			number: track(t.number), codec: text(t.codec, 100, 'codec'), language: text(t.language, 35, 'language'),
			name: text(t.name ?? '', 500, 'trackName'), isDefault: flag(t.isDefault, 'defaultFlag'), isForced: flag(t.isForced, 'forcedFlag'),
			cues, supported: flag(t.supported, 'supportedFlag'), ...(t.reason !== undefined && { reason: text(t.reason, 500, 'reason') })
		};
	});
	if (new Set(out.map((t) => t.number)).size !== out.length) bad('duplicate');
	return out;
}

export const MAX_INDEX = 8192; // entries in a film's index

/** The film's index if it is one: at most MAX_INDEX [seconds, byte] pairs, both increasing; else undefined (dropped:
 * the swarms do without). */
function index(raw: unknown): Index | undefined {
	if (!Array.isArray(raw) || !raw.length || raw.length > MAX_INDEX) return;
	let t = -1, b = -1;
	for (const e of raw) {
		if (!Array.isArray(e) || e.length !== 2 || !Number.isFinite(e[0]) || !Number.isSafeInteger(e[1]) || e[0] <= t || e[1] <= b || e[0] < 0) return;
		[t, b] = e;
	}
	return raw as Index;
}

/** Where the Cues are if that is bytes [start, end) of a film, at most MAX_CUES long; else undefined (dropped). */
function cues(raw: unknown): Range | undefined {
	if (!Array.isArray(raw) || raw.length !== 2 || !raw.every((b) => Number.isSafeInteger(b) && b >= 0)) return;
	const [a, z] = raw as [number, number];
	return a < z && z - a <= MAX_CUES ? [a, z] : undefined;
}
const MAX_CUES = 64 << 20;

/** Meta as a peer sent it, checked before it reaches the Player. Throws when it isn't. */
export function parseMeta(raw: unknown): Meta {
	if (!raw || typeof raw !== 'object') return bad('notObject');
	const m = raw as Record<string, unknown>, title = text(m.title, 1000, 'title'), x = index(m.index), c = cues(m.cues);
	const more = { ...(x && { index: x }), ...(c && { cues: c }) };
	if (m.kind === 'plain')
		return { kind: 'plain', title, ...more, ...(m.audioTrack !== undefined && { audioTrack: track(m.audioTrack) }), subtitles: subtitles(m.subtitles) };
	if (m.kind !== undefined && m.kind !== 'learnsub') return bad('kind');
	return { ...(m.kind === 'learnsub' && { kind: 'learnsub' as const }), title, ...more, lang: text(m.lang, 35, 'lang'), learnsub: parseLearnsub(m.learnsub) };
}
