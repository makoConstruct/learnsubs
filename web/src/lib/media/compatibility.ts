/** Versioned, compact evidence. No decoded media is persisted. */
import { normalizeLanguage, primarySubtag } from '../languages';
export type MediaProfile = {
	version: 1;
	video: { start: number; end: number };
	audio: { start: number; end: number; track: number; language: string };
};
export type AudioWindow = { start: number; duration: number };
export type AudioReference = { version: 1; windows: (AudioWindow & { hashes: number[] })[] };
/** Why a copy was found to match or not, kept as said here for reports; the viewer reads compatMessage's. */
export type CompatReason = 'matches' | 'languages' | 'timelines' | 'audio' | 'shift' | 'evidence' | 'fewWindows' | 'coverage'
	| 'windows' | 'quiet' | 'overlap' | 'ambiguous' | 'noReference' | 'unavailable';
export type Compatibility =
	| { status: 'compatible'; reason: 'matches'; subtitleOffsetSeconds: number }
	| { status: 'incompatible' | 'unverified'; reason: CompatReason };
/** The viewer's message for a reason (compat.<this> in the catalogue): a different copy, one that couldn't be told, or why
 * nothing was checked. */
export function compatMessage(reason: CompatReason): 'matches' | 'differs' | 'unchecked' | 'languages' | 'noReference' | 'unavailable' {
	if (reason === 'matches' || reason === 'languages' || reason === 'noReference' || reason === 'unavailable') return reason;
	return reason === 'timelines' || reason === 'audio' || reason === 'shift' ? 'differs' : 'unchecked';
}

// Enabled after the supplied real-media checks and acceptance of ~124 ms timing granularity.
// Sampling still cannot certify edits between the sampled windows.
export const AUTOMATIC_REUSE_VALIDATED = true;
export const STREAM_EPSILON = 0.25;
export const HASH_SECONDS = 1365 / 11025; // Chromaprint preset_test2 cadence
const MAX_LAG = Math.floor(5 / HASH_SECONDS);

export const audioLanguage = normalizeLanguage;
// Tags that say nothing of the language, so agree with any (languagesAgree). Not languages.ts NO_LANGUAGE_CODES, which
// adds `zxx` (no speech) and `mis` (an uncoded language): those say something, and letting them agree would change what
// Convex accepts (convex/compatibility.ts), which needs REFERENCE_RULES raised.
const UNTAGGED = ['und', 'mul', ''];
/** Whether a track reported as `track` (render/track-choice.ts reportedAudioLanguage) can be audio in `language` (an entry's
 * or a job's). A track that says none (`und`, `mul`, empty) agrees with any: the fingerprint decides, and the language is
 * the one the viewer selected, which the entry compared with is in. A track reported as plain Chinese (`zh`, `zho` or
 * `chi`: ISO's macrolanguage, which on audio covers Mandarin and Cantonese alike) also agrees with Cantonese: the design
 * lets a viewer choose Cantonese for such a track, and the entry's language is then the viewer's statement, which the tag
 * does not contradict. A track reported `cmn` (its title says Mandarin) does not, and one reported `yue` agrees only with
 * Cantonese. */
export function languagesAgree(track: string, language: string): boolean {
	const [x, y] = [audioLanguage(track), audioLanguage(language)];
	const plainChinese = x === 'zh' && ['zh', 'zho', 'chi'].includes(primarySubtag(track));
	return x === y || UNTAGGED.includes(x) || UNTAGGED.includes(y) || (plainChinese && y === 'yue');
}

export function validProfile(p: MediaProfile): boolean {
	return p.version === 1 && [p.video, p.audio].every(s => Number.isFinite(s.start) && Number.isFinite(s.end)
		&& s.start >= -60 && s.end > Math.max(0, s.start) && s.end <= 86400)
		&& Number.isSafeInteger(p.audio.track) && p.audio.track >= 0 && p.audio.language.length <= 32;
}

/** Which audio a new reference reads and what the server takes. Raise it when either changes: a browser's memory that a
 * file was refused (saveas.ts) holds only for the rules that refused it. 3 (2026-11-24): a track tagged only Chinese is
 * reported as Cantonese or Mandarin when its title says so, and one reported as plain Chinese agrees with a Cantonese
 * recording, so a Cantonese recording made from a track tagged only Chinese, refused before, takes its reference. */
export const REFERENCE_RULES = 3;

export function referenceWindows(p: MediaProfile): AudioWindow[] {
	if (!validProfile(p)) throw new Error('Cannot fingerprint unknown stream timing.');
	const start = Math.max(0, p.video.start, p.audio.start), end = Math.min(p.video.end, p.audio.end);
	const duration = Math.min(30, end - start);
	if (duration <= 0) return [];
	const count = Math.min(6, Math.max(1, Math.floor((end - start) / 30)));
	return Array.from({ length: count }, (_, i) => ({ start: start + (count === 1 ? 0 : i * (end - start - duration) / (count - 1)), duration }));
}

/** Where reading a window stops in this file. A copy's audio may end up to STREAM_EPSILON before the anchor's windows do. */
export const decodeEnd = (w: AudioWindow, p: MediaProfile) => Math.min(w.start + w.duration, p.audio.end);

/** Silence to read before a window that starts up to STREAM_EPSILON before this file's audio. It keeps the hashes on the
 * anchor's timeline, or this window alone would show a lag; the comparison skips a window's first 40 hashes, about 5 s, so
 * the silence itself isn't compared. */
export const paddedFrames = (w: AudioWindow, p: MediaProfile, rate: number) => Math.max(0, Math.round((p.audio.start - w.start) * rate));

/** Mostly repeats: silence, or sound fading into it. A copy would match these hashes whatever it held. */
export const distinctive = (hashes: readonly number[]) => new Set(hashes).size * 2 >= hashes.length;

/** Where a reference's window `i` can go instead, nearest first, keeping clear of its neighbours. The first and last
 * move only inward, and a copy reads whatever windows the reference lists. */
export function otherStarts(windows: readonly AudioWindow[], i: number): number[] {
	const { start, duration } = windows[i], previous = windows[i - 1], next = windows[i + 1];
	const low = previous ? previous.start + previous.duration : start, high = next ? next.start - duration : start;
	const step = (Math.max(high - start, start - low)) / 8, starts: number[] = [];
	if (step < 0.5) return starts;
	for (let n = 1; n <= 8; n++) {
		if (start - n * step >= low - 0.001) starts.push(Math.max(low, start - n * step));
		if (start + n * step <= high + 0.001) starts.push(Math.min(high, start + n * step));
	}
	return starts;
}

export function validReference(r: AudioReference, profile: MediaProfile): boolean {
	return r.version === 1 && r.windows.length > 0 && r.windows.length <= 6 && r.windows.every((w, i) =>
		Number.isFinite(w.start) && Number.isFinite(w.duration) && w.start >= Math.max(0, profile.audio.start - STREAM_EPSILON)
		&& w.duration > 0 && w.duration <= 30 && w.start + w.duration <= profile.audio.end + STREAM_EPSILON
		&& (!i || w.start >= r.windows[i - 1].start + r.windows[i - 1].duration - 0.001)
		&& w.hashes.length <= 256 && w.hashes.every(h => Number.isInteger(h) && h >= 0 && h <= 0xffffffff));
}

function bitCount(x: number): number {
	x -= (x >>> 1) & 0x55555555;
	x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
	return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** The lag at which two windows' hashes differ least: mean differing bits per hash on the same interior at every lag
 * (`score`), and whether another lag scores the same (`tied`). Null without enough overlap. */
export function bestLag(r: number[], c: number[]): { score: number; offset: number; tied: boolean } | null {
	const end = Math.min(r.length, c.length) - MAX_LAG, n = end - MAX_LAG;
	if (n < 120) return null;
	let score = Infinity, best = 0, tied = false;
	for (let offset = -MAX_LAG; offset <= MAX_LAG; offset++) {
		let error = 0;
		for (let j = MAX_LAG; j < end; j++) {
			error += bitCount(r[j] ^ c[j + offset]);
		}
		const mean = error / n;
		if (mean < score) { score = mean; best = offset; tied = false; }
		else if (mean === score) tied = true;
	}
	return { score, offset: best, tied };
}

/** Why two tracks can't be one audio whatever they sound like: their tags disagree, or their timelines do. Each is a track,
 * so either may be the one that says less (languagesAgree): a copy's untitled track tagged only Chinese, reported `zh`,
 * agrees with an anchor reported `yue` from its title. */
export function mismatch(a: MediaProfile, b: MediaProfile): 'languages' | 'timelines' | null {
	if (!languagesAgree(a.audio.language, b.audio.language) && !languagesAgree(b.audio.language, a.audio.language)) return 'languages';
	return ['video', 'audio'].some(kind => {
		const k = kind as 'video' | 'audio';
		return Math.abs(a[k].start - b[k].start) > STREAM_EPSILON || Math.abs(a[k].end - b[k].end) > STREAM_EPSILON;
	}) ? 'timelines' : null;
}

/** Compare equal absolute windows, accepting only one unique lag shared by every window.
 * The returned correction follows subtitleTime = mediaTime + subtitleOffsetSeconds. */
export function assessCompatibility(a: MediaProfile, b: MediaProfile, ref: AudioReference, candidate: AudioReference): Compatibility {
	const result = (status: 'incompatible' | 'unverified', reason: CompatReason): Compatibility => ({ status, reason });
	if (!validProfile(a) || !validProfile(b) || !validReference(ref, a) || !validReference(candidate, b))
		return result('unverified', 'evidence');
	const differs = mismatch(a, b);
	if (differs) return result('incompatible', differs);
	if (ref.windows.length < 3 || ref.windows.length !== candidate.windows.length)
		return result('unverified', 'fewWindows');
	const span = Math.min(a.video.end, a.audio.end) - Math.max(0, a.video.start, a.audio.start);
	if (ref.windows.at(-1)!.start - ref.windows[0].start < span * 0.6) return result('unverified', 'coverage');
	let commonLag: number | undefined;
	for (let i = 0; i < ref.windows.length; i++) {
		const r = ref.windows[i], c = candidate.windows[i];
		if (Math.abs(r.start - c.start) > 0.001 || Math.abs(r.duration - c.duration) > 0.001)
			return result('unverified', 'windows');
		if ([r, c].some(w => w.duration < 20 || w.hashes.length < 120 || new Set(w.hashes).size < 16))
			return result('unverified', 'quiet');
		const lag = bestLag(r.hashes, c.hashes);
		if (!lag) return result('unverified', 'overlap');
		const { score: best, offset: bestOffset, tied } = lag;
		if (best > 2.5) return result('incompatible', 'audio');
		if (tied) return result('unverified', 'ambiguous');
		if (commonLag !== undefined && bestOffset !== commonLag) return result('incompatible', 'shift');
		commonLag = bestOffset;
	}
	return { status: 'compatible', reason: 'matches',
		subtitleOffsetSeconds: commonLag ? -commonLag * HASH_SECONDS : 0 };
}
