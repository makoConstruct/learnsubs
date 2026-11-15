"""Hybrid sources: a third source a run of both sources makes from the other two, by a function the user names
(python -m learnsubs.debug FILM --source=both --hybrid=module:function). The debugger ships no rule for combining
them, only this contract, its check (checked) and one example (trivial).

The function is called as

    f(subtitles: dict, transcript: dict, comparison: dict, lang) -> dict

after both variants' jobs have made their sources, in a process of its own for each run (`python -m
learnsubs.debug.hybrids MODULE:FUNCTION`, with this interpreter, working directory and module path: call), so it is
always the file as it is now and it can't change or stop the debugger's server. `subtitles` and `transcript` are
their src_aligned.json values (job.<n>/subtitles/src_aligned.json, job.<n>/transcript/src_aligned.json: {"lang",
"cues": [{"start", "end", "offset", "text", "words": [{"surface", "core", "reading", "roman", "pos", "start", "end",
"score", "above", "below"}]}], with more the aligner or the transcript's timing noted}); `comparison` is compare.compare's of them (its pairs refer to
words by their place among all of a source's words, in order, each word in one pair: {"sub", "heard": the places, or
None for a word of one side; "kind": equal, spelling, sound, different, only-written or only-heard; "line", "dt_ms";
"notes" and "group" where it has them}; a pair of a run of words cut differently, which has a "group", may be of one
word of either kind, equal included: 今月|金 written and 今月金 heard are 今月 with 今月金 and 金 alone, both equal); `lang`
is the run's spoken language (langs.get). Each call gets its own copies.

It returns a source of the same shape, {"lang" (the run's, or left out), "cues": [line, ...]}, each line:

- "text": the line, as the language's cleaning leaves it, "\\n" between its rows. The runner writes src.srt from the
  lines and layers.source_layer reads it back (text.load_cues with lang.clean), so the text must be what that reading
  gives back: a line that cleaning changes, that has no letter or digit, or that reads the same as an overlapping line
  before it isn't the file's line, and the hybrid fails. The layer shows this text (what cleaning took out of a
  supplied line, a speaker's name or furigana, isn't shown).
- "start", "end": where it is shown, in seconds on the audio's timeline; "offset": its shift, in seconds, so that
  start - offset and end - offset are its own times (src.srt's, not before 0), as alignment writes a supplied line.
- "words": its words in order, each {"surface", "core", "start", "end"} and, if it has them, "above" and "below" (its
  reading aids). `surface` is found in the line's text after the word before it (timings.spans: each of its
  characters, but spaces, in order); a word that isn't is kept in the layer without a place and left out of the source
  its translations are made from. `core` is the word without its punctuation; `start` and `end` are seconds on the
  audio's timeline (kept to the ms), or None for a word without times. Anything else a word has is kept in
  src_aligned.json and not in the layer.

What it prints goes to the hybrid stage's log (its stdout is the stderr of its process, whose stdout carries the
answer; the last LOG_LINES lines, LOG_BYTES at most, are kept); a function that raises, exits, writes anything else to
that stdout (or an answer over MAX_ANSWER_BYTES) or runs past TIMEOUT_S fails the hybrid, and its process group is
killed when it ends. Its environment is this process's without the secrets in SECRETS: the relay's forwarder and
bearer secret, the provider's key, the deployment's keys; a hybrid has no paid or deployed service to call.

The runner writes the hybrid variant's src.srt and src_aligned.json from it (in job.<n>/hybrid/, a job directory like
the other variants'), publishes it as a job publishes a source (job.publish_source: the layer, its rebuild for step 2,
uploaded and reported), then makes the same translations the other variants made. A function that raises, a value
that isn't of this shape, or lines the layer or its rebuild refuse fail the hybrid variant's job (and the bundle's
`hybrid` stage) with the error; the other variants are as they were.

Standard library at module level."""
import hashlib
import importlib
import json
import os
import signal
import subprocess
import sys
import tempfile

TIMEOUT_S = 600  # a hybrid's call
CHECK_TIMEOUT_S = 60  # importing it, to check its name
LOG_LINES, LOG_BYTES = 200, 64 << 10  # the most of what it printed kept in the log (the last)
MAX_ANSWER_BYTES = 64 << 20  # its answer on stdout
# What a hybrid's process doesn't get of this one's environment: the relay's forwarder and its bearer secret
# (relay_client.URL_VAR, TOKEN_VAR: they can spend the grant), the provider's key and the deployment's secrets.
SECRETS = ("LEARNSUBS_RELAY_URL", "LEARNSUBS_RELAY_TOKEN", "OPENROUTER_API_KEY", "PIPELINE_SECRET", "CONVEX_DEPLOY_KEY",
           "CONVEX_OVERRIDE_ACCESS_TOKEN")


class Unavailable(ValueError):
    """A hybrid's name that names no function."""


class HybridError(RuntimeError):
    """A hybrid that gave no source: it raised, exited, wrote something besides its answer or ran too long."""


def load(name: str):
    """The function a hybrid's name, "module:function", names: the module imported (importlib.import_module), the
    function its attribute. Raises Unavailable, saying why, for a name that doesn't."""
    module, colon, attr = name.partition(":")
    if not colon or not module or not attr:
        raise Unavailable(f"--hybrid is module:function, not {name!r}")
    try:
        found = importlib.import_module(module)
    except Exception as e:
        raise Unavailable(f"--hybrid {name}: {module} can't be imported: {type(e).__name__}: {e}") from None
    f = getattr(found, attr, None)
    if not callable(f):
        raise Unavailable(f"--hybrid {name}: {module} has no function {attr}")
    return f


def environment() -> dict:
    """The hybrid process's environment: this one's, without the secrets nothing in the contract needs (SECRETS)."""
    return {**{k: v for k, v in os.environ.items() if k not in SECRETS},
            "PYTHONPATH": os.pathsep.join(p for p in sys.path if p), "PYTHONDONTWRITEBYTECODE": "1"}


def _tail(f) -> list[str]:
    """The last LOG_LINES lines of the file f, from at most its last LOG_BYTES (a line cut there left out)."""
    size = f.seek(0, os.SEEK_END)
    f.seek(max(0, size - LOG_BYTES))
    lines = f.read().decode(errors="replace").splitlines()
    return (lines[1:] if size > LOG_BYTES else lines)[-LOG_LINES:]


def _process(args: list[str], stdin: str, timeout: float) -> tuple[int | None, str | None, list[str]]:
    """This module run as `python -m learnsubs.debug.hybrids ARGS` with this interpreter, working directory and module
    path (sys.path, as PYTHONPATH), the environment() and no bytecode written beside the user's files, in a session of
    its own, its output in temporary files: (its exit code, None when it ran past `timeout` s; its stdout, None when it
    is more than MAX_ANSWER_BYTES; the tail of its stderr, _tail). Whatever is left of its process group when it ends
    or is stopped is killed."""
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        child = subprocess.Popen([sys.executable, "-m", "learnsubs.debug.hybrids", *args], stdin=subprocess.PIPE,
                                 stdout=out, stderr=err, env=environment(), start_new_session=True)
        try:
            child.communicate(stdin.encode(), timeout=timeout)
            code = child.returncode
        except subprocess.TimeoutExpired:
            code = None
        finally:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            child.wait()
        size = out.seek(0, os.SEEK_END)
        out.seek(0)
        answer = out.read().decode(errors="replace") if size <= MAX_ANSWER_BYTES else None
        return code, answer, _tail(err)


def check(name: str) -> None:
    """Raises Unavailable, saying why, when `name` names no function a hybrid's process can load (load)."""
    code, _, err = _process(["--check", name], "", CHECK_TIMEOUT_S)
    if code is None:
        raise Unavailable(f"--hybrid {name}: importing it took more than {CHECK_TIMEOUT_S} s")
    if code != 0:
        raise Unavailable(next((line for line in reversed(err) if line.strip()), f"--hybrid {name}: exit code {code}"))


def call(name: str, subtitles: dict, transcript: dict, comparison: dict, lang_code: str,
         timeout: float = TIMEOUT_S) -> tuple[dict, list[str]]:
    """The hybrid `name` called on these, in a process of its own: ({"file", "sha256": the module's file and its
    SHA-256 as it was loaded, "source": its value, or "error": what it raised}, what it printed). Raises HybridError
    for one that gave no answer (it named no function, exited, wrote something besides its answer to stdout or ran
    past `timeout` s), with what it printed as its `log`."""
    stdin = json.dumps({"subtitles": subtitles, "transcript": transcript, "comparison": comparison, "lang": lang_code},
                       ensure_ascii=False)
    code, out, err = _process([name], stdin, timeout)

    def failed(why):
        e = HybridError(f"the hybrid {name} {why}")
        e.log = err
        return e

    if code is None:
        raise failed(f"ran past {timeout:g} s and was stopped")
    if code != 0:
        last = next((line for line in reversed(err) if line.strip()), "")
        raise failed(f"exited with code {code} without a source{': ' + last if last else ''}")
    if out is None:
        raise failed(f"wrote more than {MAX_ANSWER_BYTES:,} bytes to stdout, more than an answer may be")
    if not out.strip():
        raise failed("exited without an answer")
    try:
        answer = json.loads(out)
    except ValueError:
        raise failed(f"wrote something besides its answer to stdout: {out[:80]!r}") from None
    if not isinstance(answer, dict) or not ("source" in answer or "error" in answer):
        raise failed(f"wrote something besides its answer to stdout: {out[:80]!r}")
    return answer, err


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def checked(value, lang_code: str | None = None) -> dict:
    """`value` when it is of the contract's shape (see the module's docstring), else ValueError saying what isn't. The
    lines' text and words are checked by the layer itself (layers.source_layer)."""
    if not isinstance(value, dict) or not isinstance(value.get("cues"), list):
        what = "a dict without cues" if isinstance(value, dict) else repr(value)[:60]
        raise ValueError(f"a hybrid returns a dict, src_aligned.json's shape, with a list of cues, not {what}")
    if lang_code is not None and value.get("lang", lang_code) != lang_code:
        raise ValueError(f"the hybrid's source is in {value['lang']!r}, not the run's {lang_code!r}")
    for i, line in enumerate(value["cues"]):
        if not isinstance(line, dict):
            raise ValueError(f"line {i} is {repr(line)[:60]}, not a dict")
        for field in ("start", "end", "offset"):
            if not _number(line.get(field)):
                raise ValueError(f"line {i}'s {field} is {line.get(field)!r}, not a number of seconds")
        if line["start"] < 0 or line["end"] < line["start"]:
            raise ValueError(f"line {i} runs from {line['start']} s to {line['end']} s: its times are negative or it "
                             "ends before it starts")
        if line["start"] - line["offset"] < 0:
            raise ValueError(f"line {i} starts before 0 on its own timeline (start {line['start']} less offset "
                             f"{line['offset']})")
        if not isinstance(line.get("text"), str):
            raise ValueError(f"line {i}'s text is {line.get('text')!r}, not a string")
        if not isinstance(line.get("words"), list):
            raise ValueError(f"line {i}'s words are {line.get('words')!r}, not a list")
        for k, w in enumerate(line["words"]):
            if not (isinstance(w, dict) and isinstance(w.get("surface"), str) and isinstance(w.get("core"), str)
                    and all(field in w and (w[field] is None or _number(w[field])) for field in ("start", "end"))):
                raise ValueError(f"line {i}'s word {k} isn't a dict with a surface and core (strings) and start and "
                                 f"end (seconds or None): {repr(w)[:80]}")
            if any(w[t] is not None and w[t] < 0 for t in ("start", "end")) or \
                    None not in (w["start"], w["end"]) and w["end"] < w["start"]:
                raise ValueError(f"line {i}'s word {k} runs from {w['start']} s to {w['end']} s: its times are "
                                 "negative or it ends before it starts")
    return value


def trivial(subtitles: dict, transcript: dict, comparison: dict, lang) -> dict:
    """An example of the contract, not a recommendation: the supplied subtitles' lines and words as they are, each word
    the transcript has equal word for word (comparison's "equal" pairs of two words, not of a run cut differently) at
    the transcript word's times, when it has both."""
    heard = [w for line in transcript["cues"] for w in line["words"]]
    times = {}
    for p in comparison["pairs"]:
        if p["kind"] != "equal" or p["sub"] is None or p["heard"] is None or "group" in p:
            continue
        if (h := heard[p["heard"]]).get("start") is not None and h.get("end") is not None:
            times[p["sub"]] = (h["start"], h["end"])
    cues, k = [], 0
    for line in subtitles["cues"]:
        words = []
        for w in line["words"]:
            start, end = times.get(k, (w["start"], w["end"]))
            words.append({**w, "start": start, "end": end})
            k += 1
        cues.append({"start": line["start"], "end": line["end"], "offset": line["offset"], "text": line["text"],
                     "words": words})
    return {"lang": subtitles["lang"], "cues": cues}


def main(args: list[str]) -> int:
    """python -m learnsubs.debug.hybrids [--check] MODULE:FUNCTION: with --check, whether it loads (exit 0, else 2 and
    why on stderr); without, the function called on the JSON on stdin ({"subtitles", "transcript", "comparison",
    "lang": the language's code}) and its answer on stdout as call reads it, what it prints on stderr."""
    name = args[-1] if args else ""
    try:
        f = load(name)
    except Unavailable as e:
        print(e, file=sys.stderr)
        return 2
    if "--check" in args:
        return 0
    module = sys.modules[name.partition(":")[0]]
    file = getattr(module, "__file__", None)
    try:
        with open(file, "rb") as fh:
            digest = hashlib.sha256(fh.read()).hexdigest()
    except (OSError, TypeError):
        digest = None
    answer, out = {"file": file, "sha256": digest}, sys.stdout
    sys.stdout = sys.stderr  # what it prints is its log; stdout is the answer's
    try:
        from .. import langs
        given = json.load(sys.stdin)
        value = f(given["subtitles"], given["transcript"], given["comparison"], langs.get(given["lang"]))
        text = json.dumps({**answer, "source": value}, ensure_ascii=False, allow_nan=False)
    except SystemExit as e:
        text = json.dumps({**answer, "error": f"SystemExit: it exited with code {e.code}"})
    except Exception as e:
        import traceback
        traceback.print_exc()
        text = json.dumps({**answer, "error": f"{type(e).__name__}: {e}"}, ensure_ascii=False)
    out.write(text)
    out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
