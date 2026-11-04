// How far the player reads ahead of where a streamed film plays (selected-media.ts), apart, so that what measures it
// (scripts/cowatch-live-lib.ts) can import it without the player.
export const READ_AHEAD_SECONDS = 12; // a streamed film's media read ahead of the playhead
export const MAX_SEGMENT_SECONDS = 30; // the longest stretch between keyframes it plays (one segment: read whole)
