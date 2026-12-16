"""Offline pipeline contract: independent translations, one shared source alignment.

uv run --no-project --with pysubs2 --with cryptography --with httpx --with numpy --with modal python -m unittest discover -s tests
"""
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import traceback
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import numpy as np

from learnsubs import (addition, gloss, idiom, influence, ingest, job, langs, layers, readings, report, serve, sync,
                       transcribe, vocab, wordgloss)
from learnsubs.sealed import seal, unseal
from learnsubs.text import Cue, _core, clean_tr, load_cues
from learnsubs.timings import crc
from tests.debug_stubs import vocab_answer


SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
LANG = SimpleNamespace(code="fr", name="French", clean=clean_tr, cue_sep=" ", asks=(None, None), script=None)
FIXTURES = Path(__file__).parent / "fixtures"
# The units a job made at ad975da, before a job made its source first (resolved), written by that code: what a job
# makes from its stored source is held to it.
UNITS_BEFORE = FIXTURES / "units-before-source-first.json"


# A track with nothing but typeset signs: no dialogue is left of it.
SIGNS = ("[Script Info]\nPlayResY: 360\n\n[V4+ Styles]\nStyle: Signs\n\n[Events]\n"
         + "".join(f"Dialogue: 0,0:00:0{n}.00,0:00:0{n + 1}.00,Signs,,0,0,0,,{{\\pos(1,{n * 50})}}Sign\n" for n in range(1, 6)))


def lines(*texts):
    """An SRT of one-second lines, each starting as the one before it ends, from 0:01."""
    return "".join(f"{i}\n00:00:{i:02},000 --> 00:00:{i + 1:02},000\n{text}\n\n" for i, text in enumerate(texts, 1))


def resolved(uploaded):
    """Each translation's units, by its kind, with the source words they refer to written out as
    [cue, runs, start, end, read]: the same whatever the layers' roles and the order the source stores its words in."""
    words = uploaded["source"]["words"]

    def unit(u):
        return {"start": u["start"], "end": u["end"],
                "src": [[w["cue"], w["runs"], w["start"], w["end"], w.get("read", ["", ""])] for w in map(words.__getitem__, u["src"])],
                "tr": u["tr"], "influence": u["influence"]}

    return {layer["kind"]: [unit(u) for u in layer["units"]]
            for layer in uploaded.values() if layer["format"] == "learnsub-translation"}


def released(spans, rate=1.0, late=0, step=(float("inf"), 0)):
    """Spans (ms) as subtitles made for another release time them: from step's t0 (ms) of the audio on, its d ms later
    (that release has d ms more there), then run `rate` times slower (another frame rate) and `late` ms late."""
    t0, d = step
    return [(round((start + d * (start >= t0)) * rate + late), round((end + d * (start >= t0)) * rate + late))
            for start, end in spans]

# The gloss prompt as it was when glosses were always English: unchanged, so cached glosses stay valid.
ENGLISH_PROMPT = """You write a gloss of French film subtitles for people learning French: a close English translation of each line, read
beside it.

Stay close to the French: give each word the sense it has in its line, keep a word's own meaning rather than a looser
idiom, and don't add, drop or smooth over anything that is said: keep a speaker's interjections, fillers and verbal
tics (an ending a character puts on every line), romanised where English has no word for them. But write every line as
grammatical English, in English word order, with the articles, linking verbs and pronouns English needs where French leaves them out:
"I was young", never "I young was". Translate greetings, slang and set phrases by what they mean where they are said,
not word by word. Keep the names of people and places as names, as English writes them. Write the English in Latin script.

The lines follow each other in one film: read them together, as a sentence can run on from one line to the next, and
give a word the same sense throughout. Translate each line as one line of the gloss. In a line where turns start with
a dash ("- ... - ..."), each turn is a different speaker's: translate each turn on its own, after its dash.

Lines to translate (index: text):
0: Bonjour

Reply with JSON only: {"lines": [...1 strings, one English line per index, in order...]}"""


class GlossFileTest(unittest.TestCase):
    def test_gloss_generation_keeps_supplied_english(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "src.srt").write_text(SRT.format("Bonjour"))
            (d / "tr.srt").write_text(SRT.format("Hello"))

            async def batch(*args):
                return ["Good day"]

            with patch.object(gloss, "CACHE", d / "cache"), patch.object(gloss, "provider", return_value=("https://provider.invalid", "offline")), \
                    patch.object(gloss, "gloss_batch", batch):
                asyncio.run(gloss.gloss_srt(d, LANG))
            self.assertEqual((d / "tr.srt").read_text(), SRT.format("Hello"))
            self.assertIn("Good day", (d / "gloss.srt").read_text())

    def prompt(self, target):
        """The prompt gloss_batch sends for one cue, answered offline."""
        sent = []

        class Client:
            async def post(self, url, json):
                sent.append(json)
                answer = {"choices": [{"message": {"content": '{"lines": ["x"]}'}}]}
                return SimpleNamespace(status_code=200, json=lambda: answer)

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(temp)):
            out = asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), LANG, langs.translation(target), [],
                                                [Cue(0, 1, "Bonjour")], gloss.Tally()))
        self.assertEqual(out, ["x"])
        return sent[0]["messages"][0]["content"]

    def test_english_prompt_is_unchanged(self):
        self.assertEqual(self.prompt("en"), ENGLISH_PROMPT)

    def test_prompt_asks_for_the_target_language(self):
        prompt = self.prompt("de")
        self.assertNotIn("English", prompt)
        self.assertIn("a close German translation of each line", prompt)
        self.assertIn("one German line per index", prompt)
        self.assertEqual(prompt, ENGLISH_PROMPT.replace("English", "German"))

    def test_unknown_target_is_rejected(self):
        for target in ("xx", "EN", "zh-Hant", "und", None):
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, "translation language"):
                asyncio.run(gloss.gloss_srt(Path("unused"), LANG, target=target))


class PipelineTranslationsTest(unittest.TestCase):
    def produce(self, english, invalid_matrix=False, format_version=5,
                native=True, lang=LANG, said="Bonjour", duration="120", padding=0, gpu_seconds=0.0, family=None,
                source=SRT.format("Bonjour"), translation=SRT.format("Hello there"), activity=None, offset_stats=None,
                score=None, truth=None, offsets=None, gloss_srt=SRT.format("Good day"), kind="entry", fails=None,
                undelivered=None, heard=None, published=None, wire=False, pairs=None, signs=None, **job_fields):
        """The layers uploaded, by role, and the events. job_fields: the job's target, trLanguage or minutes, when given.
        published: what the job's callback says it has published, (the sealed bytes of its source, the kinds of its
        translations), or the exception asking raises; None: nothing (self.asked: how often it was asked).
        kind: the job's (None: it says none). "gloss" and "subtitles" add to the source layer `family` holds, with no
        audio. native=False: no source subtitles, so transcription, run for real but for the transcriber's answers
        (`said`, once at 0:01, or once for each of `heard`, (start, end) ms, which is then the sound in the audio), with
        alignment and the aligner unimportable. family: the sealed bytes `base` serves. source, translation: the
        subtitle files, or the exception fetching one raises; activity: the audio's speech activity (sync.activity);
        offset_stats and score: the alignment's. truth: where the speech is, (start, end) ms: the alignment then finds a
        cue starting within 0.3 s of a start of it, and recognises its words well (0.6), and no other (0.1). offsets: the
        shift (s) the alignment finds for each line, which it and its word are moved by. gloss_srt: the gloss written.
        fails: the exception writing the gloss raises ("write"), or scoring a translation of a kind does ("subtitles",
        "gloss"); pairs: the word pairs each translation's scoring says it has, and scores a pair at a time (None: those
        of its units). undelivered: whether an event's batch is dropped (wire: refused by the callback, with whatever
        else is in it), which the events then lack. signs: the job's signs input, a value written as JSON or text as it
        is (None: none); self.signs_limit: the bytes it was fetched with at most. self.sung: the songs
        transcription was told of (s), self.hints: the translation's lines it was given (ms); self.uploaded_at_gloss:
        the roles uploaded when the gloss was written; self.scoring: each translation's scoring as it starts and ends;
        self.stages: the stage reports; self.tracebacks: the exceptions whose traceback went to the container's log, each
        with how it was printed. self.uploaded and self.events are there also when the job fails.
        wire: the job runs as the pipeline runs it (job.report_job), which reports a failure instead of raising it, with
        a real Reporter whose requests are answered here, on a clock that stands still (so its 2 s batching never cuts a
        batch short); self.batches: the events of each batch it sent, in order. self.stages, self.spent and self.logs
        stay empty: those go in the batches."""
        fails = fails or {}
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name) / "job"
        d.mkdir()
        self.aligned = 0
        self.glossed, self.scored, self.transcribers = [], [], []
        self.spent = spent = []  # (kind, usd, generated)
        self.logs, self.src_at_align, self.sung, self.hints, self.scoring = [], None, None, None, []
        self.stages, self.tracebacks = [], []  # (id, state, counts); (exception, print_exception's other arguments)
        self.written, self.at_gloss = {}, {}  # file name: (bytes, st_mtime_ns), as as_srt wrote it and as gloss read it
        events, uploaded = [], {}
        self.events, self.uploaded = events, uploaded  # also when the job fails

        self.input_fetches = []

        def fetch(url, path, limit=None):
            if url == "family-source":
                self.base_fetched = getattr(self, "base_fetched", 0) + 1
                return path.write_bytes(family)
            if url == "published-source":
                self.published_fetched += 1
                return path.write_bytes(published[0])
            self.input_fetches.append(url)
            if url == "signs":
                self.signs_limit = limit
                if isinstance(signs, Exception):
                    raise signs
                return path.write_text(signs if isinstance(signs, str) else json.dumps(signs))
            if isinstance(body := {"source": source, "english": translation, "audio": "audio"}[url], Exception):
                raise body
            path.write_text(body + ("\n2\n00:00:03,000 --> 00:00:04,000\n" + "x" * padding + "\n") * bool(padding) * (url != "audio"))

        def command(args, **kwargs):
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"audio")
            return SimpleNamespace(stdout=duration)

        def align(_, directory, lang, spend):
            self.aligned += 1
            self.aligned_lang = lang
            spend(0.004)  # a reading aid
            self.src_at_align = (directory / "src.srt").read_bytes()
            loaded = load_cues(directory / "src.srt", lang.clean)
            fits = [truth is not None and any(abs(c.start - start) <= 300 for start, _ in truth) for c in loaded]
            stats = offset_stats if truth is None else {"cues_used": len(loaded), "within_0.3s": sum(fits) / len(loaded)}
            spans = [(round(c.start / 1000 + shift, 3), round(c.end / 1000 + shift, 3), shift)
                     for c, shift in zip(loaded, offsets or [0] * len(loaded), strict=True)]
            cues = [{"start": start, "end": end, "offset": shift, "text": c.text,
                     "words": [{"surface": c.text, "core": _core(c.text), "start": start, "end": end,
                                **({} if truth is None and score is None else
                                   {"score": score if truth is None else 0.6 if fit else 0.1})}]}
                    for c, (start, end, shift), fit in zip(loaded, spans, fits)]
            (directory / "src_aligned.json").write_text(json.dumps(
                {"cues": cues, **({} if stats is None else {"offset_stats": stats})}))

        def clip(client, wav, a, b, lang, prompt=None):
            self.transcribers.append(lang.transcriber)
            start, end = (1, 2) if heard is None else (0, b - a)  # all of a chunk that is one stretch of speech
            return {"segments": [{"text": said, "start": start, "end": end}],
                    "words": [{"word": said, "start": start, "end": end - 0.1}], "usage": {"cost": 0.03}}

        def chunks(wav, total, cues=(), songs=()):
            self.sung, self.hints = list(songs), [(c.start, c.end) for c in cues]
            sound = [(0.0, 3.0)] if heard is None else [(start / 1000, end / 1000) for start, end in heard]
            return sound, [{"start": start, "end": end} for start, end in sound]

        async def reading_aids(lang, todo, spend):
            spend(0.004)
            return [None] * len(todo), 0.004

        async def generate(directory, lang, progress, target="en", spend=None, region=None, vocabulary=None, spelt_in=None):
            self.glossed.append(target if region is None else (target, region))
            self.names_from = (vocabulary, spelt_in)
            self.uploaded_at_gloss = list(uploaded)
            if "write" in fails:
                raise fails["write"]
            self.at_gloss = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in map(directory.joinpath, ("src.srt", "tr.srt"))
                             if p.exists()}
            spend(0.01)
            (directory / "gloss.srt").write_text(gloss_srt)
            return 0.01

        async def influences(directory, lang, tr=None, spend=None, max_questions=None, progress=None):
            self.scored.append((directory.name, tr.code, tr.name))
            of = directory.name.split("-")[0]
            self.scoring.append(("start", of))
            await asyncio.sleep(0)  # the job's other translation gets its turn
            if of in fails:
                raise fails[of]
            units = json.loads((directory / "units.json").read_text())
            total = sum(len(u["src_words"]) * len(u["tr_words"]) for u in units) if pairs is None else pairs
            for done in range(total + 1):  # a pair at a time, the translations in turn
                progress(done, total)
                await asyncio.sleep(0)
            spend(0.02)
            # Distinct matrices prove independent results don't overwrite one another.
            value = float("nan") if invalid_matrix else (0.2 if units[0]["tr_text"] == "Hello there" else 0.8)
            (directory / "units_merged.json").write_text(json.dumps(units))
            prefix = directory / f"influence_jev_{influence.DEFAULT_MODE}"
            prefix.with_suffix(".json").write_text(json.dumps({str(u["id"]): [[value] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}))
            Path(str(prefix) + ".cost.json").write_text('{"cost":0.02}')
            self.scoring.append(("end", of))

        def as_srt(path, out, **kwargs):
            songs = real_as_srt(path, out, **kwargs)
            os.utime(out, ns=(1_000_000_000, 1_000_000_000))  # long ago: a rewrite, however quick, changes it
            self.written[out.name] = (out.read_bytes(), out.stat().st_mtime_ns)
            return songs

        real_as_srt = job.as_srt

        def upload(url, *, content, **kwargs):
            uploaded[url] = unseal(content, "12" * 32)
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

        def send(*batch, **kwargs):
            if undelivered and any(map(undelivered, batch)):
                return False
            events.extend(batch)
            return True

        self.asked = self.published_fetched = 0

        def published_by_now():
            self.asked += 1
            if isinstance(published, Exception):
                raise published
            if published is None:
                return {"source": None, "translations": []}
            return {"source": "published-source", "translations": list(published[1])}

        rep = SimpleNamespace(
            send=send, stage=lambda id, state="active", **counts: self.stages.append((id, state, counts)),
            spend=lambda kind, usd, generated=False: spent.append((kind, usd, generated)),
            log=lambda *args: self.logs.append(args),
            # as a site that signs no debug artefact (tests/test_artefact.py has one that does)
            upload_urls=lambda roles: {role: {"url": role, "key": f"stored/{role}"} for role in roles if role != "debug"},
            published=published_by_now,
        )
        new = kind not in ("gloss", "subtitles")
        inputs = {"audio": "audio", "src_subs": "source"} if new else {}
        if not native:
            inputs.pop("src_subs", None)
        if english:
            inputs["tr_subs"] = "english"
        if signs is not None:
            inputs["signs"] = "signs"
        aligner = SimpleNamespace(
            make_aligner=lambda lang, remote=True: SimpleNamespace(gpu_seconds=gpu_seconds, usd_per_s=0.59 / 3600),
            align_section=align)
        blocked = {"learnsubs.align": None, "learnsubs.ctc.engine": None}  # a transcript never loads the aligner
        with patch.dict("sys.modules", {"learnsubs.align": aligner} if native else blocked), \
                patch.object(langs, "get", return_value=lang), patch.object(job, "fetch", fetch), \
                patch.object(transcribe, "transcribe_clip", clip), \
                patch.object(transcribe, "sound_chunks", chunks), \
                patch.object(readings, "_annotate", reading_aids), \
                patch.object(job.subprocess, "run", command), patch.object(job.tempfile, "mkdtemp", return_value=str(d)), \
                patch.object(gloss, "gloss_srt", generate), patch.object(influence, "run_section", influences), \
                patch.object(wordgloss, "gloss_units", AsyncMock(return_value=({}, 0.0, 0))), \
                patch.object(idiom, "run", getattr(self, "idioms", None) or AsyncMock(return_value={})), \
                patch("httpx.put", upload), patch.object(job, "as_srt", as_srt), \
                patch.object(job.traceback, "print_exception", lambda e, *args, **kwargs: self.tracebacks.append((e, args, kwargs))), \
                patch.object(sync, "activity", lambda wav: np.zeros(1200) if activity is None else activity):
            the_job = {"lang": "fr", "key": "12" * 32, "audioTrack": 7, "inputs": inputs, "formatVersion": format_version,
                       **({} if kind is None else {"kind": kind}), **job_fields}
            if wire:
                self.batches = []
                client = httpx.Client

                def answer(request):
                    body, path = json.loads(request.content), request.url.path
                    if path == "/pipeline/upload":
                        return httpx.Response(200, json=rep.upload_urls(body["roles"]))
                    if path == "/pipeline/resume":
                        return httpx.Response(200, json=published_by_now())
                    if undelivered and any(map(undelivered, body["events"])):
                        return httpx.Response(400)
                    self.batches.append(body["events"])
                    events.extend(body["events"])
                    return httpx.Response(204)

                with patch.dict("os.environ", {"PIPELINE_SECRET": "fixture"}), \
                        patch("httpx.Client", lambda **kw: client(transport=httpx.MockTransport(answer), **kw)), \
                        patch.object(report, "time", SimpleNamespace(monotonic=lambda: 1000.0, sleep=lambda s: None)), \
                        patch.object(job.traceback, "print_exc"):
                    job.report_job({**the_job, "job_id": "fixture", "callback": "https://backend.invalid/pipeline"})
            else:
                job.run(the_job, rep)
        made = new and published is None  # a rerun builds on the source its job published
        self.assertEqual(self.aligned, int(native and made))
        self.assertEqual(len(self.transcribers), (1 if heard is None else len(heard)) * int(not native and made))
        self.assertFalse(d.exists())  # the work dir, caches and all
        done = (event for event in events if event["type"] == "done")
        self.done = next(done, None) if wire else next(done)  # a job that failed said so (wire) or raised
        return uploaded, events

    def reported(self, *types):
        """The job's events of these types, in the order it sent them."""
        return [e for e in self.events if e["type"] in types]

    def family_source(self, key, **more):
        """The first source of a family, as `base` serves it, opened with `key`."""
        return seal({"format": "learnsub-source", "version": 5, "lang": "fr", "cues": [], "shifts": [], "texts": [],
                     "words": [], **more}, key)

    def test_a_new_source_in_a_family_makes_everything_and_doesnt_add_to_the_stored_source(self):
        self.base_fetched = 0
        data, _ = self.produce(english=True, kind="source", base="family-source", family=self.family_source("12" * 32))
        self.assertEqual(self.base_fetched, 1)
        self.assertEqual(set(data), {"source", "subtitles", "gloss"})
        [made] = self.reported("source")
        self.assertEqual((made["key"], made["kind"]), ("stored/source", "subtitles"))

    def test_a_new_source_keeps_saying_it_transcribed(self):
        self.produce(english=False, native=False, lang=langs.get("fa"), said="سلام", kind="source",
                     base="family-source", family=self.family_source("12" * 32, lang="fa"))
        self.assertEqual([e["kind"] for e in self.reported("source")], ["transcript"])

    def test_a_key_that_doesnt_open_the_family_fails_before_anything_is_fetched_or_paid_for(self):
        with self.assertRaisesRegex(report.Refused, "key") as caught:
            self.produce(english=True, kind="source", base="family-source", family=self.family_source("34" * 32))
        self.assertEqual(caught.exception.code, "keyMismatch")
        self.assertEqual(self.input_fetches, [])
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))

    def test_a_family_in_another_language_or_a_layer_that_is_no_source_fails_before_any_spend(self):
        with self.assertRaisesRegex(ValueError, "spoken"):
            self.produce(english=True, kind="source", base="family-source", family=self.family_source("12" * 32, lang="de"))
        self.assertEqual((self.input_fetches, self.spent), ([], []))
        with self.assertRaisesRegex(ValueError, "source"):
            self.produce(english=True, kind="source", base="family-source",
                         family=self.family_source("12" * 32, format="learnsub-translation"))
        self.assertEqual((self.input_fetches, self.spent), ([], []))

    def test_transcription_only_job_never_imports_the_aligner_for_any_transcriber(self):
        cases = [(langs.get("fr"), "Bonjour"), (langs.get("fa"), "سلام")]
        self.assertEqual({lang.transcriber for lang, _ in cases}, {langs.MAI, "elevenlabs/scribe-v2"})
        for lang, said in cases:
            with self.subTest(transcriber=lang.transcriber):
                data, events = self.produce(english=True, native=False, lang=lang, said=said)
                self.assertEqual(self.transcribers, [lang.transcriber])
                self.assertEqual(data["source"]["texts"], [said])
                self.assertIn({"type": "generated", "sides": ["src", "gloss"]}, events)

    def test_spend_is_reported_by_kind_as_it_is_paid(self):
        self.produce(english=True, native=False, lang=langs.get("fa"), said="سلام")
        self.assertEqual(self.spent, [("transcribe", 0.03, True), ("readings", 0.004, False), ("gloss", 0.01, True),
                                      ("influence", 0.02, False), ("influence", 0.02, False)])
        self.produce(english=True)  # supplied subtitles: CTC alignment, on Modal's GPU
        self.assertEqual([kind for kind, *_ in self.spent], ["readings", "align", "gloss", "influence", "influence"])

    def test_a_gloss_s_idiom_lines_are_in_its_layer_and_paid_for_as_influence(self):
        asked = []

        async def idioms(d, lang, tr, subtitles=None, spend=lambda usd: None):
            asked.append((d.name, tr.code, subtitles and subtitles.name))
            units = [u for u in json.loads((d / "units_merged.json").read_text()) if u["src_words"] and u["tr_words"]]
            made = {str(units[0]["id"]): {"text": "Let bygones be bygones", "from": "model",
                                          "influence": [[0.5] * len(units[0]["src_words"])] * 4}}
            (d / "idioms.json").write_text(json.dumps(made))
            spend(0.001)
            return made

        self.idioms = idioms
        uploaded, _ = self.produce(english=True)
        layer = uploaded["gloss"]
        [(directory, code, subtitles)] = asked
        self.assertEqual(directory, f"gloss-{code}")
        # supplied subtitles are taken from only where they are in the gloss's language
        self.assertEqual(subtitles, f"subtitles-{code}" if code == "en" else None)
        self.assertEqual(layer["idioms"]["texts"], ["Let bygones be bygones"])
        [with_idiom] = [u for u in layer["units"] if "idiom" in u]
        self.assertEqual([line for line, _ in with_idiom["idiom"]["tr"]], [0] * 4)
        self.assertNotIn("idioms", uploaded["subtitles"])
        self.assertEqual(self.spent[-1], ("influence", 0.001, False))

    def test_idiom_lines_that_fail_leave_the_gloss_without_them_and_say_so(self):
        self.idioms = AsyncMock(side_effect=RuntimeError("no idioms today"))
        uploaded, events = self.produce(english=True)
        self.assertNotIn("idioms", uploaded["gloss"])
        self.assertIn(("influence", "gloss (en): no idiom lines: RuntimeError: no idioms today", "warn"), self.logs)
        self.assertIsNotNone(self.done)

    def test_reading_aids_and_gpu_time_are_separate_kinds(self):
        self.produce(english=True, gpu_seconds=3600)
        self.assertIn(("readings", 0.004, False), self.spent)
        self.assertIn(("align", 0.59, False), self.spent)

    def test_a_given_aligner_is_used_in_place_of_the_remote_one(self):
        given = SimpleNamespace(gpu_seconds=7200, usd_per_s=0.5 / 3600)  # the job's remote one has 3600 s
        make_source = job.make_source
        with patch.object(job, "make_source", lambda *args: make_source(*args, aligner=given)):
            self.produce(english=True, gpu_seconds=3600)
        self.assertEqual([usd for kind, usd, _ in self.spent if kind == "align"], [1.0])

    def source_words(self, source):
        from learnsubs.timings import rebuild
        return [rebuild(source["texts"][w["cue"]], w["runs"]) for w in source["words"]]

    def chinese(self, fails=False, **kwargs):
        """produce, for a Chinese film, with the model's two questions about its words (vocab.py) answered here: no
        names, and every word it guessed one word; fails: its requests raise. self.vocab_asked: how many it was sent."""
        self.vocab_asked = 0

        async def post(client, sem, body, what):
            self.vocab_asked += 1
            if fails:
                raise RuntimeError("vocab: 503 busy, 5 times")
            return vocab_answer(body)

        with patch.object(vocab, "post", post), patch.object(vocab, "provider", return_value=("https://provider.invalid", "offline")):
            return self.produce(lang=langs.get("zh"), **kwargs)

    def test_a_chinese_films_names_are_words_of_its_source(self):
        """Cheng Xiaoshi, calm down! (Link Click S01E01, transcribed): 程小时 is one word, not 程|小时 "Cheng, hours",
        by the name its English spells (vocab.py)."""
        uploaded, _ = self.chinese(english=True, native=False, said="程小时，别干傻事了。",
                                   translation=SRT.format("Cheng Xiaoshi, calm down!"))
        self.assertEqual(self.source_words(uploaded["source"])[0], "程小时，")
        # Step 2 makes its translations from those words, and never splits the source again
        self.assertEqual({tuple(u["src"]) for u in uploaded["gloss"]["units"]},
                         {tuple(range(len(uploaded["source"]["words"])))})
        # what the model was asked about the film's words is spent as reading aids are
        self.assertEqual(self.vocab_asked, 3)  # its names, and the words it guessed twice
        self.assertEqual(self.spent[:5], [("transcribe", 0.03, True), *[("readings", 0.0001, False)] * 3, ("gloss", 0.01, True)])
        # the source's rendering in traditional characters is s2tw's, and asks the model nothing
        self.assertEqual((uploaded["source"]["script"], uploaded["source"]["scripts"]),
                         ("Hans", {"Hant": {"texts": ["程小時，別幹傻事了。"]}}))
        self.assertNotIn("script", uploaded["gloss"])  # an English gloss
        uploaded, _ = self.chinese(english=False, native=False, said="程小时，别干傻事了。")
        self.assertEqual(self.source_words(uploaded["source"])[:2], ["程", "小时，"])  # with no translation to spell it

    def test_a_model_that_cant_be_asked_about_a_films_words_doesnt_fail_its_job(self):
        uploaded, events = self.chinese(fails=True, english=True, native=False, said="程小时，别干傻事了。",
                                        translation=SRT.format("Cheng Xiaoshi, calm down!"))
        self.assertEqual(self.source_words(uploaded["source"])[0], "程小时，")
        self.assertEqual([e["type"] for e in events if e["type"] in ("source", "failed", "done")], ["source", "done"])
        self.assertEqual([kind for kind, *_ in self.spent], ["transcribe", "gloss", "influence", "influence"])

    def test_supplied_chinese_subtitles_are_aligned_by_the_films_own_tokenizer(self):
        self.chinese(english=True, source=SRT.format("程小时"), translation=SRT.format("Cheng Xiaoshi, calm down!"))
        self.assertEqual([w.surface for w in self.aligned_lang.tokenize("程小时")], ["程小时"])
        self.produce(english=True)  # a language without such rules is aligned as it is
        self.assertIs(self.aligned_lang, LANG)

    def test_source_subtitles_much_longer_than_claimed_fail_before_any_paid_work(self):
        with self.assertRaisesRegex(ValueError, "the source subtitles have 307 characters of dialogue"):
            self.produce(english=True, srcChars=10, padding=300)
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        for field in ("srcChars", "trChars"):
            for claimed in ("10", True, -1, {}):
                with self.subTest(field=field, claimed=claimed), self.assertRaisesRegex(ValueError, field):
                    self.produce(english=True, **{field: claimed})
                self.assertEqual((self.aligned, self.spent), (0, []))

    def test_translation_subtitles_much_longer_than_claimed_are_skipped_and_the_gloss_is_made(self):
        uploaded, _ = self.produce(english=True, trChars=10, padding=300)
        [skipped] = self.reported("skipped")
        self.assertEqual((skipped["kind"], skipped["language"]), ("subtitles", "en"))
        self.assertRegex(skipped["error"], "^ValueError: the translation subtitles have 311 characters of dialogue")
        self.assertNotIn("code", skipped)
        self.assertEqual((set(uploaded), self.glossed, self.scored), ({"source", "gloss"}, ["en"], [("gloss-en", "en", "English")]))

    def test_honest_character_claims_pass(self):
        n, m = len("Bonjour"), len("Hello there")
        self.produce(english=True, srcChars=n, trChars=m)
        self.produce(english=True, srcChars=int(n * 0.95), trChars=int(m * 0.95))
        self.produce(english=True, srcChars=n, trChars=m, padding=150)  # within the slack

    def test_counts_are_dialogue_code_points_as_the_browser_counts_them(self):
        path = Path(self.tmp_path()) / "x.srt"
        path.write_text(SRT.format("{\\i1}" + "\U00020000\U0001F600" * 50 + "{\\i0}"), encoding="utf-8")
        self.assertEqual(job.dialogue_chars(path), 100)

    def tmp_path(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        return tmp.name

    def test_audio_much_longer_than_claimed_fails_before_any_paid_work(self):
        with self.assertRaisesRegex(report.Refused, "the audio is 10.0 min long, more than the 5 min") as caught:
            self.produce(english=True, native=False, duration="600", minutes=5)
        self.assertEqual(caught.exception.code, "audioLonger")
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        for claimed in (8, 8.2, 30):  # 10 min fits 8 min * 1.1 + 2
            with self.subTest(minutes=claimed):
                self.produce(english=True, duration="600", minutes=claimed)
        for claimed in ("10", True, -1, {}):
            with self.subTest(minutes=claimed), self.assertRaisesRegex(ValueError, "minutes"):
                self.produce(english=True, minutes=claimed)

    def test_only_format_5_is_made(self):
        for version in (None, 0, 1, 2, 3, 4, 6, True, "5"):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "version"):
                self.produce(english=True, format_version=version)
            self.assertEqual((self.aligned, self.spent), (0, []))

    def test_invalid_model_output_is_rejected_before_publishing(self):
        with self.assertRaisesRegex(ValueError, "influence"):
            self.produce(english=True, invalid_matrix=True)
        self.assertEqual(set(self.uploaded), {"source"})
        self.assertEqual([e["kind"] for e in self.reported("skipped", "translation")], ["subtitles", "gloss"])  # both skipped

    def test_job_without_target_glosses_and_scores_in_english(self):
        self.produce(english=True)
        self.assertEqual(self.glossed, ["en"])
        # the film's names, where step 1 found them (vocab.film), and the language their spellings are in
        self.assertEqual(self.names_from, (Path(self.tmp.name) / "job" / "vocabulary.json", "en"))
        self.assertEqual(self.scored, [("subtitles-en", "en", "English"), ("gloss-en", "en", "English")])

    def test_uploads_a_source_and_a_layer_for_each_of_its_translations(self):
        layers, events = self.produce(english=True, target="en", trLanguage="en")
        translation = lambda kind, text, tr, value: {
            "format": "learnsub-translation", "version": 5, "kind": kind, "language": "en",
            "cues": [[1000, 2000, crc(text)]], "texts": [text],
            "units": [{"start": 1, "end": 2, "src": [0], "tr": tr, "influence": [[value], [value]]}]}
        self.assertEqual(layers, {
            "source": {"format": "learnsub-source", "version": 5, "lang": "fr", "cues": [[1000, 2000, crc("Bonjour")]],
                       "shifts": [0], "texts": ["Bonjour"], "words": [{"cue": 0, "runs": [0, 7], "start": 1, "end": 2}]},
            "subtitles": translation("subtitles", "Hello there", [[0, [0, 5]], [0, [6, 11]]], 0.2),
            "gloss": translation("gloss", "Good day", [[0, [0, 4]], [0, [5, 8]]], 0.8)})
        self.assertIn({"type": "generated", "sides": ["gloss"]}, events)

    def test_the_source_is_uploaded_and_reported_before_any_translation_is_made(self):
        uploaded, events = self.produce(english=True)
        types = [e["type"] for e in events]
        self.assertLess(types.index("source"), types.index("translation"))
        self.assertEqual(self.uploaded_at_gloss, ["source"])
        self.assertEqual(events[types.index("source")], {
            "type": "source", "formatVersion": 5, "key": "stored/source", "kind": "subtitles",
            "engine": {"align": serve.align_engine(LANG)}, "cues": 1, "words": 1})

    def test_a_source_that_cannot_be_rebuilt_from_its_layer_is_not_uploaded_or_reported(self):
        """Every translation is made from the source rebuilt from its layer: a source that can't be is one nothing
        could ever be added to, so it fails its job before it is published."""
        real = layers.source_layer

        def damaged(d, lang, aligned):
            source = real(d, lang, aligned)
            source["cues"][0][2] = "00000000"  # not the crc of its line: the rebuild doesn't give the stored lines back
            return source

        with patch.object(layers, "source_layer", damaged):
            with self.assertRaisesRegex(ValueError, "the source subtitles can't be rebuilt"):
                self.produce(english=True)
            self.assertEqual((self.uploaded, self.reported("source", "skipped", "translation", "done")), ({}, []))
            self.assertEqual((self.glossed, self.scored), ([], []))
            self.produce(english=True, wire=True)  # as the pipeline runs it: the job says it failed, and no more
            self.assertEqual((self.uploaded, self.done), ({}, None))
            self.assertEqual(self.reported("source", "skipped", "translation", "done", "failed"), [
                {"type": "failed", "error": "ValueError: the source subtitles can't be rebuilt from this learnsub"}])

    def test_the_source_is_rebuilt_once_a_job_before_it_is_uploaded_or_from_the_stored_layer(self):
        rebuilds = []

        def rebuild(source, lang, d):
            rebuilds.append((source, list(self.uploaded), d.name))
            return real(source, lang, d)

        real = addition.rebuild_source
        with patch.object(addition, "rebuild_source", rebuild):
            uploaded, _ = self.produce(english=True)
            [(source, uploaded_then, directory)] = rebuilds  # once, for both of its translations
            self.assertEqual((source, uploaded_then, directory), (uploaded["source"], [], "translations"))
            # An added translation and a rerun rebuild it from the layer that is stored.
            stored = seal(json.loads(json.dumps(uploaded["source"])), "12" * 32)
            del rebuilds[:]
            self.produce(english=False, kind="gloss", base="family-source", family=stored)
            self.produce(english=True, published=(stored, ["subtitles"]))
            self.assertEqual([(source, directory) for source, _, directory in rebuilds], [(uploaded["source"], "translations")] * 2)

    def test_a_dropped_batch_of_log_lines_does_not_fail_the_job_whose_source_was_delivered(self):
        """The line logged just before the `source` event is in the batch before it. A callback that refuses that batch
        and takes the next has published the source: the job goes on to its translations and is done."""
        uploaded, _ = self.produce(english=True, wire=True,
                                   undelivered=lambda e: e["type"] == "log" and "words timed" in e["text"])
        self.assertEqual([e["type"] for e in self.reported("source", "skipped", "translation", "done", "failed")],
                         ["source", "translation", "translation", "done"])
        self.assertEqual(set(uploaded), {"source", "subtitles", "gloss"})
        self.assertFalse(any(e["type"] == "log" and "words timed" in e["text"] for e in self.events))  # it was dropped

    def left_out(self):
        """The log's warnings that the source was made without the translation subtitles."""
        return [text for _, text, *kind in self.logs if kind == ["warn"] and "left out of making the source" in text]

    def test_translation_subtitles_that_cannot_be_read_do_not_stop_the_source_and_are_skipped(self):
        uploaded, _ = self.produce(english=True, translation="not a subtitle file")
        self.assertEqual([e["type"] for e in self.reported("source", "skipped", "translation", "done")],
                         ["source", "skipped", "translation", "done"])
        [skipped] = self.reported("skipped")
        self.assertEqual(skipped["kind"], "subtitles")
        self.assertIn("No suitable formats", skipped["error"])  # pysubs2's
        self.assertEqual(set(uploaded), {"source", "gloss"})
        self.assertEqual(len(self.left_out()), 1)

    def test_translation_subtitles_that_cannot_be_fetched_do_not_stop_the_source_and_are_skipped(self):
        uploaded, _ = self.produce(english=True, translation=ValueError("tr is larger than the 64 MB that can be processed"))
        self.assertEqual(self.input_fetches.count("english"), 2)  # for the source's evidence, and again for themselves
        [skipped] = self.reported("skipped")
        self.assertEqual(skipped["error"], "ValueError: tr is larger than the 64 MB that can be processed")
        self.assertEqual(set(uploaded), {"source", "gloss"})
        self.assertEqual(len(self.left_out()), 1)

    def test_a_source_file_that_cannot_be_read_is_not_blamed_on_the_translation(self):
        with self.assertRaisesRegex(Exception, "No suitable formats"):
            self.produce(english=True, source="not a subtitle file")
        self.assertEqual((self.left_out(), self.uploaded, self.spent), ([], {}, []))

    def test_a_translation_that_cannot_be_synced_does_not_stop_a_transcribed_source(self):
        with patch.object(sync, "sync_srt", side_effect=RuntimeError("no sync")):
            uploaded, _ = self.produce(english=True, native=False, lang=langs.get("fr"))
        self.assertIn("source", uploaded)
        self.assertEqual((self.hints, self.sung), ([], []))  # transcribed without them
        self.assertEqual(len(self.left_out()), 1)

    def test_a_source_keeps_the_shift_alignment_found_for_each_line(self):
        layers, _ = self.produce(english=False, offsets=[0.2, -1.5], source=lines("Bonjour", "Merci"))
        self.assertEqual((layers["source"]["cues"], layers["source"]["shifts"]),
                         ([[1000, 2000, crc("Bonjour")], [2000, 3000, crc("Merci")]], [0.2, -1.5]))
        self.assertEqual([(w["cue"], w["start"], w["end"]) for w in layers["source"]["words"]], [(0, 1.2, 2.2), (1, 0.5, 1.5)])

    def test_a_transcripts_lines_have_a_shift_of_0(self):
        layers, _ = self.produce(english=False, native=False, lang=langs.get("fr"))
        self.assertEqual((layers["source"]["version"], layers["source"]["shifts"]), (5, [0]))

    def test_a_job_makes_the_units_it_made_before_source_first(self):
        """Three lines each way, each starting as the one before it ends, and found 0.2 s late, 0.2 s late and 0.3 s
        early: the second and third are then spoken over each other for 0.5 s, so they and their translations are one
        unit, where their own times would make three. A translation line goes with its nearest source line."""
        uploaded, _ = self.produce(english=True, offsets=[0.2, 0.2, -0.3],
                                   source=lines("Bonjour", "Merci beaucoup", "Au revoir"),
                                   translation=lines("Hello there", "Thanks a lot", "Goodbye"),
                                   gloss_srt=lines("Good day", "Thanks much", "To the seeing again"))
        made = json.loads(json.dumps(resolved(uploaded)))
        self.assertEqual(made, json.loads(UNITS_BEFORE.read_text()))
        self.assertEqual([len(units) for units in made.values()], [2, 2])  # by their own times, three each

    def test_a_gloss_is_paired_and_stored_a_line_for_each_source_line(self):
        """Two source lines glossed alike, spoken over each other, keep a gloss line each, and a line glossed without a
        letter is kept, shown and never asked about."""
        timed = lambda *cues: "".join(f"{i}\n00:00:0{a},000 --> 00:00:0{b},000\n{t}\n\n" for i, (a, b, t) in enumerate(cues, 1))
        uploaded, _ = self.produce(english=False, source=timed((1, 3, "Oui"), (2, 4, "Si"), (6, 7, "Ah")),
                                   gloss_srt=timed((1, 3, "Yes."), (2, 4, "Yes."), (6, 7, "—!")))
        layer = uploaded["gloss"]
        self.assertEqual(layer["texts"], ["Yes.", "Yes.", "—!"])
        self.assertEqual([[ref[0] for ref in u["tr"]] for u in layer["units"]], [[0, 1], [2]])

    def test_translations_are_reported_subtitles_first(self):
        uploaded, _ = self.produce(english=True)
        self.assertEqual([e["kind"] for e in self.reported("translation")], ["subtitles", "gloss"])
        self.assertEqual(list(uploaded), ["source", "subtitles", "gloss"])

    def test_stages_are_reported_for_all_of_a_jobs_translations_together(self):
        self.produce(english=True)
        self.assertEqual(self.stages, [
            ("transcribe", "done", {"done": 0, "total": 0}), ("align", "active", {}), ("align", "done", {"done": 1, "total": 1}),
            ("gloss", "active", {}), ("gloss", "done", {}),
            ("pair", "active", {}), ("pair", "done", {"done": 2, "total": 2}),  # a line, in two translations
            # A word by two, twice: the word pairs scored, from when both translations have said how many they have.
            ("influence", "active", {}), *[("influence", "active", {"done": n, "total": 4}) for n in range(5)],
            ("influence", "done", {"done": 4, "total": 4})])

    def test_influence_progress_is_reported_at_most_once_a_percent(self):
        self.produce(english=True, pairs=1000)
        progress = [counts for id, state, counts in self.stages if (id, state) == ("influence", "active") and counts]
        self.assertEqual(len(progress), 101)
        self.assertEqual({p["total"] for p in progress}, {2000})
        done = [p["done"] for p in progress]
        self.assertEqual((done[0], done[-1], done), (0, 2000, sorted(done)))

    def test_the_translation_subtitles_reading_is_logged_once_as_they_are_read_for_themselves(self):
        """Step 1 reads them too, as evidence for the source: that reading goes to the container's log alone."""
        for native in (True, False):
            with self.subTest(native=native):
                self.produce(english=True, native=native, lang=LANG if native else langs.get("fr"))
                read = [(stage, text) for stage, text, *_ in self.logs if text.startswith("tr: ") and " lines in" in text]
                self.assertEqual(read, [("fetch", "tr: 1 lines in, 1 dialogue lines out")])
                logged = [stage for stage, *_ in self.logs]
                self.assertLess(logged.index("align"), logged.index("fetch", logged.index("align")))  # after the source

    def test_a_new_free_job_goes_by_its_claims_not_by_the_free_dialogue_of_an_addition(self):
        with patch.object(job, "FREE_MAX_CHARS", 3):
            uploaded, _ = self.produce(english=True, free=True)
        self.assertEqual(set(uploaded), {"source", "subtitles", "gloss"})

    def test_each_layer_is_reported_with_its_engine_and_counts_and_then_the_job_is_done(self):
        self.produce(english=True, target="de", trLanguage="es")
        self.assertEqual(self.reported("source", "translation", "skipped", "done"), [
            {"type": "source", "formatVersion": 5, "key": "stored/source", "kind": "subtitles",
             "engine": {"align": serve.align_engine(LANG)}, "cues": 1, "words": 1},
            {"type": "translation", "key": "stored/subtitles", "kind": "subtitles", "language": "es",
             "engine": {"pair": serve.ENGINES["pair"], "influence": serve.ENGINES["influence"], "glosses": f"{gloss.MODEL} {serve.ENGINES['glosses']}"}, "cues": 1, "units": 1},
            {"type": "translation", "key": "stored/gloss", "kind": "gloss", "language": "de",
             "engine": {"gloss": f"{gloss.MODEL} {serve.ENGINES['gloss']}",
                        "idioms": f"jev {gloss.MODEL} {serve.ENGINES['idioms']}", "pair": serve.ENGINES["pair"],
                        "influence": serve.ENGINES["influence"], "glosses": f"{gloss.MODEL} {serve.ENGINES['glosses']}"}, "cues": 1, "units": 1},
            {"type": "done"}])
        self.assertEqual(self.events[-1], {"type": "done"})

    def test_translations_are_scored_together(self):
        self.produce(english=True)
        self.assertEqual(self.scoring, [("start", "subtitles"), ("start", "gloss"), ("end", "subtitles"), ("end", "gloss")])

    def test_subtitles_that_fail_are_skipped_and_the_gloss_is_still_made(self):
        uploaded, _ = self.produce(english=True, translation=SIGNS)  # no dialogue
        self.assertEqual([e["type"] for e in self.reported("skipped", "translation", "done")], ["skipped", "translation", "done"])
        [skipped] = self.reported("skipped")
        self.assertEqual((skipped["kind"], skipped["language"], skipped["code"]), ("subtitles", "en", "noDialogue"))
        self.assertRegex(skipped["error"], "^Refused: the translation subtitles have no dialogue left")
        self.assertEqual((set(uploaded), self.scored), ({"source", "gloss"}, [("gloss-en", "en", "English")]))
        self.assertTrue(any(kind == ["warn"] and text.startswith("subtitles (en) skipped: ") for _, text, *kind in self.logs))

    def test_a_job_without_a_gloss_makes_its_source_and_is_done(self):
        uploaded, events = self.produce(english=False, gloss=False)
        self.assertEqual((set(uploaded), self.glossed, self.scored), ({"source"}, [], []))
        self.assertEqual([e["type"] for e in self.reported("source", "skipped", "translation", "done")], ["source", "done"])
        self.assertIn({"type": "generated", "sides": []}, events)
        self.assertFalse(any(kind == "gloss" for kind, *_ in self.spent))

    def test_a_job_without_a_gloss_pairs_the_subtitles_it_was_given(self):
        uploaded, events = self.produce(english=True, gloss=False)
        self.assertEqual((set(uploaded), self.glossed), ({"source", "subtitles"}, []))
        self.assertEqual([e["kind"] for e in self.reported("translation")], ["subtitles"])
        self.assertEqual(self.reported("done"), [{"type": "done"}])
        self.assertIn({"type": "generated", "sides": []}, events)

    def test_a_job_without_a_gloss_whose_subtitles_fail_fails(self):
        """Convex holds it done all the same, its source published (jobs.ts stillMissing): the pipeline says why."""
        with self.assertRaisesRegex(Exception, "no dialogue"):
            self.produce(english=True, gloss=False, translation=SIGNS)
        self.assertEqual(set(self.uploaded), {"source"})

    def test_only_a_new_job_without_a_gloss_language_can_be_without_a_gloss(self):
        for fields, error in (({"gloss": True}, "not false"), ({"gloss": False, "target": "de"}, "no gloss language"),
                              ({"gloss": False, "targetRegion": "TW"}, "no gloss language")):
            with self.subTest(fields=fields), self.assertRaisesRegex(ValueError, error):
                self.produce(english=True, **fields)
            self.assertEqual((self.aligned, self.spent), (0, []))

    def test_a_new_jobs_subtitles_covering_under_half_of_the_source_are_skipped(self):
        # Five source lines from 0:01 to 0:06, and subtitles for the first two of them: 40% of the dialogue.
        source = lines("Bonjour", "Merci", "Au revoir", "Oui", "Non")
        uploaded, _ = self.produce(english=True, source=source, translation=lines("Hello there", "Thanks"))
        [skipped] = self.reported("skipped")
        self.assertEqual((skipped["kind"], skipped["code"]), ("subtitles", "subsCoverage"))
        self.assertRegex(skipped["error"], "cover 40% of the source's dialogue")
        self.assertEqual(set(uploaded), {"source", "gloss"})
        uploaded, _ = self.produce(english=True, source=source, translation=lines("Hello there", "Thanks", "Goodbye"))
        self.assertEqual((self.reported("skipped"), set(uploaded)), ([], {"source", "subtitles", "gloss"}))  # 60%

    def test_subtitles_that_fail_while_scoring_are_skipped_too(self):
        uploaded, _ = self.produce(english=True, fails={"subtitles": RuntimeError("no answer")})
        self.assertEqual(self.reported("skipped", "translation", "done"), [
            {"type": "skipped", "kind": "subtitles", "language": "en", "error": "RuntimeError: no answer"},
            next(e for e in self.events if e["type"] == "translation"), {"type": "done"}])
        self.assertEqual([e["kind"] for e in self.reported("translation")], ["gloss"])
        self.assertEqual(set(uploaded), {"source", "gloss"})
        self.assertEqual(self.scoring, [("start", "subtitles"), ("start", "gloss"), ("end", "gloss")])  # the gloss's went on
        # Its progress, the gloss's alone: the subtitles failed before they said how many word pairs they had.
        self.assertEqual([counts for id, state, counts in self.stages if (id, state) == ("influence", "active") and counts],
                         [{"done": n, "total": 2} for n in range(3)])

    def test_where_a_skipped_translation_failed_goes_to_the_containers_log_and_not_the_jobs(self):
        error = RuntimeError("no answer")
        self.produce(english=True, fails={"subtitles": error})
        self.assertEqual(self.tracebacks, [(error, (), {})])  # to stderr, as a failed job's
        self.assertIn("influences", [frame.f_code.co_name for frame, _ in traceback.walk_tb(error.__traceback__)])  # where it was raised
        self.assertEqual([text for _, text, *_ in self.logs if "no answer" in text], ["subtitles (en) skipped: RuntimeError: no answer"])
        self.assertFalse(any("Traceback" in text for _, text, *_ in self.logs))

    def test_a_refusal_and_the_failure_a_job_fails_with_have_no_traceback_of_their_own(self):
        self.produce(english=True, translation=SIGNS)  # refused: its message says all there is
        self.assertEqual(self.tracebacks, [])
        with self.assertRaisesRegex(RuntimeError, "no answer"):  # raised: the job's failure prints it
            self.produce(english=False, fails={"gloss": RuntimeError("no answer")})
        self.assertEqual(self.tracebacks, [])
        first = RuntimeError("no answer")
        with self.assertRaisesRegex(RuntimeError, "nor here"):  # of two, the one the job went on without
            self.produce(english=True, fails={"subtitles": first, "gloss": RuntimeError("nor here")})
        self.assertEqual(self.tracebacks, [(first, (), {})])

    def test_a_gloss_that_fails_is_skipped_when_the_subtitles_were_made(self):
        for point in ("write", "gloss"):  # as it is written, and as it is scored
            with self.subTest(fails=point):
                uploaded, _ = self.produce(english=True, target="de", fails={point: report.Refused("freeLimit", "too much")})
                self.assertEqual(self.reported("skipped", "translation", "done"), [
                    {"type": "skipped", "kind": "gloss", "language": "de", "error": "Refused: too much", "code": "freeLimit"},
                    next(e for e in self.events if e["type"] == "translation"), {"type": "done"}])
                self.assertEqual([e["kind"] for e in self.reported("translation")], ["subtitles"])
                self.assertEqual(set(uploaded), {"source", "subtitles"})

    def test_a_job_whose_only_translation_fails_fails_after_the_source_was_reported(self):
        for point in ("write", "gloss"):
            with self.subTest(fails=point):
                with self.assertRaisesRegex(RuntimeError, "no answer"):
                    self.produce(english=False, fails={point: RuntimeError("no answer")})
                self.assertEqual([e["type"] for e in self.reported("source", "skipped", "translation", "done")], ["source", "skipped"])
                self.assertEqual(set(self.uploaded), {"source"})

    def test_a_job_whose_translations_all_fail_fails_with_the_last_ones_error(self):
        with self.assertRaisesRegex(report.Refused, "too much") as caught:
            self.produce(english=True, translation=SIGNS, fails={"gloss": report.Refused("freeLimit", "too much")})
        self.assertEqual(caught.exception.code, "freeLimit")
        self.assertEqual([(e["kind"], e["code"]) for e in self.reported("skipped", "translation", "done")],
                         [("subtitles", "noDialogue"), ("gloss", "freeLimit")])

    def test_a_translation_that_cannot_be_reported_is_skipped(self):
        refused = lambda event: event["type"] == "translation" and event["kind"] == "subtitles"
        uploaded, _ = self.produce(english=True, undelivered=refused)
        self.assertEqual([(e["type"], e["kind"]) for e in self.reported("skipped", "translation")],
                         [("skipped", "subtitles"), ("translation", "gloss")])
        self.assertEqual(self.reported("skipped")[0]["error"], "RuntimeError: the subtitles could not be reported")

    def test_a_job_that_cannot_say_it_is_done_fails(self):
        with self.assertRaisesRegex(RuntimeError, "could not be reported"):
            self.produce(english=True, undelivered=lambda event: event["type"] == "done")

    def test_being_stopped_while_scoring_stops_the_job(self):
        class Cancelled(BaseException):  # like modal.exception.InputCancellation, on a timeout
            pass

        with self.assertRaises(Cancelled):
            self.produce(english=True, fails={"subtitles": Cancelled()})
        self.assertEqual(self.reported("skipped", "translation", "done"), [])
        # The gloss's scoring, under way, stops there: it doesn't go on to the end, paying.
        self.assertEqual(self.scoring, [("start", "subtitles"), ("start", "gloss")])
        self.assertEqual([kind for kind, *_ in self.spent if kind == "influence"], [])

    def test_a_job_without_a_kind_or_with_one_unknown_is_refused(self):
        for kind in (None, "translation", "addition", 5):
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "kind"):
                self.produce(english=True, kind=kind)
            self.assertEqual((self.input_fetches, self.spent), ([], []))

    def test_a_job_that_adds_to_a_source_it_is_not_given_is_refused(self):
        for kind in ("source", "gloss", "subtitles"):
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "no source to build on"):
                self.produce(english=True, kind=kind)
            self.assertEqual((self.input_fetches, self.spent), ([], []))

    def test_a_new_job_and_an_added_gloss_make_the_same_translation_from_the_same_source(self):
        """The lines of the recorded units: found 0.2 s late, 0.2 s late and 0.3 s early, so two are one unit."""
        fields = {"target": "de", "gloss_srt": lines("Guten Tag", "Vielen Dank", "Auf Wiedersehen")}
        new, _ = self.produce(english=False, offsets=[0.2, 0.2, -0.3], source=lines("Bonjour", "Merci beaucoup", "Au revoir"),
                              **fields)
        new = json.loads(json.dumps(new))
        self.assertEqual(new["source"]["shifts"], [0.2, 0.2, -0.3])
        added, _ = self.produce(english=False, kind="gloss", base="family-source", family=seal(new["source"], "12" * 32),
                                **fields)
        self.assertEqual(set(added), {"gloss"})  # the stored source isn't uploaded again
        self.assertEqual(added["gloss"], new["gloss"])
        self.assertEqual(len(added["gloss"]["units"]), 2)
        self.assertEqual([e["type"] for e in self.reported("source", "translation", "done")], ["translation", "done"])

    def test_an_added_gloss_given_subtitles_adds_both_as_a_new_job_does(self):
        new, _ = self.produce(english=True, target="de", trLanguage="es")
        stored = seal(json.loads(json.dumps(new["source"])), "12" * 32)
        added, _ = self.produce(english=True, kind="gloss", base="family-source", family=stored, target="de", trLanguage="es")
        self.assertEqual(set(added), {"subtitles", "gloss"})  # the stored source isn't uploaded again
        self.assertEqual([(e["kind"], e["language"]) for e in self.reported("translation")], [("subtitles", "es"), ("gloss", "de")])
        self.assertEqual((added["subtitles"]["texts"], added["gloss"]["texts"]), (["Hello there"], ["Good day"]))
        # A rerun whose subtitles were published makes only the gloss, and is done if that fails.
        rerun, events = self.produce(english=True, kind="gloss", base="family-source", family=stored, target="de",
                                     trLanguage="es", published=(stored, ["subtitles"]), fails={"write": RuntimeError("no answer")})
        self.assertEqual(([e["type"] for e in events], self.input_fetches), (["generated", "skipped", "done"], []))

    def test_a_rerun_makes_no_second_source(self):
        """Modal reruns a preempted job from the start: one whose source was published opens it, transcribes and aligns
        nothing, and makes the translation still missing from that source's words."""
        for native in (True, False):
            with self.subTest(native=native):
                lang = LANG if native else langs.get("fr")
                first, _ = self.produce(english=False, native=native, lang=lang)
                rerun, events = self.produce(english=False, native=native, lang=lang,
                                             published=(seal(first["source"], "12" * 32), []))
                self.assertEqual((self.asked, self.published_fetched, self.input_fetches), (1, 1, []))
                self.assertEqual([e["type"] for e in events], ["translation", "done"])  # no source, nothing generated
                self.assertEqual(rerun, {"gloss": first["gloss"]})
                self.assertEqual({kind for kind, *_ in self.spent}, {"gloss", "influence"})
                self.assertEqual([id for id, state, counts in self.stages if not (state == "active" and counts)],
                                 ["gloss", "gloss", "pair", "pair", "influence", "influence"])  # those it runs, progress aside

    def test_a_rerun_makes_only_the_translations_still_missing(self):
        first, _ = self.produce(english=True)
        sealed = seal(first["source"], "12" * 32)
        for published, missing in ((["subtitles"], ["gloss"]), (["gloss"], ["subtitles"]), ([], ["subtitles", "gloss"])):
            with self.subTest(published=published):
                rerun, _ = self.produce(english=True, published=(sealed, published))
                self.assertEqual([e["kind"] for e in self.reported("translation")], missing)
                self.assertEqual(rerun, {kind: first[kind] for kind in missing})
                self.assertEqual(self.reported("source", "generated"), [])
                self.assertEqual(self.input_fetches, ["english"] * ("subtitles" in missing))
        rerun, events = self.produce(english=True, published=(sealed, ["subtitles", "gloss"]))
        self.assertEqual((rerun, events, self.stages, self.spent, self.input_fetches), ({}, [{"type": "done"}], [], [], []))

    def test_a_rerun_whose_missing_translation_fails_is_done_by_the_one_its_job_published(self):
        """A job that published its source and a translation is done, whichever of its runs published them: the one a
        rerun still had to make is skipped. Its traceback goes to the container's log, but for a Refused."""
        first, _ = self.produce(english=True)
        sealed = seal(first["source"], "12" * 32)
        error = RuntimeError("no answer")
        # The subtitles published and the gloss not yet, which fails as it is written, or as it is scored.
        for point in ("write", "gloss"):
            with self.subTest(fails=point):
                rerun, events = self.produce(english=True, published=(sealed, ["subtitles"]), fails={point: error})
                self.assertEqual(events, [{"type": "skipped", "kind": "gloss", "language": "en",
                                           "error": "RuntimeError: no answer"}, {"type": "done"}])
                self.assertEqual((rerun, self.tracebacks), ({}, [(error, (), {})]))
        # Failed as it was scored: influence ran, for nothing published
        self.assertEqual(self.stages[-2:], [("influence", "active", {}), ("influence", "done", {"done": 0, "total": 0})])
        rerun, _ = self.produce(english=True, published=(sealed, ["subtitles"]), fails={"write": error})
        self.assertEqual(self.stages, [("gloss", "active", {})])  # none of the stages after it
        # The subtitles skipped and the gloss published by the first run: skipped again, as a rerun refuses them again.
        rerun, events = self.produce(english=True, translation=SIGNS, published=(sealed, ["gloss"]))
        self.assertEqual([(e["type"], e.get("kind"), e.get("code")) for e in events],
                         [("skipped", "subtitles", "noDialogue"), ("done", None, None)])
        self.assertEqual((rerun, self.tracebacks), ({}, []))

    def test_a_rerun_of_a_new_source_in_a_family_still_proves_its_key(self):
        family = self.family_source("12" * 32)
        first, _ = self.produce(english=False, kind="source", base="family-source", family=family)
        sealed = seal(first["source"], "12" * 32)
        self.base_fetched = 0
        rerun, events = self.produce(english=False, kind="source", base="family-source", family=family,
                                     published=(sealed, []))
        self.assertEqual((self.base_fetched, self.published_fetched, set(rerun)), (1, 1, {"gloss"}))
        self.assertEqual([e["type"] for e in events], ["translation", "done"])
        for unopened, family, published in (("family", self.family_source("34" * 32), sealed),
                                            ("published source", family, seal(first["source"], "34" * 32))):
            with self.subTest(unopened=unopened), self.assertRaisesRegex(report.Refused, "key") as caught:
                self.produce(english=False, kind="source", base="family-source", family=family, published=(published, []))
            self.assertEqual(caught.exception.code, "keyMismatch")
            self.assertEqual((self.input_fetches, self.spent, self.uploaded, self.events), ([], [], {}, []))

    def test_a_new_job_asks_what_it_published_after_its_checks_and_fails_without_an_answer(self):
        with self.assertRaisesRegex(ValueError, "version"):
            self.produce(english=True, format_version=4)
        self.assertEqual(self.asked, 0)
        with self.assertRaisesRegex(httpx.ConnectError, "no route"):  # never taken for "nothing published"
            self.produce(english=True, published=httpx.ConnectError("no route"))
        self.assertEqual((self.asked, self.input_fetches, self.spent, self.events), (1, [], [], []))

    def test_the_source_names_the_aligners_model(self):
        FRAMES = serve.ENGINES["align-subtitles"]  # how supplied subtitles' lines are framed, after the model
        self.assertTrue(FRAMES.endswith(" any-1"))
        self.assertEqual(serve.source_engine(LANG, False), {"align": f"omniasr-300m-v2 {FRAMES}"})
        self.assertEqual(serve.source_engine(langs.get("ja"), False), {"align": f"omniasr-300m-v2 {FRAMES}"})
        chunks = serve.ENGINES["align-chunks"]  # a transcript the aligner times (Cantonese's)
        self.assertTrue(chunks.startswith("chunks-3 ") and chunks.endswith(" any-1"))
        self.assertEqual(serve.align_engine(langs.get("yue"), "align-chunks"), f"omniasr-300m-v2 {chunks}")

    def test_only_llm_written_aids_name_the_readings_model(self):
        FRAMES = serve.ENGINES["align-subtitles"]
        # Korean's romanisation is langs/ko_roman.py's and Japanese's aids are its tokenizer's: no model wrote them
        self.assertEqual(serve.source_engine(langs.get("ko"), False), {"align": f"omniasr-300m-v2 {FRAMES}"})
        self.assertEqual(serve.source_engine(langs.get("ja"), False), {"align": f"omniasr-300m-v2 {FRAMES}"})
        self.assertTrue(serve.source_engine(langs.get("ru"), False)["align"].endswith(serve.ENGINES["readings"]))

    def test_a_job_that_transcribed_makes_a_transcript(self):
        self.produce(english=False, native=False, lang=langs.get("fr"))
        [made] = self.reported("source")
        self.assertEqual(made["kind"], "transcript")
        self.assertEqual(made["engine"], {
            "transcribe": f"{langs.MAI} {serve.ENGINES['transcribe']}", "align": serve.ENGINES["align-transcript"]})

    def test_a_source_with_reading_aids_says_what_wrote_them(self):
        self.produce(english=False, native=False, lang=langs.get("fa"), said="سلام")
        self.assertEqual(self.reported("source")[0]["engine"]["align"],
                         f"{serve.ENGINES['align-transcript']}; {gloss.MODEL} {serve.ENGINES['readings']}")

    def test_serve_can_be_loaded_without_the_pipelines_packages(self):
        # `modal deploy` loads serve.py with modal alone (web/scripts/deploy-release.ts).
        code = "import sys, learnsubs.serve as s; sys.exit(any(m in sys.modules for m in ('learnsubs.gloss', 'pysubs2')))"
        self.assertEqual(subprocess.run([sys.executable, "-c", code]).returncode, 0)

    def test_translations_take_their_own_languages(self):
        data, _ = self.produce(english=True, target="de", trLanguage="es")
        self.assertEqual(self.glossed, ["de"])
        self.assertEqual(self.scored, [("subtitles-es", "es", "Spanish"), ("gloss-de", "de", "German")])
        self.assertEqual([(t["kind"], t["language"], t["texts"]) for t in (data["subtitles"], data["gloss"])],
                         [("subtitles", "es", ["Hello there"]), ("gloss", "de", ["Good day"])])

    def test_gloss_into_the_spoken_language_and_unknown_subtitle_language(self):
        data, _ = self.produce(english=True, target="fr", trLanguage="und")
        self.assertEqual(self.glossed, ["fr"])
        self.assertEqual([(t["kind"], t["language"]) for t in (data["subtitles"], data["gloss"])],
                         [("subtitles", "und"), ("gloss", "fr")])

    def test_without_subtitles_is_gloss_only(self):
        data, events = self.produce(english=False, target="ja")
        self.assertEqual(set(data), {"source", "gloss"})
        self.assertEqual((data["gloss"]["kind"], data["gloss"]["language"]), ("gloss", "ja"))
        self.assertEqual(data["gloss"]["texts"], ["Good day"])
        self.assertEqual(self.reported("generated"), [{"type": "generated", "sides": ["gloss"]}])
        self.assertEqual([(e["kind"], e["language"]) for e in self.reported("translation")], [("gloss", "ja")])

    def speech(self, seconds=300):
        """Speech in 1-4 s bursts over `seconds` (5 minutes), (start, end) in ms, and the audio's activity for it."""
        rng, t, spans = np.random.default_rng(0), 800, []
        while t < seconds * 1000:
            d = int(rng.uniform(1000, 4000))
            spans.append((t, t + d))
            t += d + int(rng.uniform(500, 4000))
        return spans, sync.cue_mask(spans, round(seconds / sync.FRAME_S))

    def subtitles(self, spans, text, late=0):
        """An SRT of spans `late` ms late, without the lines that would come before the start."""
        stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        return "".join(f"{i}\n{stamp(s + late)} --> {stamp(e + late)}\n{text}\n\n"
                       for i, (s, e) in enumerate(spans, 1) if s + late >= 0)

    def moved(self):
        return [line for _, line, *_ in self.logs if " off the " in line]

    def cues_at_gloss(self, name):
        """The lines the gloss was written beside: the source rebuilt from its layer (src.srt), the translation
        subtitles as they will be paired (tr.srt)."""
        import pysubs2
        return [(e.start, e.end) for e in pysubs2.SSAFile.from_string(self.at_gloss[name][0].decode())]

    def cues_at_align(self):
        """The source subtitles' lines as alignment read them."""
        import pysubs2
        return [(e.start, e.end) for e in pysubs2.SSAFile.from_string(self.src_at_align.decode())]

    def pair(self, src_late, tr_late, gapless=False):
        """A job whose source has a cue per burst of speech and whose translation merges or drops every fourth: each
        `late` ms late. gapless: each translation line runs until the next one starts. Returns the spans of both."""
        spans, activity = self.speech()
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        if gapless:
            tr_spans = [(start, next_start) for (start, _), (next_start, _) in zip(tr_spans, tr_spans[1:])]
        self.produce(english=True, source=self.subtitles(spans, "Bonjour", late=src_late),
                     translation=self.subtitles(tr_spans, "Hello there", late=tr_late), activity=activity)
        return spans, tr_spans

    def test_subtitles_of_one_release_far_off_the_audio_are_both_moved_onto_it_before_anything_reads_them(self):
        spans, tr_spans = self.pair(35_200, 35_200)
        src_line, tr_line = self.moved()
        self.assertRegex(src_line, r"^src: subtitles off the audio \(\+35\.2 s\), moved \(confidence \d+\.\d\)$")
        self.assertRegex(tr_line, r"^tr: subtitles off the source \(\+35\.2 s\), moved \(confidence \d+\.\d\)$")
        self.assertEqual((self.cues_at_gloss("src.srt"), self.cues_at_gloss("tr.srt")), (spans, tr_spans))
        self.assertEqual(self.at_gloss["src.srt"][0], self.src_at_align)

    def test_a_late_source_is_moved_and_a_translation_on_the_audio_left_alone(self):
        spans, _ = self.pair(35_200, 0)
        [line] = self.moved()
        self.assertRegex(line, r"^src: subtitles off the audio \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("src.srt"), spans)
        self.assertEqual(self.at_gloss["tr.srt"], self.written["tr.srt"])  # bytes and mtime

    def test_a_late_translation_is_moved_onto_its_source(self):
        _, tr_spans = self.pair(0, 35_200)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"][0], self.written["src.srt"][0])  # the source's lines, as they came

    def test_a_late_translation_is_found_by_its_line_starts_against_the_sources(self):
        """Lines that run into each other leave no on/off pattern to compare, on the audio or on the source's cues."""
        _, tr_spans = self.pair(0, 35_200, gapless=True)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"][0], self.written["src.srt"][0])  # the source's lines, as they came

    def test_synced_subtitles_reach_the_stages_untouched(self):
        spans, _ = self.pair(0, 0)
        self.assertEqual(self.moved(), [])
        self.assertEqual(self.src_at_align, self.written["src.srt"][0])
        # The translations are made beside the source rebuilt from its layer: the same lines.
        self.assertEqual(self.cues_at_gloss("src.srt"), spans)
        self.assertEqual(self.at_gloss["tr.srt"], self.written["tr.srt"])  # bytes and mtime

    def test_a_transcribed_source_is_given_its_translation_moved_onto_the_audio(self):
        spans, activity = self.speech()
        self.produce(english=True, native=False, lang=langs.get("fr"),
                     translation=self.subtitles(spans, "Hello there", late=-20_000), activity=activity)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the audio \(-20\.0 s\), moved")
        self.assertEqual(self.hints, [span for span in spans if span[0] >= 20_000])  # as transcription read them

    def test_a_transcribed_jobs_translation_off_the_audio_is_paired_where_its_speech_is(self):
        """The transcript has a line for each burst of speech, where it is, and the translation is 20 s early: put on
        the source's timeline, which is the audio's, it is on its speech."""
        spans, activity = self.speech()
        uploaded, _ = self.produce(english=True, native=False, lang=langs.get("fr"), duration="300", heard=spans,
                                   translation=self.subtitles(spans, "Hello there", late=-20_000), activity=activity)
        self.assertEqual(len(uploaded["source"]["cues"]), len(spans))
        self.assertEqual(self.cues_at_gloss("tr.srt"), [span for span in spans if span[0] >= 20_000])
        self.assertEqual((self.reported("skipped"), set(uploaded)), ([], {"source", "subtitles", "gloss"}))

    def assertCuesNear(self, got, want, tol_ms=100):
        """The same number of cues, each within tol_ms of where it should be."""
        self.assertEqual(len(got), len(want))
        off = [(g, w) for g, w in zip(got, want) if max(abs(a - b) for a, b in zip(g, w)) > tol_ms]
        self.assertEqual(off, [])

    FPS_CUT = {"rate": 25 / sync.FILM, "late": 12_000, "step": (600_000, 8_000)}  # 25 fps, 8 s more from 10:00

    def test_a_release_at_another_frame_rate_and_cut_is_mapped_back_on_both_sides(self):
        """Both sides made for a 25 fps release (4% slower), 12 s late, with 8 s more from 10:00 of the audio: the
        source is mapped onto the audio and its translation onto the source, each in two parts."""
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]  # merged or dropped lines
        self.produce(english=True, source=self.subtitles(released(spans, **self.FPS_CUT), "Bonjour"),
                     translation=self.subtitles(released(tr_spans, **self.FPS_CUT), "Hello there"), activity=activity,
                     truth=spans)
        src_line, tr_line = self.moved()
        parts = r"in 2 parts \(x25/23\.976 \+12\.0 s to 10:00, x25/23\.976 \+20\.3 s after\), moved$"
        self.assertRegex(src_line, r"^src: subtitles off the audio " + parts)
        self.assertRegex(tr_line, r"^tr: subtitles off the source " + parts)
        self.assertCuesNear(self.cues_at_gloss("src.srt"), spans)
        self.assertCuesNear(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"][0], self.src_at_align)

    def test_a_release_at_another_frame_rate_is_one_part_with_its_rate(self):
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        release = {"rate": 25 / sync.FILM, "late": 12_000}
        self.produce(english=True, source=self.subtitles(released(spans, **release), "Bonjour"),
                     translation=self.subtitles(released(tr_spans, **release), "Hello there"), activity=activity)
        src_line, tr_line = self.moved()
        self.assertRegex(src_line, r"^src: subtitles off the audio \(x25/23\.976, \+12\.0 s\), moved \(confidence \d+\.\d\)$")
        self.assertRegex(tr_line, r"^tr: subtitles off the source \(x25/23\.976, \+12\.0 s\), moved \(confidence \d+\.\d\)$")
        self.assertCuesNear(self.cues_at_gloss("src.srt"), spans)
        self.assertCuesNear(self.cues_at_gloss("tr.srt"), tr_spans)

    def test_a_translation_on_the_audio_stays_when_its_source_is_mapped_back(self):
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        self.produce(english=True, source=self.subtitles(released(spans, **self.FPS_CUT), "Bonjour"),
                     translation=self.subtitles(tr_spans, "Hello there"), activity=activity, truth=spans)
        [line] = self.moved()
        self.assertRegex(line, r"^src: subtitles off the audio in 2 parts")
        self.assertCuesNear(self.cues_at_gloss("src.srt"), spans)
        self.assertEqual(self.at_gloss["tr.srt"], self.written["tr.srt"])  # bytes and mtime

    def test_a_translation_of_another_cut_is_mapped_onto_its_source_in_two_parts(self):
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        self.produce(english=True, source=self.subtitles(spans, "Bonjour"), activity=activity, truth=spans,
                     translation=self.subtitles(released(tr_spans, step=(600_000, 8_000)), "Hello there"))
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source in 2 parts \(\+0\.0 s to 10:00, \+8\.0 s after\), moved$")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"][0], self.written["src.srt"][0])  # the source's lines, as they came

    def test_lines_of_a_stretch_the_audio_lacks_are_dropped_and_counted(self):
        """The source's release has 90 s more from 10:00, with lines of its own there (a promo)."""
        spans, activity = self.speech(1200)
        rng = np.random.default_rng(5)
        promo = [(t, t + int(rng.uniform(1000, 3000))) for t in np.sort(rng.integers(601_000, 686_000, 20)).tolist()]
        source = sorted(released(spans, step=(600_000, 90_000)) + promo)
        self.produce(english=True, source=self.subtitles(source, "Bonjour"), activity=activity, truth=spans,
                     translation=self.subtitles(spans, "Hello there"))
        src_line = self.moved()[0]
        got = self.cues_at_align()
        dropped = len(source) - len(got)
        self.assertGreater(dropped, 0)
        self.assertRegex(src_line, r"^src: subtitles off the audio in 2 parts \(\+0\.0 s to \d+:\d\d, \+90\.0 s after; "
                                   rf"{dropped} lines dropped\), moved$")
        self.assertLessEqual(set(spans), set(got))  # every real line, where it was said

    def test_a_translation_too_loose_for_the_audio_is_moved_by_its_corrected_source(self):
        """Both sides of one release, 35.2 s late. The translation has a line for every two of the source's, each
        running into the next and starting up to 0.3 s off the speech: on the audio no clear peak (by its cues or its
        line starts), and none on the source as it came in either (the two are in step). Only the source, once moved,
        places it."""
        spans, activity = self.speech()
        rng = np.random.default_rng(1)
        starts = [start + int(rng.integers(-300, 301)) for start, _ in spans[::2]]
        tr_spans = [(start, next_start) for start, next_start in zip(starts, starts[1:])]
        late = [(start + 35_200, end + 35_200) for start, end in tr_spans]
        for onsets in (False, True):
            self.assertLess(sync.coarse_offset(activity, (sync.onset_mask if onsets else sync.cue_mask)(late, 3000))[1],
                            sync.MIN_Z)
            self.assertIsNone(sync.time_map(activity, late, onsets=onsets))
        self.assertIsNone(sync.time_map(sync.onset_mask(released(spans, late=35_200), 3000), late, onsets=True))
        self.produce(english=True, source=self.subtitles(spans, "Bonjour", late=35_200),
                     translation=self.subtitles(tr_spans, "Hello there", late=35_200), activity=activity)
        src_line, tr_line = self.moved()
        self.assertRegex(tr_line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)

    def test_the_song_windows_of_a_moved_side_are_mapped_with_it(self):
        """A transcribed job: the translation, 35.2 s late with 8 s more from 10:00, has an OP's lyrics in four songs.
        The first is all before the audio starts, the second straddles its start, the fourth its cut: each part of it
        goes as the lines either side of the cut do."""
        import pysubs2
        spans, activity = self.speech(1200)
        release = {"late": 35_200, "step": (600_000, 8_000)}
        lines = released(spans, **release)
        subs = pysubs2.SSAFile()
        subs.styles["OP"] = pysubs2.SSAStyle()
        for start, end in lines:
            subs.append(pysubs2.SSAEvent(start=start, end=end, text="Hello there"))
        songs = [(5_000, 25_000), (30_000, 50_000), (435_200, 465_200), (630_000, 660_000), (943_200, 993_200)]
        for first, last in songs:
            for t in range(first, last, 5_000):
                subs.append(pysubs2.SSAEvent(start=t, end=t + 5_000, style="OP", text="la la"))
        ass = subs.to_string("ass")  # in hundredths of a second
        cut = next(e.start for e in pysubs2.SSAFile.from_string(ass) if e.style != "OP" and e.start >= 643_200)
        # every window taken for the film's closing song, so left untranscribed, as all were before: the mapping is
        # what is left out (a window elsewhere is transcribed: transcribe.closing_songs)
        from learnsubs import transcribe
        with patch.object(transcribe, "CLOSING_S", 1e9):
            self.produce(english=True, native=False, lang=langs.get("fr"), translation=ass, activity=activity)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the audio in 2 parts \(\+35\.2 s to 10:00, \+43\.2 s after\), moved$")
        self.assertEqual(self.sung, [(0.0, 14.8), (400.0, 430.0), ((630_000 - 35_200) / 1000, (cut - 35_200) / 1000),
                                     ((cut - 43_200) / 1000, (660_000 - 43_200) / 1000), (900.0, 950.0)])

    def test_the_gate_passes_a_stepped_job_mapped_back_and_fails_one_that_doesnt_fit(self):
        spans, activity = self.speech(1200)
        stepped = self.subtitles(released(spans, **self.FPS_CUT), "Bonjour")
        self.produce(english=True, source=stepped, activity=activity, truth=spans,
                     translation=self.subtitles(spans, "Hello there"))  # on the audio, as the source is once mapped back
        self.assertEqual(len(self.moved()), 1)
        self.assertEqual(len(self.scored), 2)  # paired and scored: the gate let it through
        with self.subTest("the same job left where it was"), patch.object(sync, "sync_srt", return_value=None), \
                self.assertRaisesRegex(ValueError, "these subtitles don't match the audio"):
            self.produce(english=True, source=stepped, activity=activity, truth=spans)
        rng = np.random.default_rng(9)
        unrelated = sorted({(t, t + int(rng.uniform(1000, 4000))) for t in rng.integers(0, 1_190_000, len(spans)).tolist()})
        with self.subTest("another episode's"), self.assertRaisesRegex(ValueError, "these subtitles don't match the audio"):
            self.produce(english=True, source=self.subtitles(unrelated, "Bonjour"), activity=activity, truth=spans)
        self.assertEqual(self.moved(), [])
        self.assertEqual(self.scored, [])

    def test_subtitles_that_dont_match_the_audio_fail_before_influence_is_paid_for(self):
        with self.assertRaisesRegex(report.Refused, "these subtitles don't match the audio: only 18% of their lines fit") as caught:
            self.produce(english=True, offset_stats={"cues_used": 138, "within_0.3s": 0.18}, score=0.22)
        self.assertEqual(caught.exception.code, "subsMismatch")
        self.assertEqual(self.scored, [])
        self.assertNotIn("influence", [kind for kind, *_ in self.spent])
        self.produce(english=True, offset_stats={"cues_used": 138, "within_0.3s": 0.38}, score=0.52)  # an English dub

    def test_bad_languages_are_rejected_before_work(self):
        for languages in ({"target": "xx"}, {"target": "und"}, {"target": "EN"}, {"trLanguage": "xx"}):
            with self.subTest(**languages), self.assertRaises(ValueError):
                self.produce(english=True, **languages)
            self.assertEqual(self.aligned, 0)

    def signs_logged(self):
        """The log's warnings that signs were left out."""
        return [text for _, text, *kind in self.logs if kind == ["warn"] and "signs" in text]

    def test_signs_from_the_file_and_source_go_on_the_source_layer(self):
        """Signs read from the source subtitles' file go where its lines go; those of a track of the film, on the
        audio's timeline, stay where they are. Neither goes on a translation."""
        signs = {"ja": {"from": "src_subs",
                        "signs": [[10_000, 12_000, "駅"], [40_000, 42_000, "駅"], [100_000, 101_500, "看板"]]},
                 "fr": {"from": "audio", "signs": [[5_000, 6_000, "Gare"]]}}
        uploaded, _ = self.produce(english=True, signs=signs)
        self.assertEqual(uploaded["source"]["signs"], {language: entry["signs"] for language, entry in signs.items()})
        self.assertEqual((uploaded["subtitles"].get("signs"), uploaded["gloss"].get("signs")), (None, None))
        self.assertEqual(self.signs_limit, 2 * 2 ** 20)
        spans, activity = self.speech()
        uploaded, _ = self.produce(english=True, source=self.subtitles(spans, "Bonjour", late=35_200), activity=activity,
                                   translation=self.subtitles(spans, "Hello there", late=35_200), signs=signs)
        self.assertRegex(self.moved()[0], r"^src: subtitles off the audio \(\+35\.2 s\), moved")
        # The first sign is all but 0.8 s before the audio starts: dropped, as such a line is.
        self.assertEqual(uploaded["source"]["signs"], {"ja": [[4_800, 6_800, "駅"], [64_800, 66_300, "看板"]],
                                                       "fr": [[5_000, 6_000, "Gare"]]})
        self.assertEqual((uploaded["subtitles"].get("signs"), uploaded["gloss"].get("signs")), (None, None))
        self.assertEqual(self.signs_logged(), [])

    def test_supplied_translation_signs_go_on_its_layer(self):
        """Put on the source's timeline as the translation's lines are in step 2, also when step 1 moved them onto the
        audio as evidence for a transcription."""
        spans, activity = self.speech()
        signs = {"en": {"from": "tr_subs", "signs": [[40_000, 42_000, "Station"], [100_000, 101_500, "Bakery"]]}}
        uploaded, _ = self.produce(english=True, source=self.subtitles(spans, "Bonjour"), activity=activity,
                                   translation=self.subtitles(spans, "Hello there", late=35_200), signs=signs)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(uploaded["subtitles"]["signs"], {"en": [[4_800, 6_800, "Station"], [64_800, 66_300, "Bakery"]]})
        self.assertEqual((uploaded["source"].get("signs"), uploaded["gloss"].get("signs")), (None, None))
        uploaded, _ = self.produce(english=True, native=False, lang=langs.get("fr"), duration="300", heard=spans,
                                   translation=self.subtitles(spans, "Hello there", late=-20_000), activity=activity,
                                   signs=signs)
        self.assertEqual(len(self.moved()), 2)  # onto the audio in step 1, onto the source in step 2
        self.assertEqual(uploaded["subtitles"]["signs"], {"en": [[60_000, 62_000, "Station"], [120_000, 121_500, "Bakery"]]})
        self.assertEqual((uploaded["source"].get("signs"), uploaded["gloss"].get("signs")), (None, None))
        self.assertEqual(self.signs_logged(), [])

    def test_an_unreadable_language_s_signs_are_left_out_the_others_kept(self):
        fr = {"fr": {"from": "audio", "signs": [[5_000, 6_000, "Gare"]]}}
        for bad, named in (({"en": {"from": "tr_subs", "signs": [[2_000, 1_000, "Back"]]}}, "en "),
                           ({"en": {"from": "elsewhere", "signs": []}}, "en "),
                           ({"en": {"from": "tr_subs", "signs": [[1_000, 2_000, "\ud800"]]}}, "en "),
                           ({"x" * 10_000: {"from": "audio", "signs": []}}, ".*'xxxxx")):
            with self.subTest(bad=str(bad)[:40]):
                uploaded, _ = self.produce(english=True, signs={**bad, **fr})
                self.assertEqual(uploaded["source"]["signs"], {"fr": [[5_000, 6_000, "Gare"]]})
                self.assertEqual((uploaded["subtitles"].get("signs"), uploaded["gloss"].get("signs")), (None, None))
                [warning] = self.signs_logged()  # once, though both steps read them
                self.assertRegex(warning, "^signs left out: " + named)
                self.assertLessEqual(len(warning), 250)

    def test_unreadable_signs_leave_the_job_whole(self):
        for signs in ("not json", [], RuntimeError("the signs could not be fetched")):
            with self.subTest(signs=str(signs)[:40]):
                uploaded, _ = self.produce(english=True, signs=signs)
                self.assertEqual(set(uploaded), {"source", "subtitles", "gloss"})
                self.assertEqual([layer.get("signs") for layer in uploaded.values()], [None] * 3)
                [warning] = self.signs_logged()  # once, though both steps read them
                self.assertRegex(warning, "^signs left out: ")
                self.assertLessEqual(len(warning), 250)

    def test_an_addition_takes_only_its_own_subtitles_signs(self):
        first, _ = self.produce(english=False)
        stored = seal(json.loads(json.dumps(first["source"])), "12" * 32)
        signs = {"en": {"from": "tr_subs", "signs": [[1_000, 2_000, "Station"]]},
                 "fr": {"from": "audio", "signs": [[1_000, 2_000, "Gare"]]}}
        uploaded, _ = self.produce(english=True, kind="subtitles", base="family-source", family=stored, signs=signs)
        self.assertEqual(set(uploaded), {"subtitles"})
        self.assertEqual(uploaded["subtitles"]["signs"], {"en": [[1_000, 2_000, "Station"]]})
        [warning] = self.signs_logged()
        self.assertRegex(warning, "^signs left out: .*fr.*audio")
        # An added gloss gets none.
        uploaded, _ = self.produce(english=False, kind="gloss", base="family-source", family=stored, signs=signs)
        self.assertEqual((uploaded["gloss"].get("signs"), self.input_fetches, self.signs_logged()), (None, [], []))

    def test_a_resumed_job_keeps_the_translation_signs(self):
        """Step 1 doesn't run again: step 2 fetches the signs itself."""
        signs = {"en": {"from": "tr_subs", "signs": [[1_000, 2_000, "Station"]]},
                 "fr": {"from": "audio", "signs": [[1_000, 2_000, "Gare"]]}}
        first, _ = self.produce(english=True, signs=signs)
        self.assertEqual((first["source"]["signs"], first["subtitles"]["signs"]),
                         ({"fr": [[1_000, 2_000, "Gare"]]}, {"en": [[1_000, 2_000, "Station"]]}))
        sealed = seal(json.loads(json.dumps(first["source"])), "12" * 32)
        for published in ([], ["gloss"]):
            with self.subTest(published=published):
                rerun, _ = self.produce(english=True, published=(sealed, published), signs=signs)
                self.assertEqual(rerun["subtitles"], first["subtitles"])
                self.assertEqual((self.input_fetches, self.signs_logged()), (["english", "signs"], []))
        rerun, _ = self.produce(english=True, published=(sealed, ["subtitles"]), signs=signs)
        self.assertEqual((set(rerun), self.input_fetches), ({"gloss"}, []))  # a gloss needs no signs

    def test_no_signs_input_changes_nothing(self):
        today, _ = self.produce(english=True)
        self.assertEqual([layer.get("signs") for layer in today.values()], [None] * 3)
        self.assertNotIn("signs", self.input_fetches)
        # Signs that come to none on every layer: the same layers.
        none_kept, _ = self.produce(english=True, signs={"en": {"from": "tr_subs", "signs": []},
                                                         "fr": {"from": "audio", "signs": []}})
        self.assertEqual(json.dumps(none_kept, sort_keys=True), json.dumps(today, sort_keys=True))


class MovedSubtitlesTest(unittest.TestCase):
    """What a job does with a time map besides the file sync.sync_srt rewrites: its song windows, its log line."""
    INF = float("inf")

    def cut(self):
        """A translation 35.2 s late whose release has 8 s more from 10:00 of the audio (its subtitle time 10:35.2)."""
        return sync.TimeMap([sync.Segment(-self.INF, 643_200, 1.0, 35_200), sync.Segment(643_200, self.INF, 1.0, 43_200)])

    def test_a_window_across_a_cut_takes_the_union_of_its_parts(self):
        """Each part as a cue starting there goes: the part before the cut by the earlier lag, the part after by the
        later. With 8 s more in the subtitles there, the two overlap: together they are the song on the audio."""
        got = ingest.moved_windows(self.cut(), [[630_000, 660_000]])
        self.assertEqual(got, [[594_800, 608_000], [600_000, 616_800]])
        self.assertEqual((min(a for a, _ in got), max(b for _, b in got)), (594_800, 616_800))

    def test_a_window_ending_at_or_before_the_audio_starts_is_removed_and_one_straddling_it_clamped(self):
        m = self.cut()
        self.assertEqual(ingest.moved_windows(m, [[5_000, 25_000], [20_000, 35_200], [30_000, 50_000]]), [[0, 14_800]])
        self.assertEqual(ingest.moved_windows(m, []), [])

    def test_documented_limit_a_window_inside_an_inserted_stretch_is_mapped_onto_real_audio(self):
        """KNOWN LIMIT. The subtitles' release has 90 s more from 10:00 (an insert song, its lyrics taken out as a song
        window). time_map's segments cover all subtitle time, one cut between two cues, so nothing marks the inserted
        stretch: the window goes by the segment holding it, like any other, and lands on 86 s of real audio (44 s of speech
        in it here), which a transcribed job then leaves untranscribed (as promo lines in such a stretch can survive)."""
        spans, activity = PipelineTranslationsTest.speech(self, 1200)
        m = sync.time_map(activity, released(spans, step=(600_000, 90_000)))
        self.assertEqual([s.lag_ms for s in m.segments], [0.0, 90_000.0])
        segment = m.segment(602_000)
        got = ingest.moved_windows(m, [[602_000, 688_000]])
        self.assertEqual(got, [[round(segment.to_audio(602_000)), round(segment.to_audio(688_000))]])  # not removed
        self.assertTrue(any(a < end and start < b for start, end in spans for a, b in got))  # on real speech

    def test_defensive_a_window_in_no_segment_is_removed(self):
        """Defensive only: time_map never leaves subtitle time outside its segments, but a TimeMap may, and apply drops
        a cue starting there; a window's part there goes the same way."""
        m = sync.TimeMap([sync.Segment(-self.INF, 700_000, 1.0, 0), sync.Segment(800_000, self.INF, 1.0, -10_000)])
        self.assertEqual(ingest.moved_windows(m, [[720_000, 780_000], [690_000, 810_000]]),
                         [[690_000, 700_000], [810_000, 820_000]])

    def written(self, name, spans):
        path = self.d / name
        path.write_text(PipelineTranslationsTest.subtitles(self, spans, "Line"), encoding="utf-8")
        return path

    def lines_of(self, path):
        import pysubs2
        return [(e.start, e.end) for e in pysubs2.load(str(path))]

    def test_sync_translation_returns_the_map_it_moved_the_translation_by(self):
        """The signs that came with a translation go by it (job.py)."""
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        spans, _ = PipelineTranslationsTest.speech(self)
        late = released(spans, late=35_200)
        src, tr = self.written("src.srt", spans), self.written("tr.srt", late)
        with patch("sys.stdout"):
            m = ingest.sync_translation(tr, src)
        self.assertIsInstance(m, sync.TimeMap)
        self.assertEqual(self.lines_of(tr), [m.apply(*span) for span in late])
        self.assertEqual(m.apply(*late[3]), spans[3])

    def test_sync_translation_returns_none_when_it_moves_nothing(self):
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        spans, _ = PipelineTranslationsTest.speech(self)
        src = self.written("src.srt", spans)
        few = self.written("few.srt", released(spans[:ingest.ENOUGH_LINES - 1], late=35_200))
        self.assertIsNone(ingest.sync_translation(few, src))
        self.assertIsNone(ingest.sync_translation(self.written("tr.srt", spans), src))  # already on the source

    def test_coarse_sync_returns_the_map_of_each_side_it_moved(self):
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        spans, activity = PipelineTranslationsTest.speech(self)
        self.written("src.srt", spans)
        tr = self.written("tr.srt", late := released(spans, late=35_200))
        sides = {"src": [], "tr": [[40_000, 50_000]]}
        with patch.object(sync, "activity", return_value=activity), patch("sys.stdout"):
            maps = ingest.coarse_sync(self.d, sides)
        self.assertEqual(list(maps), ["tr"])
        self.assertEqual(self.lines_of(tr), [maps["tr"].apply(*span) for span in late])
        self.assertEqual(sides, {"src": [], "tr": ingest.moved_windows(maps["tr"], [[40_000, 50_000]])})
        self.assertEqual(sides["tr"], [[4_800, 14_800]])

    def moved(self, segments, dropped=0, z=7.63):
        return {"segments": segments, "dropped": dropped, "z": z, "lag": 0.0, "rate": segments[0][2] if segments else 1.0}

    def test_the_log_line(self):
        inf, film = self.INF, 25 / sync.FILM
        cases = [
            (self.moved([(-inf, inf, 1.0, 35.2)]), "audio", "subtitles off the audio (+35.2 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1.0, -20.0)], dropped=1), "source",
             "subtitles off the source (-20.0 s; 1 line dropped), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, film, 12.0 / film)]), "audio",
             "subtitles off the audio (x25/23.976, +12.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1.0058, -0.01)]), "audio",  # a drift: no standard ratio
             "subtitles off the audio (x1.0058, +0.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1 + 0.1 / 60, 3.0)]), "audio",  # 0.1 s/min: small, but a real drift
             "subtitles off the audio (x1.0017, +3.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1.0007, 0.0)]), "audio",  # just past the 0.05% a rate is shown from
             "subtitles off the audio (x1.0007, +0.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, 693.0, 0.9998, 0.0), (693.0, inf, 1.0003, 8.0)]), "audio",  # fitted slopes of noise
             "subtitles off the audio in 2 parts (+0.0 s to 11:25, +8.0 s after), moved"),
            (self.moved([(-inf, 600.0, film * 1.00004, 11.5), (600.0, inf, film * 0.99997, 19.5)]), "audio",
             "subtitles off the audio in 2 parts (x25/23.976 +12.0 s to 9:16, x25/23.976 +20.3 s after), moved"),
            (self.moved([]), "audio", "subtitles off the audio, moved (confidence 7.6)"),
            (self.moved([(-inf, 770.1, 1.0, 0.1), (770.1, inf, 1.0, 90.1)], dropped=3), "source",
             "subtitles off the source in 2 parts (+0.1 s to 11:20, +90.1 s after; 3 lines dropped), moved"),
            (self.moved([(-inf, 3600.0, 1.0, 0.0), (3600.0, 4000.0, 1.0, -90.0), (4000.0, inf, 1.0, 8.0)]), "audio",
             "subtitles off the audio in 3 parts (+0.0 s to 1:00:00, -90.0 s to 1:06:32, +8.0 s after), moved"),
        ]
        for moved, reference, line in cases:
            with self.subTest(line):
                self.assertEqual(ingest.moved_note(moved, reference), line)


class AlignmentGateTest(unittest.TestCase):
    def result(self, cues_used, within, score, cues=138):
        return {"offset_stats": {"cues_used": cues_used, "median": 0.1, "within_0.3s": within},
                "cues": [{"words": [{"score": score}, {"score": None}]} for _ in range(cues)]}

    def test_subtitles_for_another_cut_fail(self):
        with self.assertRaisesRegex(ValueError, r"^these subtitles don't match the audio: only 18% of their lines fit "
                                                r"their speech and its words were recognised with 0\.22 confidence; "
                                                r"they may be for another cut or episode$"):
            job.check_alignment(self.result(138, 0.18, 0.22))

    def test_check_alignment_refuses_low_fit_and_low_confidence(self):
        # Both floors missed: refused. Either one met: not (at most the local-fit warning).
        enough = ingest.ENOUGH_LINES
        with self.assertRaises(report.Refused) as caught:
            job.check_alignment(self.result(enough, 0.2, 0.45))
        self.assertEqual(caught.exception.code, "subsMismatch")
        job.check_alignment(self.result(enough, 0.2, 0.47))
        job.check_alignment(self.result(enough, 0.3, 0.45))
        self.assertLess(0.2, job.MIN_FIT)
        self.assertLess(0.45, job.MIN_CONFIDENCE)

    def test_loosely_matching_subtitles_pass(self):
        for within, score in ((0.38, 0.52),  # an English dub against subtitles translated from the original
                              (0.32, 0.242),  # a dub slice whose subtitles mismatch: the AND keeps it
                              (0.18, 0.47), (0.25, 0.22), (0.66, 0.57), (0.72, 0.62)):
            with self.subTest(within=within, score=score):
                job.check_alignment(self.result(138, within, score))

    def test_too_few_cues_to_tell_pass(self):
        job.check_alignment(self.result(10, 0.18, 0.22, cues=10))
        self.assertIsNone(job.check_alignment(self.result(19, 0.0, 0.0)))

    def guarded(self, cues_used, within, score, lines, before_cue, unwritten=0, least=None):
        result = self.result(cues_used, within, score)
        if least is not None:
            result["offset_stats"]["within_0.3s_least"] = least
        result["cues"] = [{"words": [{"score": 0.05}] * unwritten + [{"score": score}] * (100 - unwritten)}]
        return {**result, "guard": {"lines": lines, "before_cue": before_cue, "moved": []}}

    def test_words_the_model_did_not_write_are_no_warning(self):
        # Subtitles that fit: Chainsmoker Cat S01E01 (41% of its words scored under 0.1: the model writes nothing
        # for cat-speech) and Ghost in the Shell S01E01 (36%). Words under 0.01 were as near the transcriber's times
        # as words over 0.9.
        from learnsubs.ctc import engine
        self.assertEqual(job.UNWRITTEN, engine.HEARD)
        self.assertIsNone(job.check_alignment(self.guarded(204, 0.86, 0.64, 279, 15, unwritten=41)))
        self.assertIsNone(job.check_alignment(self.guarded(201, 0.94, 0.69, 289, 9, unwritten=36)))

    def test_subtitles_that_fit_noisy_audio_are_no_warning(self):
        # Underground Mossad E01 (Kan, Hebrew: a music bed, crowds; confidence 0.39): 88 of 242 lines first found before
        # their cue, and the transcript has them within a second of where they were found; at worst 22 of 40 lines in
        # a row fit as their neighbours do. Sebasi (Korean): 108 of 464 before their cue, 36 of 40 at worst.
        self.assertIsNone(job.check_alignment(self.guarded(232, 0.77, 0.39, 242, 88, least=0.55)))
        self.assertIsNone(job.check_alignment(self.guarded(460, 0.97, 0.795, 464, 108, least=0.9)))

    def test_a_stretch_for_another_cut_is_a_warning_not_a_failure(self):
        # Ghost in the Shell S01E01's subtitles with their last quarter put 5 s late (another cut, past what the shifts
        # follow): 45 of 263 lines first found before their cue, about as many as in noisy subtitles that fit, but at
        # worst 8 of 40 lines in a row fit as their neighbours do.
        self.assertEqual(job.check_alignment(self.guarded(200, 0.77, 0.505, 263, 45, least=0.2)),
                         "in one stretch of the subtitles only 20% of 40 lines in a row fit their speech where the lines "
                         "around them do (half or more in subtitles that fit): parts of them may be for another cut")
        # the same file with its second half 5 s late
        self.assertIsNotNone(job.check_alignment(self.guarded(200, 0.58, 0.37, 263, 88, least=0.1)))
        # and with its second half 3 s late, which the shifts follow: 11 lines before their cue, 35 of 40 at worst
        self.assertIsNone(job.check_alignment(self.guarded(200, 0.96, 0.61, 263, 11, least=0.875)))
        self.assertIsNone(job.check_alignment(self.guarded(15, 0.9, 0.5, 15, 9, least=0.1)))  # too few lines to tell
        self.assertIsNone(job.check_alignment(self.result(201, 0.57, 0.29)))  # an aligned source that doesn't say

    def test_many_lines_found_before_their_own_cue_are_a_warning_not_a_failure(self):
        # Ghost in the Shell S01E01's subtitles with their second half put 4 s late: the shifts follow it as far as
        # they look (3 s) and agree with each other, but 127 of 263 lines were first found before their cue.
        self.assertEqual(job.check_alignment(self.guarded(200, 0.94, 0.573, 263, 127, least=0.875)),
                         "48% of the subtitles' lines were first found before their own time in the file (at most about "
                         "a third in subtitles that fit): parts of them may be for another cut")

    def test_subtitles_for_other_speech_fail_whatever_else_they_say(self):
        # the same subtitles 5 minutes late: fit 0.15, confidence 0.017, 139 of 289 lines before their cue
        with self.assertRaisesRegex(ValueError, "these subtitles don't match the audio"):
            job.check_alignment(self.guarded(201, 0.15, 0.017, 289, 139))

    def test_without_offsets_or_scores_it_passes(self):
        job.check_alignment({"offset_stats": {"cues_used": 0}, "cues": [{"words": [{"score": 0.1}]}] * 30})
        job.check_alignment({"cues": [{"words": [{"score": 0.1}]}] * 30})
        job.check_alignment({"offset_stats": {"cues_used": 138, "within_0.3s": 0.1},
                               "cues": [{"words": [{"score": None}, {"surface": "x"}]}] * 30})


class LimitsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = Path(self.tmp.name)

    def test_a_download_stops_at_its_limit(self):
        import httpx
        client = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"x" * 2000)))
        with patch("httpx.stream", client.stream):
            job.fetch("https://files.test/a", self.d / "a", 2000)
            self.assertEqual((self.d / "a").stat().st_size, 2000)
            with self.assertRaisesRegex(ValueError, "larger than"):
                job.fetch("https://files.test/a", self.d / "b", 1999)

    def lines(self, name, n, text="hello"):
        (self.d / name).write_text("".join(f"{i + 1}\n00:00:01,000 --> 00:00:02,000\n{text}\n\n" for i in range(n)))
        return self.d / name

    def test_a_free_job_has_a_limit_on_lines_and_a_paid_one_doesnt(self):
        srt = self.lines("tr.srt", 3)
        with patch.object(job, "FREE_MAX_CUES", 2):
            job.check_chars("translation", srt, None)
            with self.assertRaisesRegex(report.Refused, "free job") as caught:
                job.check_chars("translation", srt, None, free=True)
            self.assertEqual(caught.exception.code, "freeLimit")

    def test_dialogue_past_what_can_be_processed_fails_any_job(self):
        with patch.object(job, "MAX_CHARS", 10), self.assertRaisesRegex(report.Refused, "can be processed") as caught:
            job.check_chars("translation", self.lines("tr.srt", 3), None)
        self.assertEqual(caught.exception.code, "subsTooLong")

    def test_too_many_styles_fail_before_the_sign_detection(self):
        events = "".join(f"Dialogue: 0,0:00:01.00,0:00:02.00,s{i},,0,0,0,,hi\n" for i in range(4))
        path = self.d / "a.ass"
        path.write_text("[Script Info]\n[V4+ Styles]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                        + events)
        with patch("learnsubs.ingest.MAX_STYLES", 3), self.assertRaisesRegex(ValueError, "styles"):
            ingest.as_srt(path, self.d / "tr.srt")

    def test_word_pairs_go_by_dialogue_and_a_free_job_has_a_ceiling(self):
        self.lines("src.srt", 1), self.lines("tr.srt", 1)
        self.assertEqual(job.question_limit(self.d), job.MIN_QUESTIONS)
        self.lines("src.srt", 1000)
        self.assertEqual(job.question_limit(self.d), 10 * 5005)
        with patch.object(job, "FREE_MAX_QUESTIONS", 40_000):
            self.assertEqual(job.question_limit(self.d), 50_050)
            self.assertEqual(job.question_limit(self.d, True), 40_000)

    def test_a_free_job_s_ceiling_is_about_five_dollars_of_word_pairs_a_translation(self):
        # Measured on two production jobs of 2026-11-10: 36,267 word pairs for $0.3013 and 43,610 for $0.3534, so $8.1 to
        # $8.3 a million. The site lets a job be free up to a predicted $5 (web/convex/economy.ts FREE_MAX_USD).
        for usd_per_pair in (0.3013 / 36_267, 0.3534 / 43_610):
            self.assertTrue(4.5 < job.FREE_MAX_QUESTIONS * usd_per_pair < 5.5, job.FREE_MAX_QUESTIONS * usd_per_pair)
        # A job predicted at that with one translation, at the estimator's 40.5 millionths a character and the pairs
        # those two jobs asked a character and translation (3.6 to 3.7), still fits.
        self.assertLess(5 / 40.5e-6 * 3.7, job.FREE_MAX_QUESTIONS)

    def test_influence_stops_before_scoring_too_many_word_pairs(self):
        unit = {"id": 0, "src_words": ["a"] * 30, "tr_words": ["b"] * 30}
        (self.d / "units.json").write_text(json.dumps([unit]))

        async def merged(_, units, *args, **kwargs):
            return units

        def jev(**kwargs):
            async def close():
                pass
            return SimpleNamespace(close=close)

        with patch.object(influence, "merge_crossed", merged), patch.object(influence, "Jev", jev), \
                patch.object(influence, "score_units", side_effect=AssertionError("scored")), \
                self.assertRaisesRegex(ValueError, "word pairs"):
            asyncio.run(influence.run_section(self.d, LANG, max_questions=899))


class UploadLayersTest(unittest.TestCase):
    LAYERS = {"source": {"a": 1}, "subtitles": {"b": 2}, "gloss": {"c": 3}}

    def upload(self, answers):
        """upload_layers against `answers`, each a status or an exception, then 200s. Returns the PUT URLs, the URLs asked
        for and the waits."""
        puts, asked, waits, answers = [], [], [], iter(answers)

        def put(url, *, content, **kwargs):
            puts.append((url, unseal(content, "12" * 32)))
            answer = next(answers, 200)
            if isinstance(answer, Exception):
                raise answer
            request = httpx.Request("PUT", url)
            return httpx.Response(answer, request=request)

        def urls(roles):
            asked.extend(roles)
            return {r: {"url": f"https://objects/{r}?put", "key": f"stored/{r}"} for r in roles}

        self.keys = None
        with patch("httpx.put", put), patch("time.sleep", waits.append):
            try:
                self.keys = job.upload_layers(SimpleNamespace(upload_urls=urls), "12" * 32, self.LAYERS)
            finally:
                self.puts, self.asked, self.waits = puts, asked, waits

    def test_uploads_each_layer_under_its_own_url_once(self):
        self.upload([])
        self.assertEqual(self.keys, {r: f"stored/{r}" for r in self.LAYERS})
        self.assertEqual(self.puts, [(f"https://objects/{r}?put", layer) for r, layer in self.LAYERS.items()])
        self.assertEqual(self.asked, list(self.LAYERS))
        self.assertEqual(self.waits, [])

    def test_retries_transient_failures_of_each_with_the_same_bytes_and_url(self):
        self.upload([503, httpx.ConnectError("no route"), 429, 200, 500, 200])
        self.assertEqual(self.keys, {r: f"stored/{r}" for r in self.LAYERS})
        self.assertEqual([url.split("/")[-1] for url, _ in self.puts],
                         ["source?put"] * 4 + ["subtitles?put"] * 2 + ["gloss?put"])
        self.assertEqual(self.waits, [1, 2, 4, 1])
        self.assertEqual(self.asked, list(self.LAYERS))  # no URL asked for twice

    def test_gives_up_after_the_attempts_and_uploads_no_more(self):
        with self.assertRaises(httpx.HTTPStatusError):
            self.upload([503] * report.ATTEMPTS)
        self.assertEqual(len(self.puts), report.ATTEMPTS)
        self.assertEqual(self.asked, ["source"])
        with self.assertRaises(httpx.TransportError):
            self.upload([httpx.ReadTimeout("slow")] * report.ATTEMPTS)
        self.assertEqual(len(self.puts), report.ATTEMPTS)

    def test_a_refusal_is_not_retried(self):
        with self.assertRaises(httpx.HTTPStatusError):
            self.upload([403])
        self.assertEqual((len(self.puts), self.waits), (1, []))


if __name__ == "__main__":
    unittest.main()
