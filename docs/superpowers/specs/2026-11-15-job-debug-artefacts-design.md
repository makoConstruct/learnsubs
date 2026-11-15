# Debug artefacts for every job

2026-11-15. Follows [the learnsub debugger](2026-11-15-learnsub-debugger-design.md).

## Intent

The debugger shows every stage of a run made on this machine. A job the deployed site ran left only its layers and a
log, so a bad learnsub in the archive, or a job that failed, could only be studied by running it again locally and
hoping it went the same way. Every job now keeps what the debugger needs, and the Python client opens it.

Goals: every job that ends, done or failed, stores its record; the client turns it into the same bundle and page a
local run has; the record gives away no more than the learnsub does. Not goals: a list or viewer of artefacts on the
site, retention rules (they are kept; revisit if R2 grows), artefacts for jobs that ran before this.

## Approaches

1. **Build the bundle on Modal and store that.** One file to read, but the pagination stage runs the site's code under
   node, which the pipeline's image doesn't have, and a stored bundle is frozen at the schema of the day it was made.
2. **Store what the job's directory held, build the bundle locally.** Chosen. The pipeline only packs text files it
   already wrote; `bundle.py` stays the one place that reads a job directory, so an old job gets today's bundle, with
   pagination from the local site code and audio from the local film.
3. **Store nothing more, rerun locally.** What we had: paid again, and not the same run.

## Design

- **Recording.** `job.run` runs its work inside `job.recorded`: the stages' notes go to `trace.jsonl` (trace.py, as in
  a local run), each event the job reports is also written to `events.jsonl` (`Reporter.record`), `started.json` says
  when it began, and `upload_layers` leaves each layer unsealed in `layers/`.
- **The artefact** (`learnsubs/artefact.py`): the directory's `.json`, `.jsonl`, `.srt` and `.subs` files as one JSON
  object, identical files stored once, without the audio, the emissions and the answer caches. The job is described
  without its key, callback or signed URLs. A file over 16 MB, or past 96 MB in all, is left out and named.
- **Storing.** As the job ends, done or failed with an exception, the artefact is sealed with the job's key exactly as
  a layer is and PUT to a URL signed for the role `debug`: `learnsubs/jobs/<job>/debug.lse`. It is stored before the
  job reports its end, once, without retries of the PUT; nothing about it can fail or change the job (what went wrong
  is printed to the container's log). A preempted or cancelled job stores nothing; its rerun's artefact covers the
  rerun only, and replaces any earlier one.
- **Convex.** `jobs.outputUploadUrls` signs `debug` for a running job, apart from the layers' roles: it is never
  published, and `finish` leaves it in place. `debug.artefact` (internal) signs a URL to read it and says what the job
  was; `debug.jobs` (internal) lists the latest jobs.
- **The client.** `python -m learnsubs.debug FILM --job=ID` runs `web/scripts/debug-artefact.ts` with the deploy key in
  the main checkout's env file: it asks Convex for the URL, makes the key from FILM (`fileKey`), and opens the
  artefact. The client unpacks it as `work/debug/job-<ID>/job.<n>/<variant>/`, extracts the job's audio track from
  FILM, and builds and validates the bundle; `npm run debug` then shows it like any run. `python -m learnsubs.debug
  jobs` lists job IDs. `--env=FILE` names another deployment (a local backend).

## What differs from a local run

- The track choice was the browser's: the `select` stage has no data.
- The film must be the file the job was made from. A compatible copy has another key and can't open the artefact.
- The commit of the deployed pipeline isn't recorded (`git.commit` is null); the engines are.

## Size

Measured on 30 to 60 s jobs: sealed, about four to five times the job's layers (12.5 KB against 2.9 KB for a 30 s
transcript with a gloss; 25.9 KB against 5.9 KB for 60 s with subtitles and a gloss). By the minute that is 2 to 3 MB
for a 100-minute film with two translations. Not yet measured on a whole film, nor what recording adds to its time.
