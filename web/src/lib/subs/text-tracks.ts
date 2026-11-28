/** The subtitle tracks /get reads from a file and offers to make a version from: a Matroska file's (MKV, WebM, MKA)
 * SRT, ASS and WebVTT tracks, read with mkv.ts. Others (an MP4's tx3g, which /watch can read) can't be made from there, so the
 * notice of a better version (better-version.ts) goes by this too, and never offers what /get can't make. */
const TEXT_CODECS = ['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/WEBVTT', 'D_WEBVTT/SUBTITLES', 'D_WEBVTT/CAPTIONS'];
export const readsTextTracks = (file: { name: string }) => /\.(mkv|webm|mka)$/i.test(file.name);
export const madeFromTrack = (file: { name: string }, track: { codec: string }) => readsTextTracks(file) && TEXT_CODECS.includes(track.codec);
/** A subtitle file a version or a translation can be made from, by its name: what the drop zones for one accept. A
 * drop isn't held to a file input's `accept`, and anything else (the video, say) would be read whole as text. */
export const isSubtitleFile = (file: { name: string }) => /\.(srt|ass|ssa|vtt)$/i.test(file.name);
