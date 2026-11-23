"""What the debugger's tests share (no test framework here): the providers answered offline (stubbed_providers), an
aligner that needs no model (FakeAligner), a short film ffmpeg makes with real Japanese and English lines (make_film),
and a run of the runner on it (make_run).

The stubs replace only the provider's answer: each module's cache of paid answers (job.job_caches) is its own code,
so an answer kept from an earlier run is not asked for again, and the stub's counters say so. Every answer is a pure
function of what was asked."""
import asyncio
import contextlib
import io
import json
import re
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx

HAS_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))

# The film's lines (ms), with the tone that stands for speech under each.
JA = [(1000, 3500, "今日はいい天気ですね。"), (5000, 7500, "どこへ行きますか？"), (9000, 11500, "駅まで歩きます。"),
      (13000, 15500, "ありがとうございます。")]
EN = [(1000, 3500, "Nice weather today."), (5000, 7500, "Where are you going?"), (9000, 11500, "I walk there."),
      (13000, 15500, "Thank you.")]
# What the transcriber hears in each clip: two segments, each split into words at these places.
HEARD = [["今日", "は", "いい", "天気", "です", "ね", "。"], ["どこ", "へ", "行き", "ます", "か", "？"]]
GLOSS = "word1 word2"
WORD_GLOSS = "word"  # each spoken word's gloss, in Latin letters as an English, German... gloss is


class Calls(SimpleNamespace):
    """How many requests each provider was sent: transcribe, gloss, readings, vocab, wordgloss, jev."""

    def total(self) -> int:
        return sum(vars(self).values())


def transcript(a: float, b: float) -> dict:
    """The transcriber's verbose_json for the clip from a to b s: HEARD's two segments, in its second and fourth
    fifths, each word an equal share of its segment, times from the clip's start."""
    length, segments, words = b - a, [], []
    for (start, end), said in zip(((0.2, 0.4), (0.6, 0.8)), HEARD):
        t0, t1 = start * length, end * length
        step = (t1 - t0) / len(said)
        segments.append({"text": "".join(said), "start": round(t0, 3), "end": round(t1, 3)})
        words += [{"word": w, "start": round(t0 + k * step, 3), "end": round(t0 + (k + 1) * step, 3)}
                  for k, w in enumerate(said)]
    return {"text": "".join(s["text"] for s in segments), "segments": segments, "words": words,
            "usage": {"cost": 0.001}}


def chat(content) -> dict:
    return {"choices": [{"message": {"content": json.dumps(content, ensure_ascii=False)}}], "usage": {"cost": 0.0001}}


def gloss_answer(body: dict) -> dict:
    """GLOSS for each line the gloss asks for."""
    n = int(re.search(r"\.\.\.(\d+) strings", body["messages"][0]["content"]).group(1))
    return chat({"lines": [GLOSS] * n})


def readings_answer(body: dict) -> dict:
    """Each word as it was listed, with a romanisation of "a" when a pair is asked for."""
    prompt = body["messages"][0]["content"]
    pair = "Each answer is a pair" in prompt
    lines = [json.loads(m) for m in re.findall(r"^\s+words: (\[.*\])$", prompt, re.M)]
    return chat({"lines": [[[w, "a"] if pair else w for w in words] for words in lines]})


def wordgloss_answer(body: dict) -> dict:
    """WORD_GLOSS for each word listed under each line."""
    lines = [json.loads(m) for m in re.findall(r"^\s+words: (\[.*\])$", body["messages"][0]["content"], re.M)]
    return chat({"lines": [[WORD_GLOSS] * len(words) for words in lines]})


def vocab_answer(body: dict) -> dict:
    """No names of the film's, and every word the tokenizer guessed one word (vocab.py's two questions); and asked by
    vocab.ask for a traditional character's form (han_choice.py), each item's first candidate."""
    prompt = body["messages"][0]["content"]
    if '{"names"' in prompt:
        return chat({"names": []})
    if '{"answers"' in prompt:
        return chat({"answers": dict(re.findall(r"^(\d+)\. .*  candidates: (\S)", prompt, re.M))})
    return chat({"words": [{"i": int(i), "one": True} for i in re.findall(r"^(\d+): \S+   in: ", prompt, re.M)]})


def _quoted(ref: str) -> str:
    """The word a question's reference names (influence.word_refs: "[the Nth occurrence of ]«w» (as in «ctx»)")."""
    ref = re.sub(r"^the \S+ occurrence of ", "", ref)
    return ref.split(" (as in ")[0][1:-1]


def _place(ref: str, text: str) -> float:
    """Where in `text` the word `ref` names is, by its middle, from 0 to 1 (0 when it isn't found)."""
    word = _quoted(ref)
    at = text.find(word)
    return (at + len(word) / 2) / len(text) if at >= 0 and text else 0.0


def jev_answer(body: dict, crossed=()) -> dict:
    """No crossing (noul 0) but between two neighbours whose source lines are a pair in `crossed` ((first line's text,
    second's)), which cross (noul 1); a score question's top score where its words are on the unit's diagonal, its
    lowest elsewhere; a choice question's whole probability on the option nearest the asked word on the diagonal, or
    on its no-word option ("none") when no option is on it. On the diagonal: the middles of the two words are at
    about the same place in proportion, each in its own line (the state's first text is the source's, its second the
    translation's; a choice question keyed en<i> asks a translated word, one keyed s<k> a spoken word). A host
    question (its state one line) has its whole probability on the option nearest the asked word in that line."""
    state = list(body["state"].values())
    if len(state) == 1:
        line, answers = state[0], {}
        for key, q in body["questions"].items():
            asked = re.search(r", the .+? word (.+) belongs to a phrase\.", q["instructions"]).group(1)
            near = {k: abs(_place(ref, line) - _place(asked, line)) for k, ref in q["criteria"].items() if k != "none"}
            choice = min(near, key=near.get) if near else "none"
            answers[key] = {"choice": choice, "probabilities": {k: float(k == choice) for k in q["criteria"]},
                            "confidence": 1.0}
        return {"answers": answers, "usage": {"cost": 0.0001, "input_tokens": 10}}
    src_text, tr_text = state[:2]
    answers = {}
    for key, q in body["questions"].items():
        if q["type"] == "noul":
            answers[key] = {"noul": 1.0 if (state[0], state[2]) in crossed else 0.0}
            continue
        if q["type"] == "choice":
            asked = re.search(r" is the .+? word (.+) aligned with\?$", q["instructions"]).group(1)
            own, other = (tr_text, src_text) if key.startswith("en") else (src_text, tr_text)
            at = _place(asked, own)
            near = {k: abs(_place(ref, other) - at) for k, ref in q["criteria"].items() if k != "none"}
            near = {k: d for k, d in near.items() if d < 0.2}
            choice = min(near, key=near.get) if near else "none"
            answers[key] = {"choice": choice, "probabilities": {k: float(k == choice) for k in q["criteria"]},
                            "confidence": 1.0}
            continue
        top = len(q["criteria"]) - 1
        m = re.search(r" word (.+) aligned with the .+? word (.+)\?$", q["instructions"]) or \
            re.search(r" word (.+) contribute to the meaning of the .+? word (.+) in this", q["instructions"])
        if not m:
            answers[key] = {"score": 0}
            continue
        tr_word, src_word = (m.group(1), m.group(2)) if "aligned with" in q["instructions"] else (m.group(2), m.group(1))
        on = abs(_place(src_word, src_text) - _place(tr_word, tr_text)) < 0.2
        answers[key] = {"score": top if on else 0}
    return {"answers": answers, "usage": {"cost": 0.0001, "input_tokens": 10}}


@contextlib.contextmanager
def stubbed_providers(failing=(), crossed=()):
    """Every provider answered here, offline: the transcriber (transcribe_clip's client), the gloss, the reading aids,
    a film's own words and the word glosses (their `post`) and Jev (Jev._post), with provider() naming a host that
    doesn't resolve. Yields a Calls counting the requests each was sent. failing: the providers ("transcribe", "gloss",
    "readings", "vocab", "wordgloss", "jev") whose requests raise
    RuntimeError. crossed: pairs of neighbouring source lines (their texts) whose translations Jev says cross, so
    influence merges their units (jev_answer)."""
    from learnsubs import gloss, jev, readings, transcribe, vocab, wordgloss

    calls = Calls(transcribe=0, gloss=0, readings=0, vocab=0, wordgloss=0, jev=0)

    def asked(name):
        setattr(calls, name, getattr(calls, name) + 1)
        if name in failing:
            raise RuntimeError(f"{name}: the stub refuses")

    class Transcriber:
        def __init__(self, a, b):
            self.a, self.b = a, b

        def post(self, url, **kwargs):
            asked("transcribe")
            return httpx.Response(200, json=transcript(self.a, self.b), request=httpx.Request("POST", url))

    real_clip = transcribe.transcribe_clip

    def clip(client, wav, a, b, lang, prompt=None):
        return real_clip(Transcriber(a, b), wav, a, b, lang, prompt)

    def chat_post(name, answer):
        async def post(client, sem, body, what):
            asked(name)
            await asyncio.sleep(0)
            return answer(body)
        return post

    async def jev_post(self, body):
        asked("jev")
        return jev_answer(body, crossed)

    offline = ("https://provider.invalid", "offline")
    with contextlib.ExitStack() as stack:
        for patcher in (patch.object(transcribe, "transcribe_clip", clip),
                        # transcript()'s words are back to back, so a translation's cut between two of them would
                        # always be one "while the phrase is being said", and not made (sentence_cues)
                        patch.object(transcribe, "RUN_ON_S", 0),
                        patch.object(gloss, "post", chat_post("gloss", gloss_answer)),
                        patch.object(readings, "post", chat_post("readings", readings_answer)),
                        patch.object(vocab, "post", chat_post("vocab", vocab_answer)),
                        patch.object(wordgloss, "post", chat_post("wordgloss", wordgloss_answer)),
                        patch.object(jev.Jev, "_post", jev_post),
                        *(patch.object(m, "provider", return_value=offline)
                          for m in (transcribe, gloss, readings, vocab, wordgloss, jev))):
            stack.enter_context(patcher)
        yield calls


@contextlib.contextmanager
def no_http():
    """Every HTTP request httpx would send, refused before it leaves: yields the list of those attempted (method and
    URL), which a test of an offline run asserts is empty. Both clients send through `send`."""
    attempted = []

    def refuse(self, request, *args, **kwargs):
        attempted.append(f"{request.method} {request.url}")
        raise AssertionError(f"an HTTP request was attempted: {request.method} {request.url}")

    async def refuse_async(self, request, *args, **kwargs):
        refuse(self, request)

    with patch.object(httpx.Client, "send", refuse), patch.object(httpx.AsyncClient, "send", refuse_async):
        yield attempted


@contextlib.contextmanager
def quiet():
    """What a job prints (also through report.LogLines, which writes to sys.__stdout__) and its tracebacks, unshown."""
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()), \
            patch("sys.__stdout__", io.StringIO()):
        yield


class FakeAligner:
    """The aligner job.make_source is given, without a model: every line found where its subtitle says, its words in
    equal shares of it, each recognised with 0.9 confidence. `emitted`: how often emissions were computed (align.py
    takes them from its cache when it can)."""

    spec = SimpleNamespace(key="fake", low_conf=0.0)
    usd_per_s = 0.0

    def __init__(self):
        self.gpu_seconds, self.columns, self.emitted = 0.0, None, 0

    def plan_columns(self, cues_words) -> list[int]:
        return [0, 1]

    def set_columns(self, columns):
        self.columns = columns

    def emissions(self, audio, columns):
        import torch
        self.set_columns(columns)
        self.emitted += 1
        return torch.zeros(max(1, len(audio) // 320), len(columns) + 1), 0.02  # 20 ms frames at 16 kHz

    def estimate_offsets(self, em, frame_s, cues_words, sung=()):
        return [0.0] * len(cues_words), {"cues_used": len(cues_words), "within_0.3s": 1.0, "median_s": 0.0}

    def align_cue(self, em, frame_s, start, end, words, not_before=None, not_after=None):
        step = (end - start) / max(1, len(words))
        for k, w in enumerate(words):
            w.start, w.end, w.score = round(start + k * step, 3), round(start + (k + 1) * step, 3), 0.9

    def align_lines(self, em, frame_s, cues_words, offsets):
        from learnsubs.ctc.engine import CtcAligner
        return CtcAligner.align_lines(self, em, frame_s, cues_words, offsets)


def srt(cues) -> str:
    stamp = lambda ms: f"00:{ms // 60000:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
    return "".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n" for i, (a, b, text) in enumerate(cues, 1))


def make_film(path: Path, seconds=20, src_subs=True, tr_subs=True) -> Path:
    """A Matroska film at `path` of `seconds`: a Japanese audio track, a 440 Hz tone under each of JA's lines and
    silence elsewhere, and subtitle tracks, the Japanese (JA) first when src_subs and then the English (EN) when
    tr_subs."""
    path = Path(path)
    lines = [(a, b, t) for a, b, t in JA if b <= seconds * 1000]
    tone = "+".join(f"between(t,{a / 1000},{b / 1000})" for a, b, _ in lines) or "0"
    args = ["-f", "lavfi", "-i", f"aevalsrc='0.4*sin(2*PI*440*t)*({tone})':s=48000:d={seconds}"]
    tracks = [(name, cues, code) for name, cues, code, wanted in (("ja", JA, "jpn", src_subs), ("en", EN, "eng", tr_subs))
              if wanted]
    for name, cues, _ in tracks:
        (sub := path.with_name(f"{path.stem}.{name}.srt")).write_text(srt([c for c in cues if c[1] <= seconds * 1000]),
                                                                      encoding="utf-8")
        args += ["-i", str(sub)]
    args += ["-map", "0:a"] + [a for k in range(len(tracks)) for a in ("-map", str(k + 1))]
    args += ["-c:a", "aac", "-c:s", "srt", "-metadata:s:a:0", "language=jpn"]
    args += [a for k, (_, _, code) in enumerate(tracks) for a in (f"-metadata:s:s:{k}", f"language={code}")]
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args, str(path)], check=True)
    return path


def make_run(root: Path, source="both", *, aligner=None, hybrid=None, **options) -> Path:
    """root/run: make_film's film extracted into its inputs (once; a second call runs it again), then run with every
    provider stubbed and a FakeAligner (or `aligner`), and `hybrid` as run takes it. options: as run takes them; "lang"
    ja, "target" and "trLanguage" en unless given."""
    from learnsubs.debug import inputs, run

    run_dir = Path(root) / "run"
    if not (run_dir / "inputs").exists():
        film = make_film(Path(root) / "film.mkv")
        inputs.extract(film, run_dir / "inputs", audio_track=0, src_subs=0, tr_subs=1, clip=None)
    options = {"lang": "ja", "target": "en", "trLanguage": "en", **options, "source": source}
    with stubbed_providers(), quiet():
        run.run(run_dir, options, aligner=aligner or FakeAligner(), hybrid=hybrid)
    return run_dir


FIXTURES = {"fixture-both": ("both", (), None), "fixture-gloss-fails": ("transcript", ("gloss",), None),
            "fixture-hybrid": ("both", (), "learnsubs.debug.hybrids:trivial")}


def fixture_runs(runs: Path) -> list[Path]:
    """The /debug page's fixture runs in `runs`, made again from nothing, as the launcher would make them (run.json
    with the selection, its launch ended) with every provider stubbed and a FakeAligner: fixture-both (a done run of
    both sources, compared), fixture-gloss-fails (transcript only, the gloss refusing, so its text stage fails) and
    fixture-hybrid (both, and the trivial hybrid of them). Returns their bundles."""
    from learnsubs.debug import bundle, inputs, launch, run

    runs = Path(runs).resolve()
    runs.mkdir(parents=True, exist_ok=True)
    film = make_film(runs / "fixture-film.mkv")
    out = []
    for name, (source, failing, hybrid) in FIXTURES.items():
        run_dir = runs / name
        shutil.rmtree(run_dir, ignore_errors=True)
        asked = {"source": source, "run": name, "lang": "ja", **({} if source == "both" else {"srcSubs": None}),
                 **({"hybrid": hybrid} if hybrid else {})}
        planned = launch.plan(str(film), asked, runs)
        run_dir.mkdir(parents=True)
        about = launch.run_json(planned) | {"launch": {"phase": "ended", "error": None, "failed_at": None}}
        bundle.write_json(run_dir / "run.json", about)
        chosen = planned["select"]["chosen"]
        inputs.extract(film, run_dir / "inputs", audio_track=chosen["audioTrack"], src_subs=chosen["srcSubs"],
                       tr_subs=chosen["trSubs"], clip=None)
        bundle.write_json(run_dir / "inputs" / "tracks.json", planned["select"]["tracks"])
        with stubbed_providers(failing=failing), quiet():
            run.run(run_dir, planned["options"], aligner=FakeAligner(), hybrid=planned["options"]["hybrid"], n=1)
        out.append(bundle.build(run_dir, 1, state=launch.run_state(run_dir / "job.1")))
    return out


if __name__ == "__main__":  # python -m tests.debug_stubs [RUNS_DIR]: the fixture runs, by default in the debugger's runs
    import sys

    from learnsubs.debug import bundle as _bundle, launch as _launch

    for b in fixture_runs(Path(sys.argv[1]) if len(sys.argv) > 1 else _launch.default_runs()):
        print(b, "valid" if not (problems := _bundle.validate(b)) else problems)
