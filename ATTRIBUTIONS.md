# Credits

Learnsubs is made with other people's software, data and models. This page credits them, with the notices their
licences ask for. Learnsubs's own code is under the PolyForm Noncommercial License 1.0.0,
<https://polyformproject.org/licenses/noncommercial/1.0.0>.

## In your browser

The site sends these to your browser, which runs them.

### FFmpeg

- What: the decoder of AC-3 and E-AC-3 (Dolby Digital) audio, loaded only for a film whose audio is in one of them. It
  is a WebAssembly build of FFmpeg's AC-3 and E-AC-3 coders, made and published by Mediabunny as `@mediabunny/ac3`
  1.65.2, which the site serves unchanged.
- Source: FFmpeg, <https://ffmpeg.org/>, at commit `60a2818f76dcd1fee3155b1791304af104a0fc1b`,
  <https://github.com/FFmpeg/FFmpeg/commit/60a2818f76dcd1fee3155b1791304af104a0fc1b>, with Mediabunny's patch
  `ffmpeg-ac3-encoder-audio-frame-queue.patch` applied. The patch, the bridge between FFmpeg and JavaScript, and the
  steps that build it are in Mediabunny's source, <https://github.com/Vanilagy/mediabunny/tree/main/packages/ac3>. Write
  to [dreamshrinemedia@gmail.com](mailto:dreamshrinemedia@gmail.com) and we will send you the complete source of the
  build the site serves.
- Licence: GNU Lesser General Public License, version 2.1 or later,
  <https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html>. The build enables none of FFmpeg's GPL, version 3 or
  nonfree parts. You may change it or build your own from that source and use it in its place, and reverse engineer
  the site's use of it to debug such changes.

### Mediabunny

- What: reads and decodes the video file you open, in your browser: its tracks, its audio and the frames shown as
  you scrub.
- Source: Mediabunny 1.65.2, by Vanilagy and contributors, <https://github.com/Vanilagy/mediabunny>; the decoder above
  is its `@mediabunny/ac3` package.
- Licence: Mozilla Public License 2.0, <https://www.mozilla.org/en-US/MPL/2.0/>. Its source is at the address above.

### Signalsmith Stretch

- What: plays a film's audio at another speed than its own without changing its pitch.
- Source: Signalsmith Stretch 1.3.2, <https://signalsmith-audio.co.uk/code/stretch/>.
- Licence: MIT License, Copyright (c) 2022 Geraint Luff / Signalsmith Audio Ltd.

### Other libraries

- Svelte 5.57.2, <https://github.com/sveltejs/svelte>: MIT License, Copyright (c) 2016-2025 Svelte Contributors.
- SvelteKit 3.0.1, <https://github.com/sveltejs/kit>: MIT License, Copyright (c) 2020 SvelteKit's contributors.
- Convex's client, `convex` 1.46.0, <https://github.com/get-convex/convex-backend>, and `convex-svelte` 0.14.0,
  <https://github.com/get-convex/convex-svelte>: Apache License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>.
- Video.js 10.1.0, `@videojs/html` and the `@videojs` packages it uses, <https://github.com/videojs/video.js>: Apache
  License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>, Copyright 2025-present Video.js contributors.
- rusty-chromaprint-wasm 0.1.5, <https://github.com/janis-me/rusty-chromaprint-wasm>, a WebAssembly build of
  rusty-chromaprint, <https://github.com/darksv/rusty-chromaprint>, which fingerprints a film's audio to find its
  learnsub: MIT License.
- hash-wasm 4.12.0, <https://github.com/Daninet/hash-wasm>: MIT License, Copyright (c) 2020 Dani Biró.

The MIT License's terms, for each library above under it, with its copyright line:

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### Fonts

- IBM Plex Sans, Copyright 2019 IBM Corp., <https://github.com/IBM/plex>, and Noto Sans JP, Copyright Google Inc.,
  <https://fonts.google.com/noto/specimen/Noto+Sans+JP>, both by way of Fontsource, <https://fontsource.org/>: SIL Open
  Font License 1.1, <https://openfontlicense.org/>.

## In the pipeline

The pipeline that makes learnsubs runs these on our servers; none is sent to you. Those whose data shapes what a
learnsub shows are described in full.

### CC-CEDICT

- What: the neutral tones in the pinyin shown over Mandarin words (朋友 péngyou, 时候 shíhou), taken from CC-CEDICT's
  readings. `learnsubs/langs/zh_neutral.json` is derived from it by `learnsubs/zh_neutral.py`; the release it was
  built from is the `date` in that file.
- Source: CC-CEDICT, a community-maintained Chinese-English dictionary published by MDBG,
  <https://www.mdbg.net/chinese/dictionary?page=cc-cedict>. Referenced work: CEDICT, copyright (C) 1997, 1998 Paul
  Andrew Denisowski.
- Licence: Creative Commons Attribution-ShareAlike 4.0 International,
  <https://creativecommons.org/licenses/by-sa/4.0/>. `learnsubs/langs/zh_neutral.json` is an adaptation of CC-CEDICT
  and is under the same licence.

### OpenCC

- What: which characters only simplified Chinese writes and which only traditional, by which a gloss asked for in one
  and written in the other is told (`langs.wrong_script`), a layer's script is decided (`han.script_of`) and a Taiwan
  gloss's stray simplified characters are found (`han.mend_simplified`). `learnsubs/langs/han_scripts.json` is derived by
  `learnsubs/han_scripts.py` from OpenCC's character tables (STCharacters, TSCharacters, TWVariants, HKVariants) in
  its source's `data/dictionary`; the release they were taken from is named in that file's `source`.
- Source: OpenCC (Open Chinese Convert), by Carbo Kuo (BYVoid) and its contributors, <https://github.com/BYVoid/OpenCC>.
- Licence: Apache License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>. `learnsubs/langs/han_scripts.json` is a
  derived work, changed from the tables: it holds only characters that one table always converts and no table gives
  as the other script's.

### PyCantonese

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

### ToJyutping

- What: the Jyutping read over Cantonese words, from ToJyutping's dictionary (its `trie.txt`), installed in the
  pipeline's image and run there.
- Source: ToJyutping 3.2.0 by the Cantonese Computational Linguistics Infrastructure Development Workgroup (CanCLID),
  <https://github.com/CanCLID/ToJyutping>. Its dictionary is built from rime-cantonese,
  <https://github.com/rime/rime-cantonese>, and is under that project's licence (below); the wheel itself does not
  name rime-cantonese.
- Licence: the code, BSD 2-Clause License, Copyright (c) 2024 Cantonese Computational Linguistics Infrastructure
  Development Workgroup (the wheel's `LICENSE`; its metadata names no licence). Its dictionary, as rime-cantonese's,
  Creative Commons Attribution 4.0 International, <https://creativecommons.org/licenses/by/4.0/>.

### cantonesedetect

- What: the check that a gloss asked for in Cantonese is Cantonese, not standard written Chinese
  (`langs.judge_variety`), by cantonesedetect's detector, installed in the pipeline's image and run there.
- Source: cantonesedetect 1.1.2 by Chaak Ming Lau, Mingfei Lau and Ann Wai Huen To,
  <https://pypi.org/project/cantonesedetect/1.1.2/>.
- Licence: MIT License, Copyright (c) 2024 粵語計算語言學基礎建設組 (CanCLID), the Cantonese Computational Linguistics
  Infrastructure Development Workgroup (the wheel's `LICENSE`; its metadata names no licence).

### CantoCaptions

- What: the conventions for written Cantonese of the CantoCaptions subtitle project, followed as facts of spelling and
  reading, as reference only: the spellings a Cantonese transcript and a Cantonese gloss are given (揾 "look for", 唔使
  "no need", 傾偈 "chat": `langs/han.py` CANTONESE rule 4 and SPELLINGS), the readings of four sentence-final particles
  from its particle table (`langs/yue.py` _PARTICLES), the spellings of the site's Cantonese catalogue (畀, 揾, 下), and
  its notes on how the particles differ, read when the Cantonese word-gloss notes were written. No text and no
  subtitles of it are copied or shipped.
- Source: CantoCaptions (粵文字幕), <https://github.com/notHulK11/CantoCaptions>: its README ("Character Conventions")
  and `standards/particle-usage`, read 2026-11-24.
- Licence: the project states none.

### Omnilingual ASR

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

### Other libraries in the pipeline

The rest of what the pipeline's servers install and run to make learnsubs, at the versions `learnsubs/serve.py` and
`learnsubs/ctc/remote.py` pin:

- Japanese: fugashi 1.5.2, <https://github.com/polm/fugashi>, MIT License and BSD 3-Clause License (with MeCab's), and
  the UniDic dictionary it reads, unidic-lite 1.0.8, <https://github.com/polm/unidic-lite>, MIT License, UniDic
  Copyright (c) 2011-2017 The UniDic Consortium, BSD 3-Clause License; pykakasi 2.3.0,
  <https://codeberg.org/miurahr/pykakasi>, GNU General Public License v3.0 or later.
- Mandarin: jieba 0.42.1, <https://github.com/fxsjy/jieba>, MIT License; pypinyin 0.55.0,
  <https://github.com/mozillazg/python-pinyin>, MIT License; cn2an 0.5.24, <https://github.com/Ailln/cn2an>, MIT
  License.
- Korean: kiwipiepy 0.24.1 and kiwipiepy-model 0.24.0, <https://github.com/bab2min/kiwipiepy>, Apache License 2.0;
  ko-pron 1.3, <https://pypi.org/project/ko-pron/1.3/>, MIT License.
- Every language: icu4py 1.1.0, <https://pypi.org/project/icu4py/1.1.0/>, MIT License, with ICU, Unicode License v3;
  uroman 1.3.1.1 by Ulf Hermjakob, USC Information Sciences Institute, <https://github.com/isi-nlp/uroman>, Apache
  License 2.0; num2words 0.5.14, <https://github.com/savoirfairelinux/num2words>, GNU Lesser General Public License
  2.1; pysubs2 1.9.0, <https://github.com/tkarabela/pysubs2>, MIT License.
- Audio and models: PyTorch 2.14.1 and torchaudio 2.11.0, <https://pytorch.org/>, BSD 3-Clause License; Transformers
  5.18.0 by Hugging Face, <https://github.com/huggingface/transformers>, Apache License 2.0; soundfile 0.14.0,
  <https://github.com/bastibe/python-soundfile>, BSD 3-Clause License, with libsndfile, GNU Lesser General Public
  License 2.1; FFmpeg, as Debian packages it, <https://ffmpeg.org/>, GNU General Public License (Debian's build enables
  FFmpeg's GPL parts).
- And the general libraries those and the pipeline's servers use (NumPy, httpx, cryptography, FastAPI, Modal's
  client and others), each under its own open-source licence.
