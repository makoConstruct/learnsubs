# Attributions

Third-party data that learnsubs ships, with the notice its licence asks for.

## CC-CEDICT

- What: the neutral tones in the pinyin shown over Mandarin words (朋友 péngyou, 时候 shíhou), taken from CC-CEDICT's
  readings. `learnsubs/langs/zh_neutral.json` is derived from it by `learnsubs/zh_neutral.py`; the release it was
  built from is the `date` in that file.
- Source: CC-CEDICT, a community-maintained Chinese-English dictionary published by MDBG,
  <https://www.mdbg.net/chinese/dictionary?page=cc-cedict>. Referenced work: CEDICT, copyright (C) 1997, 1998 Paul
  Andrew Denisowski.
- Licence: Creative Commons Attribution-ShareAlike 4.0 International,
  <https://creativecommons.org/licenses/by-sa/4.0/>. `learnsubs/langs/zh_neutral.json` is an adaptation of CC-CEDICT
  and is under the same licence.

## OpenCC

- What: which characters only simplified Chinese writes and which only traditional, by which a gloss asked for in one
  and written in the other is told (`langs.wrong_script`). `learnsubs/langs/han_scripts.json` is derived by
  `learnsubs/han_scripts.py` from OpenCC's character tables (STCharacters, TSCharacters, TWVariants, HKVariants) in
  its source's `data/dictionary`; the release they were taken from is named in that file's `source`.
- Source: OpenCC (Open Chinese Convert), by Carbo Kuo (BYVoid) and its contributors, <https://github.com/BYVoid/OpenCC>.
- Licence: Apache License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>. `learnsubs/langs/han_scripts.json` is a
  derived work, changed from the tables: it holds only characters that one table always converts and no table gives
  as the other script's, and under `many` the simplified characters with more than one traditional form, as Taiwan's
  variants write them.
