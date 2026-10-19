# Local subtitle pagination experiments

The lab loads an existing full `.timings.json` backup and an optional local video. It uses the production subtitle renderer and selected-audio playback code, without Convex, R2, Modal, API keys, uploads, or library writes. It is a separate Vite entry point, not a deployed application route.

## Run

From the repository root, with the project's supported Node version installed:

```sh
cd web
npm ci
npm run lab
```

Open the loopback URL printed by Vite (normally `http://127.0.0.1:5174`). If dependencies are already installed, skip `npm ci`. The server is for local development; nothing is deployed. After setup, playback and experiments make no external requests. Rendering uses locally available fonts; install the same Noto CJK fonts on comparison machines if exact visual matching matters.

1. Open **Timings file**: use the player's full **Backup for Learnsubs** download. Both v1 and v2 backups are accepted. A text-free archive file is rejected with an explanation.
2. Optionally open the matching **Video file**. The recorded audio track is selected when present; inspect the audio selector if using another copy. MKV playback uses the same browser decoding/remuxing path as the application and has the same codec limitations. Without video, the time slider still previews subtitles.
3. Choose English or Gloss. Sort groups by height, duration, or time and click a group to inspect it. The list includes original cue numbers and each proposed page boundary.
4. Change duration, height, and line targets. Compare original and experimental subtitles at the same instant, or switch the video overlay. Romaji/furigana and line widths apply equally to both views.
5. **Save experiment** records settings, translation, audio track, speed, time, offset, notes, and the SHA-256 of the exact timings file. It does not contain the video or subtitle text. Reopen those files, then **Load experiment** to restore the comparison. Reformatted or changed timings count as a different input; retain the original backup.

File sync follows the player convention: `subtitleTime = videoTime + offset`. Positive offsets show subtitles earlier. Page timestamps and cue diagnostics are in subtitle time; navigation converts to video time.

## What the experiment changes

Production has three relevant boundaries:

- Transcription sends speech in roughly 25-second audio chunks. Those are request sizes, not display pages.
- Cue splitting aims for seven seconds using supplied cue boundaries and punctuation, but does not enforce a hard ceiling. Temporal overlap grouping can then join a transitive chain of cues without a size limit. A subsequent semantic merge has a 15-second limit for additional merges only.
- The renderer displays each complete semantic group at once. Its character settings wrap lines, without limiting total height or paginating the group.

The lab adds a **display-only** paginator. It does not rewrite cues, timestamps, translations, word order, influence matrices, or activation curves. Each display page retains access to the full semantic group; only its visible word indices and display interval differ.

Algorithm version 1:

1. Compute the original group's highlighting and line layout with the production renderer.
2. Find increasing word boundaries that do not cut through an overlapping source word. Missing or reversed source timings keep the whole group intact. The lab never guesses replacement word times.
3. Grow a page until its duration, rendered height, or total source/romaji/English line count would exceed a target. Prefer the latest fitting source-cue boundary, punctuation, or speech gap (at least 0.3 seconds), falling back to a word boundary. The alternative setting always uses the latest fitting word boundary. An indivisible span may exceed the targets and is flagged.
4. Show each English word on every page containing one of its surviving semantic links, using the renderer's existing sharpened matrix. Unlinked words follow the nearest linked word within their English cue. Entirely unlinked English cues stay visible on every page. Repeated translation words are counted explicitly. They are not newly generated transcription repetitions.
5. Keep highlighting calculated against the original complete group. Re-wrap visible words using the production layout, including readings, and stack simultaneous groups using the existing layout function. Internal page changes happen at source word starts; unlike original group boundaries, they do not get their own lead-in/out padding.

The height target is for each page, not the sum of simultaneously stacked pages. Furigana contributes to height, but is not counted as a separate text line. Targets describe display intervals, including outer group padding; even a seven-second cue can exceed a seven-second display target. Splitting can reduce anticipation of words across a page boundary, and linked English fragments may read awkwardly. Those are deliberate subjects for comparison, not claims that this algorithm is ready to become the default.

Saved timings identify group membership and source/translation cue references. They do **not** contain the original merge decisions, so the lab cannot say whether overlap grouping or the later model merge created a particular group.

## Code and checks

- `web/src/lib/experiments/pagination.ts`: page selection, boundaries, diagnostics.
- `web/src/lib/experiments/Lab.svelte`: controls and comparison view.
- `web/src/lib/render/plan.ts` and `Subtitles.svelte`: shared production wrapping, highlighting and drawing.
- `web/src/lib/experiments/session.ts`: backup loading and experiment validation.

```sh
cd web
npm test
npm run lab:check
npm run lab:build
npx playwright test e2e/pagination-lab.spec.ts --workers=1
```

Browser tests use synthetic video and subtitle text, exercise real rendering/playback, and assert there are no external HTTP requests. Personal media is not checked into the repository.

## Later pipeline experiments

This first lab experiments with exported results; it does not regenerate transcription, glosses, grouping, or semantic mappings. Those experiments need a separate runner with explicit stage selection and per-run caches. Otherwise changing a transcription prompt can appear to do nothing because the existing `whisper.json` is reused.

For regeneration, the current pipeline uses `OPENROUTER_API_KEY` for Whisper, glosses, and Jev. Alignment can run locally on CPU; Modal is optional and needs separate credentials. Use `uv` for Python setup and execution. The older `uv run python -m learnsubs ... --local` CLI does not yet reproduce the complete production v2/gloss workflow, so do not treat it as a production-equivalent experiment runner.

## Local OpenRouter key

The key belongs in a private **repository-root `.env`**, not in the lab, browser storage, experiment files, or a `PUBLIC_`/`VITE_` variable. `.env` and `.env.*` are already gitignored; only the empty `.env.example` template is tracked.

Create the file once from the repository root. This command uses owner-only permissions and refuses to overwrite an existing file:

```sh
uv run --no-project python -c 'import os; from pathlib import Path; fd = os.open(".env", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600); f = os.fdopen(fd, "w"); f.write(Path(".env.example").read_text()); f.close()'
```

If `.env` already exists, keep it and edit it locally. Set `OPENROUTER_API_KEY` to your key in your editor, without putting the value in a terminal command or sharing it in chat. On macOS/Linux, `chmod 600 .env` restricts an existing file to your user.

Verify configuration without printing the key or making a paid/network request:

```sh
uv run --env-file .env python -m learnsubs.credentials
```

This checks only that a nonempty value is available; it does not validate the key with OpenRouter. `uv` parses dotenv syntax without executing it as a shell script. The file is loaded explicitly by `--env-file`, not automatically by Python. An already-exported `OPENROUTER_API_KEY` takes precedence; unset that variable first if you want to test the file's key. An empty configured value fails rather than falling back to the legacy `./env` file.

Use the same prefix for a selected local pipeline experiment, for example:

```sh
uv run --env-file .env python -m learnsubs B_kaworu --from=pair --local
```

Replace `B_kaworu` with your configured section and ensure its extraction/alignment artifacts already exist. This example reuses those artifacts and then runs pairing, semantic matching, and rendering; semantic requests can use OpenRouter credits unless cached. It is the older CLI workflow described above. The offline `npm run lab` continues to need no key and makes no provider calls.

The automated credential tests use fake keys and require no personal key:

```sh
uv run python -m unittest tests.test_credentials
```
