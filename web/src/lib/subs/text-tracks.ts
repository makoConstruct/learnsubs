/** The subtitle tracks /get reads from a file and offers to make a version from: a Matroska file's (MKV, WebM, MKA)
 * SRT and ASS tracks, read with mkv.ts. Others (an MP4's tx3g, which /watch can read) can't be made from there, so the
 * notice of a better version (better-version.ts) goes by this too, and never offers what /get can't make. */
const TEXT_CODECS = ['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA'];
export const readsTextTracks = (file: { name: string }) => /\.(mkv|webm|mka)$/i.test(file.name);
export const madeFromTrack = (file: { name: string }, track: { codec: string }) => readsTextTracks(file) && TEXT_CODECS.includes(track.codec);
