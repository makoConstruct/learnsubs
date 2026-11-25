# Attributions

Third-party data that learnsubs ships, and third-party code and data its pipeline installs and runs, with the notice
its licence asks for.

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
  and written in the other is told (`langs.wrong_script`), a layer's script is decided (`han.script_of`) and a Taiwan
  gloss's stray simplified characters are found (`han.mend_simplified`). `learnsubs/langs/han_scripts.json` is derived by
  `learnsubs/han_scripts.py` from OpenCC's character tables (STCharacters, TSCharacters, TWVariants, HKVariants) in
  its source's `data/dictionary`; the release they were taken from is named in that file's `source`.
- Source: OpenCC (Open Chinese Convert), by Carbo Kuo (BYVoid) and its contributors, <https://github.com/BYVoid/OpenCC>.
- Licence: Apache License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>. `learnsubs/langs/han_scripts.json` is a
  derived work, changed from the tables: it holds only characters that one table always converts and no table gives
  as the other script's.

## PyCantonese

- What: the words a Cantonese line is split into, by PyCantonese's word segmenter (`pycantonese.segment`), installed in
  the pipeline's image and run there; the package itself is not copied into learnsubs or sent to viewers. It runs on
  rustling, by the same author. The segmenter's model, which the package ships, was trained on four data sets it also
  ships: the Hong Kong Cantonese Corpus (HKCanCor, K. K. Luke and May L. Y. Wong), rime-cantonese's word and
  character lists, Common Voice's Cantonese sentences and the Cantonese-Traditional Chinese Parallel Corpus (CTCPC).
  Two of those learnsubs also reads directly, from the installed package, to split a film's lines into its own words
  (`yue._lexicon`, `yue._hkcancor`): HKCanCor's words, the words it tags as names and how often each character is a
  word alone, and the keys of rime-cantonese's characters-to-Jyutping table. The package also ships the CantoMap
  corpus, which its segmenter does not use: learnsubs installs it with the package and never reads or redistributes
  it.
- Source: PyCantonese 5.0.0 by Jackson L. Lee, <https://github.com/jacksonllee/pycantonese>; rustling 0.9.0 by
  Jackson L. Lee, <https://github.com/jacksonllee/rustling>; HKCanCor, <https://github.com/fcbond/hkcancor>;
  rime-cantonese, <https://github.com/rime/rime-cantonese> and <https://github.com/CanCLID/rime-cantonese-upstream>;
  Common Voice, <https://github.com/common-voice/common-voice>; CTCPC,
  <https://huggingface.co/datasets/raptorkwok/cantonese-traditional-chinese-parallel-corpus>; CantoMap,
  <https://github.com/gwinterstein/CantoMap>.
- Licence, from the wheels' own licence files and metadata: PyCantonese, MIT License, Copyright (c) 2014-2026 Jackson
  L. Lee; rustling, MIT License, Copyright (c) 2026- Jackson L. Lee; HKCanCor, Creative Commons Attribution 4.0
  International; rime-cantonese, Creative Commons Attribution 4.0 International,
  <https://creativecommons.org/licenses/by/4.0/>; Common Voice's sentences, Mozilla Public License 2.0,
  <https://www.mozilla.org/en-US/MPL/2.0/>; CTCPC, CC0 1.0 Universal; CantoMap (installed, unused), GNU General Public
  License v3.0.

## ToJyutping

- What: the Jyutping read over Cantonese words, from ToJyutping's dictionary (its `trie.txt`), installed in the
  pipeline's image and run there.
- Source: ToJyutping 3.2.0 by the Cantonese Computational Linguistics Infrastructure Development Workgroup (CanCLID),
  <https://github.com/CanCLID/ToJyutping>. Its dictionary is built from rime-cantonese,
  <https://github.com/rime/rime-cantonese>, and is under that project's licence (below); the wheel itself does not
  name rime-cantonese.
- Licence: the code, BSD 2-Clause License, Copyright (c) 2024 Cantonese Computational Linguistics Infrastructure
  Development Workgroup (the wheel's `LICENSE`; its metadata names no licence). Its dictionary, as rime-cantonese's,
  Creative Commons Attribution 4.0 International, <https://creativecommons.org/licenses/by/4.0/>.

## cantonesedetect

- What: the check that a gloss asked for in Cantonese is Cantonese, not standard written Chinese
  (`langs.judge_variety`), by cantonesedetect's detector, installed in the pipeline's image and run there.
- Source: cantonesedetect 1.1.2 by Chaak Ming Lau, Mingfei Lau and Ann Wai Huen To,
  <https://pypi.org/project/cantonesedetect/1.1.2/>.
- Licence: MIT License, Copyright (c) 2024 粵語計算語言學基礎建設組 (CanCLID), the Cantonese Computational Linguistics
  Infrastructure Development Workgroup (the wheel's `LICENSE`; its metadata names no licence).

## CantoCaptions

- What: the conventions for written Cantonese of the CantoCaptions subtitle project, followed as facts of spelling and
  reading, as reference only: the spellings a Cantonese transcript and a Cantonese gloss are given (揾 "look for", 唔使
  "no need", 傾偈 "chat": `langs/han.py` CANTONESE rule 4 and SPELLINGS), the readings of four sentence-final particles
  from its particle table (`langs/yue.py` _PARTICLES), the spellings of the site's Cantonese catalogue (畀, 揾, 下), and
  its notes on how the particles differ, read when the Cantonese word-gloss notes were written. No text and no
  subtitles of it are copied or shipped.
- Source: CantoCaptions (粵文字幕), <https://github.com/notHulK11/CantoCaptions>: its README ("Character Conventions")
  and `standards/particle-usage`, read 2026-11-24.
- Licence: the project states none.

## Omnilingual ASR

- What: the model of the forced aligner, which times the words of every spoken language's supplied subtitles, and of
  Cantonese transcripts, against the audio (`omniasr-300m-v2` in `learnsubs/ctc/models.py`). Its weights are
  downloaded at a pinned commit and baked into the image of the CTC app (`learnsubs/ctc/remote.py`), or downloaded for
  `--local`, and read from their safetensors into transformers' `Wav2Vec2ForCTC` by renaming the tensors
  (`learnsubs/ctc/omniasr.py`); its vocabulary (the repository's `vocab.json` at the same commit) is downloaded by the
  pipeline when it aligns (`learnsubs/ctc/streams/__init__.py`, `load_vocab`). Neither is copied into learnsubs or sent
  to viewers.
- Source: `hf-audio/omniasr-ctc-300m-v2` at commit `fb9c4942543c9f3dbfa09df7d448618dd47cd1b5`,
  <https://huggingface.co/hf-audio/omniasr-ctc-300m-v2>, the transformers port of Meta's `omniASR_CTC_300M_v2` from
  Omnilingual ASR. Paper: arXiv:2511.09690, <https://arxiv.org/abs/2511.09690>.
- Licence: Apache License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>, Copyright (c) Meta Platforms, Inc. and
  affiliates.
