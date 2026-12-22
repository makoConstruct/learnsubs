# Cheap chat models as word aligners, and compact answer formats

Can a cheap chat model replace Jev for word influence, and does a compact answer format save enough to matter?
Measured on 2026-12-22 on the eight hand-linked eval sets (`learnsubs/evalsets/`; the four main sets and the four
check-only sets, 520 units, Japanese and Chinese into English, English into Chinese, Japanese into German, Spanish and
Korean). The script is `work/fmtcmp/fmtcmp.py` (`run`, `report`), with every response cached in `work/cache/fmtcmp/`
(both git-ignored), so re-scoring is free. The whole test cost $4.02.

**In short:** none of the cheap models beats Jev's claims mode (the pipeline's default). GPT-6 Luna with low
reasoning, answering in JSON, comes closest: 2.3 points lower top-1 at 73% of the cost. The compact formats are
much worse than JSON and save almost nothing.

## Method

One request per unit through OpenRouter, temperature 0, Google and Alibaba excluded as providers, with no
neighbouring lines. This is the prompt of the 2026-10-04 test, generalized to any pair of languages:

```
Spoken Japanese words:
[0]なぜ [1]今更 [2]シリコン [3]の [4]鉱床 [5]など [6]を？

English translation words:
[0]Why, [1]at [2]this [3]late [4]stage, [5]silicon [6]deposits [7]and [8]such?

For EACH English word, list the Japanese words its meaning comes from, with a strength: 3 = direct translation,
2 = substantial part, 1 = slight (nuance or grammatical hint). Function words like "the"/"a" often have no source:
give none.
```

The prompt then asks for the answer in one of three formats:

| format | asked for | example |
|---|---|---|
| JSON | `{"0": [[japanese_index, strength], ...], "1": [], ...}` | `{"0": [[2, 3]], "1": [[4, 3]], "2": [], ...}` |
| positional | one entry per word in order, separated by commas (the count is given); pairs within an entry separated by `;` | `2 3,4 3,,4 2,,,5 2;7 2;8 2` |
| indexed | each entry starts with its word's index | `0 2 3,1 4 3,2,3 4 2,4,5,6 5 2;7 2;8 2` |

Strength / 3 becomes the score, masked by the unit's `allowed`, and the repo's scorer (`learnsubs.evalsets.score`)
judges it rendered against the settled links. All units are pooled. Jev's stored scores (`eval/<set>/jev.json`,
`ctx_claims.json`) are scored on the same units.

An answer can fail in four ways, and each unit counts once, under the worst way it failed:

- **fatal:** no usable answer: nothing parseable, or the reasoning ran past the 4,000-token cap.
- **shift:** positional only. The number of entries doesn't match the number of words, so every word after the
  slip gets another word's sources.
- **malformed:** some pairs or entries are unreadable or out of range, and are dropped.
- **harmless:** a model that talks before its answer line, or an indexed or JSON answer that leaves out a word
  with no source. These aren't counted as errors.

## Screening: 15 models, JSON, no reasoning

The first 60 units of `ja-en-gloss` and of `zh-en-supplied` (120 units). Jev's pair questions score 97.7% top-1 on
the same units.

| model | errors | top-1 | sure found | $ per 1k units | note |
|---|---|---|---|---|---|
| z-ai/glm-5.3-flash | 5.8% | 94.7% | 93.5% | 0.518 | reasons even when told not to (~1,200 tokens) |
| google/gemma-4-31b-it | 0.0% | 92.8% | 92.0% | 0.051 | non-Google hosts |
| deepseek/deepseek-v4.1-flash-1214 | 0.0% | 88.1% | 88.5% | 0.032 | lights 56% of no-source words |
| openai/gpt-6-luna | 4.2% | 83.5% | 83.1% | 0.042 | |
| minimax/minimax-m3.1-flash | 13.3% | 82.8% | 81.2% | 0.699 | reasons regardless, hits the cap |
| tencent/hy4-flash | 5.8% | 78.6% | 77.5% | 0.015 | |
| qwen/qwen4-35b-a3b | 5.8% | 77.9% | 75.5% | 0.032 | |
| anthropic/claude-haiku-5.5 | 15.0% | 77.0% | 76.4% | 0.088 | thinks aloud before answering |
| mistralai/mistral-5-flash | 13.3% | 77.0% | 76.6% | 0.662 | reasons regardless, hits the cap |
| xiaomi/mimo-v2.6-flash | 9.2% | 73.7% | 72.1% | 0.046 | |
| thinkingmachines/inkling-2-mini | 10.8% | 73.5% | 70.8% | 0.034 | |
| mistralai/mistral-5-nano | 25.8% | 68.8% | 67.7% | 0.392 | reasons regardless, hits the cap |
| thinkingmachines/inkling-2-small | 37.5% | 48.4% | 48.1% | 2.020 | reasons regardless, hits the cap |
| nvidia/nemotron-3.5-lightning | 41.7% | 26.5% | 24.9% | 0.013 | |
| prime-intellect/intellect-4 | 86.7% | 7.4% | 6.9% | 1.506 | reasons regardless, hits the cap |

Google's own Gemini models were not tested: no paid Google APIs. Gemma is open-weight, served here by other hosts.

## The three formats: 5 finalists on all 520 units

Gemma 4 26B-A4B was added as Gemma 4 31B's cheaper sibling. Jev's pair questions score 97.4% top-1 on these units.

| model | reasoning | format | errors (fatal / shift / malformed) | top-1 | sure found | no-source lit | lit on no link | output tokens per unit | $ per 1k units |
|---|---|---|---|---|---|---|---|---|---|
| gemma-4-31b-it | off | JSON | 0.2% (0 / – / 0.2) | 91.9% | 90.4% | 17.8% | 15.2% | 74 | 0.051 |
| | | positional | 41.9% (1.9 / 36.7 / 3.3) | 58.5% | 57.3% | 33.5% | 41.7% | 44 | 0.048 |
| | | indexed | 47.3% (1.7 / – / 45.6) | 71.0% | 66.1% | 20.8% | 22.7% | 62 | 0.058 |
| gemma-4-31b-it | low | JSON | 1.5% (1.5 / – / 0) | **96.1%** | 95.2% | 6.7% | 4.4% | 1,266 | 0.484 |
| | | positional | 24.4% (23.8 / 0.6 / 0) | 67.6% | 67.4% | 4.1% | 3.4% | 2,121 | 0.799 |
| | | indexed | 14.8% (14.4 / – / 0.4) | 79.8% | 79.2% | 3.3% | 3.1% | 1,893 | 0.698 |
| gpt-6-luna | off | JSON | 5.8% (0.6 / – / 5.2) | 83.8% | 81.3% | 20.8% | 20.9% | 55 | 0.043 |
| | | positional | 27.5% (1.0 / 25.2 / 1.3) | 65.3% | 64.0% | 43.5% | 36.3% | 31 | 0.037 |
| | | indexed | 43.5% (2.1 / – / 41.3) | 74.3% | 70.1% | 19.7% | 22.6% | 43 | 0.044 |
| gpt-6-luna | low | JSON | 4.0% (1.2 / – / 2.9) | **95.1%** | 93.6% | 8.6% | 6.9% | 296 | **0.164** |
| | | positional | 10.0% (1.5 / 6.3 / 2.1) | 92.5% | 90.5% | 12.3% | 9.2% | 301 | 0.172 |
| | | indexed | 28.7% (3.7 / – / 25.0) | 87.6% | 83.2% | 11.2% | 8.5% | 292 | 0.169 |
| deepseek-v4.1-flash-1214 | off | JSON | 0.6% (0 / – / 0.6) | 88.4% | 88.2% | 58.0% | 27.7% | 67 | 0.034 |
| | | positional | 60.4% (43.8 / 13.5 / 3.1) | 27.8% | 28.5% | 31.2% | 51.1% | 68 | 0.036 |
| | | indexed | 45.8% (3.5 / – / 42.3) | 59.5% | 58.6% | 55.0% | 46.5% | 476 | 0.166 |
| deepseek-v4.1-flash-1214 | low | JSON | 12.3% (11.9 / – / 0.4) | 81.3% | 80.4% | 3.0% | 3.5% | 1,850 | 0.563 |
| | | positional | 16.7% (15.6 / 1.0 / 0.2) | 79.2% | 78.2% | 4.1% | 3.9% | 1,983 | 0.644 |
| | | indexed | 16.3% (15.4 / – / 1.0) | 77.4% | 76.8% | 2.6% | 3.3% | 1,971 | 0.621 |
| glm-5.3-flash | (reasons anyway) | JSON | 7.1% (4.8 / – / 2.3) | 90.9% | 89.1% | 6.7% | 5.0% | 1,273 | 0.493 |
| | | positional | 12.1% (6.7 / 4.8 / 0.6) | 86.2% | 84.4% | 8.2% | 5.0% | 1,245 | 0.497 |
| | | indexed | 11.0% (6.5 / – / 4.4) | 87.0% | 85.4% | 5.9% | 5.4% | 1,208 | 0.491 |
| gemma-4-26b-a4b-it | off | JSON | 4.0% (0.8 / – / 3.3) | 81.7% | 77.7% | 35.3% | 24.2% | 81 | 0.031 |
| | | positional | 74.6% (41.5 / 20.2 / 12.9) | 19.0% | 18.2% | 15.2% | 50.3% | 158 | 0.052 |
| | | indexed | 63.1% (24.0 / – / 39.0) | 36.4% | 33.6% | 21.2% | 34.0% | 141 | 0.051 |

Output and reasoning tokens are counted together. Every fatal error with reasoning on was the reasoning running past
the 4,000-token cap before any answer.

### What goes wrong in the compact formats

- **Positional:** models lose count of the commas, so an entry is dropped or doubled and every later word gets the
  wrong sources. For a 9-word unit, Gemma answered `0 3,1 3,1 3,1 3,2 3,4 3,5 3,5 3`: 8 entries. Without reasoning,
  25–37% of units shift this way.
- **Indexed:** models swap `,` and `;`, which merges two words into one entry (`0 0 3,1 1 3,2 2 3;3 4 3,5 5 3`), or
  they leave out the index, or write an index more than once. Most of these errors stay local, so indexed loses
  less accuracy than positional despite having more malformed units.
- **The savings are small.** Without reasoning, the compact formats cut output from 74 to 44 tokens per unit
  (Gemma), but a request is mostly prompt, so the cost falls by about 5% at most. With reasoning, they cost *more*:
  models deliberate over the counting, and up to 24% of units hit the token cap.
- Reasoning makes models more careful about the format (GPT-6 Luna positional: 27.5% errors without, 10.0% with),
  but JSON is still better in every case.

## Against Jev

All on the same 520 units, rendered, against the settled links. Jev's cost is from its stored score files.

| method | top-1 | sure found | no-source lit | lit on no link | $ per 1k units |
|---|---|---|---|---|---|
| Jev, claims (`ctx_claims`, the pipeline's default) | 97.4% | 96.7% | 12.3% | 6.4% | 0.226 |
| Jev, pair questions (`ctx_srconly_aligned`) | 97.4% | 98.3% | 32.3% | 20.5% | 0.386 |
| Gemma 4 31B, low reasoning, JSON | 96.1% | 95.2% | 6.7% | 4.4% | 0.484 |
| GPT-6 Luna, low reasoning, JSON | 95.1% | 93.6% | 8.6% | 6.9% | 0.164 |
| Gemma 4 31B, no reasoning, JSON | 91.9% | 90.4% | 17.8% | 15.2% | 0.051 |

- **GPT-6 Luna, low reasoning, JSON** is the only real alternative. It costs 73% of claims mode, finds 2–3 points
  fewer sources and lights wrong words about as often. Influence is ~95% of a film's cost, so the saving would show.
  It has not been tried on a whole film.
- **Gemma 4 31B without reasoning** costs a quarter of claims mode, but it's 5–6 points worse and lights far more
  wrong words.
- **Gemma 4 31B with low reasoning** is the most accurate cheap option, but it costs more than either Jev mode.

## Caveats

- **Ties:** the models give strengths of only 1–3, so some of their top-1 hits are ties with a wrong word: 30
  for Gemma with low reasoning, 32 for GPT-6 Luna, against 0–1 for Jev. Their top-1 is a little flattering.
- **Annotators:** the eval sets were annotated by two Claude models. That would favour a Claude-family method;
  Haiku 5.5 did poorly regardless.
- **Units:** one request per unit, with no neighbouring lines, as in the October test. Jev's `ctx` modes see
  neighbouring lines.
- **Comparison with October:** the 2026-10-04 test (old sections A and B, graded 0–3, no longer kept) had
  `google/gemini-3.8-flash` level with Jev, and GLM-5.3 Flash at 0.86 / 0.90. The two sets aren't comparable
  number for number.

## Reproducing

```
set -a; . ./env; set +a
uv run python work/fmtcmp/fmtcmp.py run --models=google/gemma-4-31b-it --formats=json,positional,indexed [--reasoning=low] [--sets=...] [--limit=N]
uv run python work/fmtcmp/fmtcmp.py report [--models=...] [--sets=...]
```

`run` writes `work/fmtcmp/out/<set>/<model>.<format>.<reasoning>.json`, a score file that
`python -m learnsubs.evalsets score SET --scores=FILE` also reads, beside a `.faults.json`.
