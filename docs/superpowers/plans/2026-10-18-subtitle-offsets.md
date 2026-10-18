# Consistent audio shifts

Approved in conversation: extend matching to ±40 fingerprint steps (~4.95 s),
accept one unique lag shared by every window, and apply its negative as the
player's subtitle offset. Keep the existing content, language, timing and reuse
validation gates. Compare a common interior with 40 hashes removed at either
end and require at least 120 comparisons per window. No finer alignment stage.

1. Matcher: positive/negative/zero lags, ambiguous and inconsistent evidence,
   insufficient overlap and search boundaries; return subtitleOffsetSeconds.
2. Storage: persist offset with the file's selected track, preserve established
   mappings and key wrappers, and default legacy mappings to zero.
3. Playback: initialize existing offset controls, reset on file/track changes,
   retain manual adjustment, propagate through downloaded timings and co-watch
   metadata without changing canonical timestamps.
4. Verification: unit and browser checks; supplied triplet; comparison benchmark
   separately from fingerprint generation; type checks and build; fresh review.

Work on feat/metadata-library. Do not commit, push, deploy, or open the reuse gate.
