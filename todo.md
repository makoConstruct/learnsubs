[] make sure subs will show when user fullscreens video player (might require a different approach to video players, can this be done cleanly? Or will it be a huge thing?)
[] pressing left in video player should go back to the beginning of the current script line/subtitle line. If the last line ended longer than 1.1 seconds ago, instead just go back 4 seconds.
[] try supporting all major languages (list the top 20 languages you think we should support, for the sake of humanity and international relations.)
[] at least add support for mandarin
[] definitely make sure/confirm that there are checks to confirm that the language of the subtitles given is the language claimed, before interring it
[] require login for free sample use, support paid use via stripe.
[] allow users to generate alternate learnsubs for a piece of media if they have alternate subtitle files, or if they want a different language generated, or if they want to regenerate the AI transcription. If there are already two learnsubs, this shouldn't be a free operation.
[] invite in some cool and good language learning communities now.
[] make learnsub style editor, allow user to choose from our defaults and their saved custom sub themes when getting a learnsub. Parameters include: outline thickness, outline color, fill color, (font? Support google fonts?) fill color when highlighted. Glow. Word displacement when spoken, positive for up, negative for down.
[] mediabunny is pinned at 1.65.2 with a local patch for laced Opus audio (web/README.md, "Patched dependencies"): check for newer releases now and then, and drop the patch once upstream fixes it.
