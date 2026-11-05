import type { Infer } from 'convex/values';
import type { streamsValue } from '../../../convex/schema';
import type { AudioTrack } from '../extract/audio';
import type { MkvSubTrack } from '../subs/mkv';

export type Streams = Infer<typeof streamsValue>;
type Source = { kind: 'track'; number: number } | { kind: 'file'; file: File } | { kind: 'none' };

// Tracks as read may lack a codec or name, whatever their types say.
const cut = (s: string | null | undefined) => String(s ?? '').slice(0, 120);
/** Whether a summary's text is a bare extension ("srt"), as files are summarised: never by their names. */
export const isExtension = (s: string) => /^[a-z0-9]{1,8}$/.test(s);
/** "Film.2001.EN.SRT" → "srt"; "" for a name with none. */
export const extension = (name: string) => { const x = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''; return isExtension(x) ? x : ''; };
const source = (s: Source): Streams['spoken'] =>
	s.kind === 'track' ? { track: s.number } : s.kind === 'file' ? { file: extension(s.file.name) } : null;

/** A video's streams as /get read them, and the subtitles chosen: kept on the job (jobs.create) for problem reports. */
export function streamSummary(o: { file: File; seconds?: number; audio: AudioTrack[]; subtitles: MkvSubTrack[]; probed: boolean;
	spoken: Source; translation: Source }): Streams {
	return {
		type: cut(o.file.type || extension(o.file.name)),
		...(o.seconds !== undefined && Number.isFinite(o.seconds) && { seconds: Math.round(o.seconds) }),
		audio: o.audio.slice(0, 32).map((a) => ({ number: a.number, codec: cut(a.codec), language: cut(a.language), channels: Number(a.channels) || 0 })),
		subtitles: o.subtitles.slice(0, 32).map((s) => ({ number: s.number, codec: cut(s.codec), language: cut(s.language), name: cut(s.name),
			default: !!s.isDefault, forced: !!s.isForced })),
		subtitlesProbed: o.probed,
		spoken: source(o.spoken), translation: source(o.translation)
	};
}
