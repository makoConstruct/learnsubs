"""What the job lets a local run change, offline: its paid answers kept across runs (job_caches with `paid`, and
transcribe.CACHE), files read and written at file:// URLs in place of signed ones, and (test_pipeline) its aligner. And
the script a Chinese source is read in, where the job takes it from, and what times a new source's words."""
import asyncio
import contextlib
import io
import json
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx

from learnsubs import credentials, gloss, idiom, jev, job, langs, readings, source_timing, transcribe, vocab, wordgloss
from learnsubs.langs import han
from learnsubs.sealed import unseal

LANG = SimpleNamespace(code="fr", name="French", transcriber="m")
ANSWER = b'{"segments": [{"text": "Bonjour", "start": 0.5, "end": 1.0}], "words": [], "usage": {"cost": 0.01}}'


class TranscriptionCacheTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.posts, self.body = [], ANSWER
        test = self

        class Client:
            def __init__(self, **kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def post(self, url, **kwargs):
                test.posts.append((url, kwargs["headers"]["Authorization"], kwargs["data"]))
                body = test.body(kwargs["files"]["file"][1].getvalue()) if callable(test.body) else test.body
                return httpx.Response(200, content=body, request=httpx.Request("POST", url))

        self.Client = Client

        def command(args, **kwargs):  # ffprobe's duration, or the clip ffmpeg cuts
            return SimpleNamespace(stdout="1" if args[0] == "ffprobe" else b"clip")

        # A Cantonese transcript's words are the aligner's (align.chunk_words), which is not what is tested here
        aligner = SimpleNamespace(chunk_words=lambda aligner, d, lang, segments: [], make_aligner=lambda lang: None)
        for patcher in (patch.object(transcribe.httpx, "Client", Client), patch.object(transcribe.subprocess, "run", command),
                        patch.object(transcribe, "sound_chunks", return_value=([(0, 1)], [{"start": 0, "end": 1}])),
                        patch.object(transcribe, "provider", return_value=("https://provider.invalid", "offline")),
                        patch.dict("sys.modules", {"learnsubs.align": aligner})):
            self.enterContext(patcher)

    def transcribe(self, prompt=None, lang=LANG):
        """What one job's transcription reports spent, in a directory of its own (its transcript.json is its own)."""
        return self.section(prompt, lang)[1]

    def section(self, prompt=None, lang=LANG):
        """One job's transcript, in a directory of its own, and what its transcription reports spent."""
        d = Path(tempfile.mkdtemp(dir=self.root))
        spent = []
        with contextlib.redirect_stdout(io.StringIO()):
            result = transcribe.transcribe_section(d, lang, prompt=prompt, spend=spent.append)
        return result, spent

    def test_the_same_clip_is_paid_for_once_and_its_answer_kept_as_it_came(self):
        with patch.object(transcribe, "CACHE", self.root / "paid"):
            self.assertEqual(self.transcribe(), [0.01])
            self.assertEqual(self.transcribe(), [0])
            self.assertEqual(self.posts, [("https://provider.invalid/audio/transcriptions", "Bearer offline",
                                           {"model": "m", "language": "fr", "response_format": "verbose_json",
                                            "timestamp_granularities[]": ["word", "segment"]})])
            [kept] = (self.root / "paid").glob("*.json")
            self.assertEqual(kept.read_bytes(), ANSWER)
            self.assertEqual(self.transcribe(prompt="Bonjour"), [0.01])  # another prompt is another question
            self.assertEqual(len(self.posts), 2)
            self.assertEqual(self.posts[1][2]["prompt"], "Bonjour")

    def test_an_answer_without_segments_is_never_kept(self):
        with patch.object(transcribe, "CACHE", self.root / "paid"):
            self.body = b"<html>busy</html>"
            with self.assertRaises(ValueError):
                self.transcribe()
            self.body = b'{"text": "", "usage": {"cost": 0.01}}'
            self.assertEqual(self.transcribe(), [0.01])
            self.assertEqual(self.transcribe(), [0.01])  # asked again
        self.assertEqual(len(self.posts), 3)
        self.assertEqual(list(self.root.glob("paid/*")), [])

    def test_a_cantonese_answer_whose_text_is_a_string_is_kept_without_segments(self):
        """Cantonese's transcriber's segments and times are not used (Lang.times "aligner"): an answer is whole with its
        text, and Qwen's answer for a chunk with no speech has none: {"text": ""}."""
        for n, body in enumerate((b'{"text": "", "usage": {"cost": 0.01}, "language": "none"}',
                                  '{"text": "佢走咗", "usage": {"cost": 0.01}}'.encode())):  # "he's gone"
            with self.subTest(body=body), patch.object(transcribe, "CACHE", self.root / f"paid{n}"):
                self.body = body
                self.assertEqual(self.transcribe(lang=langs.get("yue")), [0.01])
                self.assertEqual(self.transcribe(lang=langs.get("yue")), [0])  # found, not asked again
                [kept] = (self.root / f"paid{n}").glob("*.json")
                self.assertEqual(kept.read_bytes(), body)
        self.assertEqual(len(self.posts), 2)

    def test_a_cantonese_answer_without_a_string_text_is_never_kept(self):
        with patch.object(transcribe, "CACHE", self.root / "paid"):
            for body in (b'{}', b'{"text": null}', b'["text"]', b'"text"'):
                with self.subTest(body=body):
                    self.body, asked = body, len(self.posts)
                    for _ in range(2):
                        transcribe.transcribe_clip(self.Client(), Path("src_full.wav"), 0, 1, langs.get("yue"))
                    self.assertEqual(len(self.posts), asked + 2)  # asked again
        self.assertEqual(list(self.root.glob("paid/*")), [])

    def test_a_mandarin_answer_with_text_and_no_segments_is_still_never_kept(self):
        with patch.object(transcribe, "CACHE", self.root / "paid"):
            self.body = '{"text": "你好", "usage": {"cost": 0.01}}'.encode()  # "hello"
            self.assertEqual(self.transcribe(lang=langs.get("zh")) + self.transcribe(lang=langs.get("zh")), [0.01, 0.01])
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(list(self.root.glob("paid/*")), [])

    def test_an_offline_replay_of_a_cantonese_transcript_with_an_empty_chunk_goes_through(self):
        """The debugger's offline run (credentials.offline) asks for nothing: each clip's answer is in the cache, the
        empty one too."""
        said = '{"text": "佢走咗", "usage": {"cost": 0.01}}'.encode()  # "he's gone"
        self.body = lambda clip: said if clip.endswith(b"0") else b'{"text": "", "usage": {"cost": 0.01}}'

        def command(args, **kwargs):  # each chunk's clip its own: ffmpeg's -ss in it
            return SimpleNamespace(stdout="2" if args[0] == "ffprobe" else f"clip from {args[4]}".encode())

        with patch.object(transcribe, "CACHE", self.root / "paid"), patch.object(transcribe.subprocess, "run", command), \
                patch.object(transcribe, "sound_chunks", return_value=([(0, 1), (1, 2)], [{"start": 0, "end": 2}])):
            paid, spent = self.section(lang=langs.get("yue"))
            self.assertEqual(spent, [0.01, 0.01])
            with credentials.offline() as unsent:
                replayed, spent = self.section(lang=langs.get("yue"))
            self.assertEqual((spent, unsent), ([0, 0], {}))
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(replayed["segments"], paid["segments"])
        self.assertEqual(replayed["segments"], [{"start": 0, "end": 1, "text": "佢走咗"}])

    def test_without_a_cache_each_clip_is_asked_for(self):
        self.assertIsNone(transcribe.CACHE)
        self.assertEqual(self.transcribe() + self.transcribe(), [0.01, 0.01])
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(len([p for p in self.root.rglob("*.json")]), 2)  # nothing kept beside the transcripts


class JobCachesTest(unittest.TestCase):
    MODULES = {"gloss": gloss, "jev": jev, "readings": readings, "transcribe": transcribe, "vocab": vocab,
               "wordgloss": wordgloss}

    def test_the_caches_go_under_paid_when_given_and_are_restored(self):
        before = {name: m.CACHE for name, m in self.MODULES.items()}
        with job.job_caches(Path("job"), Path("paid")):
            self.assertEqual({name: m.CACHE for name, m in self.MODULES.items()},
                             {name: Path("paid") / name for name in self.MODULES})
        self.assertEqual({name: m.CACHE for name, m in self.MODULES.items()}, before)

    def test_a_job_s_caches_are_in_its_directory(self):
        with job.job_caches(Path("job")):
            self.assertEqual({name: m.CACHE for name, m in self.MODULES.items()},
                             {name: Path("job/cache") / name for name in self.MODULES})
        self.assertIsNone(transcribe.CACHE)


class ProviderTest(unittest.TestCase):
    def test_a_client_asks_at_the_url_its_token_came_with(self):
        asked = []

        def answer(request):
            asked.append((str(request.url), request.headers["authorization"]))
            return httpx.Response(200, json={"answers": {"q": {"score": 3}}, "usage": {"cost": 0.001}})

        client = httpx.AsyncClient
        with tempfile.TemporaryDirectory() as temp, patch.object(jev, "CACHE", Path(temp)), \
                patch.object(jev, "provider", return_value=("http://127.0.0.1:8787/relay", "relay-token")), \
                patch.object(jev.httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(answer), **kw)):
            async def ask():
                j = jev.Jev()
                try:
                    return await j.ask({"text": "x"}, {"q": {"type": "score", "criteria": ["a", "b"]}})
                finally:
                    await j.close()
            asyncio.run(ask())
        self.assertEqual(asked, [("http://127.0.0.1:8787/relay/systemone", "Bearer relay-token")])

    def test_the_same_request_asked_twice_at_once_is_paid_for_once_and_answered_alike(self):
        asked, spent = [], []

        async def answer(request):  # takes a moment, as the provider does: the second asker arrives meanwhile
            text = json.loads(request.content)["state"]["text"]
            asked.append(text)
            await asyncio.sleep(0.02)
            if text == "bad":
                return httpx.Response(200, json={"error": "no"})
            return httpx.Response(200, json={"answers": {"q": {"score": len(asked)}}, "usage": {"cost": 0.001}})

        client = httpx.AsyncClient
        q = {"q": {"type": "score", "criteria": ["a", "b"]}}
        with tempfile.TemporaryDirectory() as temp, patch.object(jev, "CACHE", Path(temp)), \
                patch.object(jev, "provider", return_value=("http://127.0.0.1:8787/relay", "t")), \
                patch.object(jev.httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(answer), **kw)):
            async def ask():
                j = jev.Jev(spend=spent.append)
                try:
                    alike = await asyncio.gather(j.ask({"text": "x"}, q), j.ask({"text": "x"}, q), j.ask({"text": "y"}, q))
                    failed = await asyncio.gather(j.ask({"text": "bad"}, q), j.ask({"text": "bad"}, q),
                                                  return_exceptions=True)
                    return alike, failed, (j.calls, j.cached, j.asking)
                finally:
                    await j.close()
            alike, failed, counts = asyncio.run(ask())
        self.assertEqual(sorted(asked), ["bad", "x", "y"])  # each request once
        self.assertEqual(alike[0], alike[1])
        self.assertEqual((sum(spent), counts), (0.002, (3, 1, {})))  # three requests sent, one answer shared; nothing left waiting
        self.assertTrue(all(isinstance(e, RuntimeError) for e in failed))


class LocalFilesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.enterContext(patch.object(job, "LOCAL_FILES", True))  # as the local runner sets it

    def test_a_file_url_is_copied_up_to_its_limit(self):
        (self.d / "in put").write_bytes(b"x" * 2000)
        url = (self.d / "in put").as_uri()
        with patch("httpx.stream", side_effect=AssertionError("no request")):
            job.fetch(url, self.d / "a", 2000)
            self.assertEqual((self.d / "a").read_bytes(), b"x" * 2000)
            with self.assertRaisesRegex(ValueError, "larger than"):
                job.fetch(url, self.d / "b", 1999)

    def test_a_file_url_is_refused_outside_a_local_run_or_on_another_host(self):
        (self.d / "a").write_bytes(b"x")
        urls = lambda roles: {r: {"url": (self.d / "out").as_uri(), "key": f"stored/{r}"} for r in roles}
        with patch.object(job, "LOCAL_FILES", False):
            self.assertFalse(job.LOCAL_FILES)
            with self.assertRaisesRegex(ValueError, "local run"):
                job.fetch((self.d / "a").as_uri(), self.d / "b")
            with self.assertRaisesRegex(ValueError, "local run"):
                job.upload_layers(SimpleNamespace(upload_urls=urls), "12" * 32, {"source": {"a": 1}})
        with self.assertRaisesRegex(ValueError, "this machine"):
            job.fetch(f"file://files.test{self.d / 'a'}", self.d / "b")
        self.assertFalse((self.d / "b").exists() or (self.d / "out").exists())
        job.fetch(f"file://localhost{self.d / 'a'}", self.d / "b")
        self.assertEqual((self.d / "b").read_bytes(), b"x")

    def test_a_layer_is_written_to_a_file_url(self):
        target = self.d / "objects" / "job" / "source"
        urls = lambda roles: {r: {"url": target.as_uri(), "key": f"stored/{r}"} for r in roles}
        with patch("httpx.put", side_effect=AssertionError("no request")):
            keys = job.upload_layers(SimpleNamespace(upload_urls=urls), "12" * 32, {"source": {"a": 1}})
        self.assertEqual(keys, {"source": "stored/source"})
        self.assertEqual(unseal(target.read_bytes(), "12" * 32), {"a": 1})


class Stop(Exception):
    """Raised where a test has seen what it came for, before anything after it runs."""


def srt(path: Path, lines: list[str]) -> None:
    path.write_text("".join(f"{i + 1}\n00:00:{i:02d},000 --> 00:00:{i:02d},900\n{line}\n\n" for i, line in enumerate(lines)),
                    encoding="utf-8")


# Traditional lines (Bilibili's of Link Click, as zh.shown has them, and "Is there no camera here?"): 22 characters
# only traditional writes, none only simplified does. And 默念著 "reciting silently", whose 著 is read zhù cue by cue:
# no character of it is one t2s changes.
TRADITIONAL = ["提早拿到他們的核心財務數據", "接下來是社會時事", "就你廢話多", "連續3季全球遊戲線上人數第一", "這裡沒有監視器嗎",
               "默念著"]
SIMPLIFIED = ["提早拿到他们的核心财务数据", "接下来是社会时事", "就你废话多", "连续3季全球游戏线上人数第一", "这里没有监视器吗",
              "我们吃面"]


class SourceScriptTest(unittest.TestCase):
    """The script a Chinese source is read in: decided once for the film from its lines (job.source_script) when a job
    makes the source, which the layer it publishes records, and taken from the stored layer (absent: None, read as
    before) when one reopens it."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.zh = langs.get("zh")

    def test_a_chinese_source_s_script_is_its_lines_and_the_default_where_they_dont_tell(self):
        srt(self.d / "src.srt", TRADITIONAL)
        self.assertEqual(job.source_script(self.zh, self.d), "Hant")
        srt(self.d / "src.srt", ["默念著"])  # no character only one script writes: Chinese's own, simplified
        self.assertEqual(job.source_script(self.zh, self.d), "Hans")
        (self.d / "src.srt").unlink()
        self.assertIsNone(job.source_script(langs.get("ja"), self.d))  # one script: its file isn't read

    def test_a_supplied_cantonese_file_that_follows_the_particle_table_is_read_by_it_and_a_transcript_never(self):
        # (yue.follows_table: a particle only the table writes, both 喇 and 啦, 啊 more than 呀; lines made up)
        yue = langs.get("yue")
        srt(self.d / "src.srt", ["我走喇。", "一齊去啦", "係咪佢做㗎𠸏？", "好啊"])
        self.assertTrue(job.source_table(yue, self.d, transcribed=False))
        self.assertFalse(job.source_table(yue, self.d, transcribed=True))  # a recogniser writes no tone
        self.assertFalse(job.source_table(self.zh, self.d, transcribed=False))  # Mandarin has no table
        srt(self.d / "src.srt", ["我走啦。", "好啊"])
        self.assertFalse(job.source_table(yue, self.d, transcribed=False))

    def test_a_job_making_a_traditional_source_splits_and_aligns_it_as_traditional(self):
        seen = []

        def fetch(url, path, limit=None):
            path.write_text("x")

        def as_srt(path, out, lang=None, other=None, **songs):
            srt(out, TRADITIONAL)
            return []

        def command(args, **kwargs):  # ffmpeg's audio, or ffprobe's duration
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"")
            return SimpleNamespace(stdout="1")

        def film(lang, d, **kwargs):
            seen.append(("vocab.film", lang.script, [w.above for w in lang.tokenize("默念著")]))
            return lang

        def align_section(aligner, d, lang, spend=None):
            seen.append(("align_section", lang.script, [w.above for w in lang.tokenize("默念著")]))
            raise Stop

        aligner = SimpleNamespace(make_aligner=lambda lang, remote=True: SimpleNamespace(gpu_seconds=0, usd_per_s=0),
                                  align_section=align_section)
        rep = SimpleNamespace(send=lambda *a, **k: True, stage=lambda *a, **k: None, log=lambda *a, **k: None,
                              spend=lambda *a, **k: None)
        the_job = {"kind": "entry", "key": "12" * 32, "inputs": {"audio": "audio", "src_subs": "source"}}
        with patch.dict("sys.modules", {"learnsubs.align": aligner}), patch.object(job, "fetch", fetch), \
                patch.object(job, "as_srt", as_srt), patch.object(job.subprocess, "run", command), \
                patch.object(job, "coarse_sync", return_value={}), patch.object(vocab, "film", film), \
                patch.object(job, "LogLines", lambda rep, stage: io.StringIO()), self.assertRaises(Stop):
            job.make_source(the_job, rep, self.d, self.zh)
        self.assertEqual(seen, [("vocab.film", "Hant", ["mòniàn", "zhe"]), ("align_section", "Hant", ["mòniàn", "zhe"])])
        self.assertIsNone(self.zh.script)  # the language's own Lang is as it was

    def test_a_transcribed_source_s_script_is_its_transcript_s(self):
        # No supplied file: src.srt is the transcript's, written by the transcribe step, and read after it.
        seen = []

        def transcript_srt(d, lang, songs=(), spend=None, **_):
            srt(d / "src.srt", TRADITIONAL)

        def command(args, **kwargs):  # ffmpeg's audio, or ffprobe's duration
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"")
            return SimpleNamespace(stdout="1")

        def film(lang, d, **kwargs):
            seen.append(("vocab.film", lang.script, kwargs["transcribed"]))
            raise Stop

        rep = SimpleNamespace(send=lambda *a, **k: True, stage=lambda *a, **k: None, log=lambda *a, **k: None,
                              spend=lambda *a, **k: None)
        the_job = {"kind": "entry", "key": "12" * 32, "inputs": {"audio": "audio"}}
        with patch.object(job, "fetch", lambda url, path, limit=None: path.write_text("x")), \
                patch.object(transcribe, "transcript_srt", transcript_srt), patch.object(job.subprocess, "run", command), \
                patch.object(vocab, "film", film), patch.object(job, "LogLines", lambda rep, stage: io.StringIO()), \
                self.assertRaises(Stop):
            job.make_source(the_job, rep, self.d, self.zh)
        self.assertEqual(seen, [("vocab.film", "Hant", True)])

    def new_job(self, lines: list[str]) -> tuple[dict, list[str | None]]:
        """The whole of step 1 as a job runs it on supplied subtitles of `lines`, but for what is paid or heard, and
        step 2 up to its first stage, offline: the source layer it published, and the script of the Lang each step
        rebuilt the source with."""
        published, scripts = [], []

        def as_srt(path, out, lang=None, other=None, **songs):
            srt(out, lines)
            return []

        def command(args, **kwargs):
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"")
            return SimpleNamespace(stdout="1")

        def align_section(aligner, d, lang, spend=None):  # each line one word, where its cue is
            from learnsubs.text import load_cues
            (d / "src_aligned.json").write_text(json.dumps({"lang": "zh", "cues": [
                {"start": c.start, "end": c.end, "offset": 0, "text": c.text,
                 "words": [{"surface": c.text, "core": c.text, "start": c.start, "end": c.end}]}
                for c in load_cues(d / "src.srt", lang.clean)]}, ensure_ascii=False))

        def upload_layers(rep, key, layers):
            published.append(layers)
            return {role: f"stored/{role}" for role in layers}

        def rebuilt(source, lang, d):  # step 1's, before it publishes the layer, and step 2's, which stops here
            scripts.append(lang.script)
            if len(scripts) == 2:
                raise Stop

        aligner = SimpleNamespace(make_aligner=lambda lang, remote=True: SimpleNamespace(gpu_seconds=0, usd_per_s=0),
                                  align_section=align_section)
        rep = SimpleNamespace(published=lambda: {"source": None, "translations": []}, send=lambda *a, **k: True,
                              stage=lambda *a, **k: None, log=lambda *a, **k: None, spend=lambda *a, **k: None,
                              record=None)
        the_job = {"kind": "entry", "lang": "zh", "key": "12" * 32, "formatVersion": job.FORMAT_VERSION,
                   "inputs": {"audio": "audio", "src_subs": "source"}}
        with patch.dict("sys.modules", {"learnsubs.align": aligner}), \
                patch.object(job, "fetch", lambda url, path, limit=None: path.write_text("x")), \
                patch.object(job, "as_srt", as_srt), patch.object(job.subprocess, "run", command), \
                patch.object(job, "coarse_sync", return_value={}), patch.object(vocab, "film", lambda lang, d, **k: lang), \
                patch.object(job, "upload_layers", upload_layers), patch.object(job, "rebuilt", rebuilt), \
                patch.object(job, "store_debug"), patch.object(job, "LogLines", lambda rep, stage: io.StringIO()), \
                credentials.offline(), self.assertRaises(Stop):
            job.run(the_job, rep)
        self.assertEqual([list(layers) for layers in published], [["source"]])
        return published[0]["source"], scripts

    def test_a_new_job_on_a_traditional_source_publishes_its_script_and_makes_its_translations_reading_it(self):
        # The source layer published records "Hant", and the Lang the translations are made with reads it.
        source, scripts = self.new_job(TRADITIONAL)
        self.assertEqual((source["script"], source["texts"]), ("Hant", TRADITIONAL))
        self.assertEqual(source["scripts"]["Hans"]["texts"][:2], ["提早拿到他们的核心财务数据", "接下来是社会时事"])
        self.assertEqual(scripts, ["Hant", "Hant"])

    def test_a_new_job_on_a_simplified_source_carries_traditional_without_asking_a_model(self):
        # The rendering is s2tw's: an offline run sends nothing for it. SIMPLIFIED is TRADITIONAL's first five lines in
        # simplified characters, and "we eat noodles", whose 面 s2tw writes as 麵. (Hans is also Chinese's default, so
        # this pins that nothing is asked, not that the script was detected: the traditional job above pins that.)
        source, scripts = self.new_job(SIMPLIFIED)
        self.assertEqual((source["script"], source["texts"]), ("Hans", SIMPLIFIED))
        self.assertEqual(source["scripts"], {"Hant": {"texts": [han.to_hant(line) for line in SIMPLIFIED]}})
        self.assertEqual(source["scripts"]["Hant"]["texts"][-1], "我們吃麵")
        self.assertEqual(scripts, ["Hans", "Hans"])

    def reopened(self, kind: str, layer: dict) -> str | None:
        """The script of the Lang a job of `kind` makes its translations with, from `layer`, the stored source it
        reopens: a gloss job's base, or (kind "entry") the source an earlier run of the job published."""
        seen = []

        def rebuilt(source, lang, d):
            seen.append((lang.script, [w.above for w in lang.tokenize("默念著")]))
            raise Stop

        published = {"source": "published" if kind == "entry" else None, "translations": []}
        rep = SimpleNamespace(published=lambda: published, send=lambda *a, **k: True, stage=lambda *a, **k: None,
                              log=lambda *a, **k: None, spend=lambda *a, **k: None, record=None)
        the_job = {"kind": kind, "lang": "zh", "key": "12" * 32, "formatVersion": job.FORMAT_VERSION,
                   "inputs": {"audio": "audio"}, **({"base": "base"} if kind != "entry" else {})}
        with patch.object(job, "open_source", return_value=layer), patch.object(job, "rebuilt", rebuilt), \
                patch.object(job, "store_debug"), patch.object(job, "LogLines", lambda rep, stage: io.StringIO()), \
                self.assertRaises(Stop):
            job.run(the_job, rep)
        [(script, readings)] = seen
        self.assertEqual(readings, ["mòniàn", "zhù" if script is None else "zhe"])
        return script

    def test_a_stored_source_is_read_in_the_script_its_layer_records(self):
        layer = {"format": "learnsub-source", "lang": "zh"}
        for kind in ("gloss", "entry"):
            with self.subTest(kind=kind):
                self.assertIsNone(self.reopened(kind, layer))  # made before scripts were recorded: read as it was
                self.assertEqual(self.reopened(kind, {**layer, "script": "Hant"}), "Hant")


# "That guy is handsome.", "Let's go.": traditional Cantonese, 嗰 "that" a character simplified writes the same
CANTONESE = ["嗰個人好靚仔。", "我哋走啦。"]


class TimedByTheAlignerTest(unittest.TestCase):
    """What times a new source's words: a transcript in a language whose `times` is "aligner" (Cantonese) the aligner,
    each chunk's words inside it as it is transcribed (transcribe_section, given the job's aligner), its GPU spent as
    alignment's is, and then the transcript's word times, as any transcript's (asr_section); supplied subtitles, in any
    language, align_section, checked against the audio (check_alignment)."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def new_job(self, code: str, supplied: bool, film=lambda lang, d, **k: lang) -> SimpleNamespace:
        """Step 1 of a new job in `code` on CANTONESE, transcribed (by a transcriber whose answer is those lines, one
        chunk's segment) or supplied, and step 2 up to its first stage, offline. Returns what timed the source (its
        name and the script of the Lang it was given), what was spent, the alignment checks, the events and the source
        layer published. `film` stands for vocab.film (the film's own words): by default the Lang as it is."""
        out = SimpleNamespace(timed=[], spent=[], checked=[], events=[], published=[], transcribed=[])

        def transcript_srt(d, lang, songs=(), spend=None, tr_language=None, gloss_spend=None,
                           **aligned):  # given the aligner only where it times the words
            out.transcribed.append(aligned)
            srt(d / "src.srt", CANTONESE)
            (d / "transcript.json").write_text(json.dumps({"segments": [{"start": 0.0, "end": 2.0, "text": "".join(
                CANTONESE)}], "words": [], "model": lang.transcriber}, ensure_ascii=False))

        def as_srt(path, out_path, lang=None, other=None, **songs):
            srt(out_path, CANTONESE)
            return []

        def command(args, **kwargs):
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"")
            return SimpleNamespace(stdout="1")

        def timing(name):
            def timed(*args, spend=None):  # each word of the line a tenth of a second, from its cue's start
                from learnsubs.text import load_cues
                d, lang = args[-2:]
                out.timed.append((name, lang.script))
                cues = []
                for c in load_cues(d / "src.srt", lang.clean):
                    words = lang.tokenize(c.text)
                    for k, w in enumerate(words):
                        w.start, w.end, w.score = round(c.start / 1000 + k / 10, 3), round(c.start / 1000 + (k + 1) / 10, 3), 0.9
                    cues.append({"start": words[0].start, "end": words[-1].end, "offset": 0, "text": c.text,
                                 "words": [asdict(w) for w in words]})
                (d / "src_aligned.json").write_text(json.dumps({"lang": lang.code, "cues": cues}, ensure_ascii=False))
            return timed

        def upload_layers(rep, key, layers):
            out.published.append(layers)
            return {role: f"stored/{role}" for role in layers}

        rebuilds = []

        def rebuilt(source, lang, d):  # step 1's, before it publishes the layer, and step 2's, which stops here
            rebuilds.append(lang.script)
            if len(rebuilds) == 2:
                raise Stop

        made = SimpleNamespace(gpu_seconds=20, usd_per_s=0.0005)
        out.aligner = made
        aligner = SimpleNamespace(make_aligner=lambda lang, remote=True: made, align_section=timing("align_section"))
        rep = SimpleNamespace(published=lambda: {"source": None, "translations": []},
                              send=lambda *events, **k: out.events.extend(events) or True,
                              stage=lambda *a, **k: None, log=lambda *a, **k: None, record=None,
                              spend=lambda kind, usd, generated=False: out.spent.append((kind, usd)))
        the_job = {"kind": "entry", "lang": code, "key": "12" * 32, "formatVersion": job.FORMAT_VERSION,
                   "inputs": {"audio": "audio", **({"src_subs": "source"} if supplied else {})}}
        with patch.dict("sys.modules", {"learnsubs.align": aligner}), \
                patch.object(job, "fetch", lambda url, path, limit=None: path.write_text("x")), \
                patch.object(job, "as_srt", as_srt), patch.object(transcribe, "transcript_srt", transcript_srt), \
                patch.object(source_timing, "asr_section", timing("asr_section")), \
                patch.object(job, "check_alignment", lambda result: out.checked.append(len(result["cues"]))), \
                patch.object(job.subprocess, "run", command), patch.object(job, "coarse_sync", return_value={}), \
                patch.object(vocab, "film", film), patch.object(job, "upload_layers", upload_layers), \
                patch.object(job, "rebuilt", rebuilt), patch.object(job, "store_debug"), \
                patch.object(job, "LogLines", lambda rep, stage: io.StringIO()), credentials.offline(), \
                self.assertRaises(Stop):
            job.run(the_job, rep)
        [layers] = out.published
        out.layer = layers["source"]
        return out

    def test_a_cantonese_transcript_is_timed_by_the_aligner_and_its_layer_is_traditional_and_rebuilds(self):
        from learnsubs.addition import rebuild_source
        made = self.new_job("yue", supplied=False)
        self.assertEqual(made.transcribed, [{"aligner": made.aligner}])  # its words timed as it is transcribed
        self.assertEqual(made.timed, [("asr_section", "Hant")])  # then its lines, as any transcript's
        self.assertEqual([usd for kind, usd in made.spent if kind == "align"], [0.01])  # 20 s of GPU at $0.0005
        self.assertEqual(made.checked, [])  # a transcript is not checked against the audio
        [source] = [e for e in made.events if e["type"] == "source"]
        self.assertEqual(source["kind"], "transcript")
        self.assertNotIn("check", source)
        self.assertEqual(source["engine"]["align"], "omniasr-300m-v2 chunks-3 frames-1 words-8 han-1 letters-1 any-1")
        layer = made.layer
        self.assertEqual((layer["script"], layer["texts"]), ("Hant", CANTONESE))
        self.assertEqual(layer["scripts"]["Hans"]["texts"], ["嗰个人好靓仔。", "我哋走啦。"])  # 嗰 kept
        self.assertEqual([w["read"][0] for w in layer["words"]],
                         ["go2 go3", "jan4", "hou2", "leng3 zai2", "ngo5 dei6", "zau2 laa1"])  # Jyutping
        # Reopened by a later job, as step 2 reads it: the language's own Lang in the script its layer records
        yue = langs.in_script(langs.get("yue"), layer["script"])
        rebuild_source(layer, yue, self.d)
        again = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([line["text"] for line in again], CANTONESE)
        self.assertEqual([(w["surface"], w["start"], w["end"]) for line in again for w in line["words"]],
                         [("嗰個", 0.0, 0.1), ("人", 0.1, 0.2), ("好", 0.2, 0.3), ("靚仔。", 0.3, 0.4),
                          ("我哋", 1.0, 1.1), ("走啦。", 1.1, 1.2)])

    def test_a_mandarin_transcript_keeps_its_transcriber_s_word_times_and_spends_nothing_on_alignment(self):
        made = self.new_job("zh", supplied=False)
        self.assertEqual(made.transcribed, [{}])
        self.assertEqual([name for name, _ in made.timed], ["asr_section"])
        [source] = [e for e in made.events if e["type"] == "source"]
        self.assertEqual(source["engine"]["align"], "transcriber-timestamps-2 frames-1 words-4 han-1")
        self.assertEqual([kind for kind, _ in made.spent if kind == "align"], [])
        self.assertEqual(made.checked, [])

    def test_supplied_cantonese_subtitles_are_aligned_and_checked_as_any_language_s(self):
        made = self.new_job("yue", supplied=True)
        self.assertEqual(made.timed, [("align_section", "Hant")])
        self.assertEqual([usd for kind, usd in made.spent if kind == "align"], [0.01])
        self.assertEqual(made.checked, [2])
        [source] = [e for e in made.events if e["type"] == "source"]
        self.assertEqual(source["kind"], "subtitles")
        self.assertEqual(source["engine"]["align"], "omniasr-300m-v2 shown-7 songs-1 frames-7 words-9 han-1 letters-1 any-1")

    def test_what_the_film_s_own_words_cost_is_spent_as_readings(self):
        """vocab.film's requests (a Cantonese film's names and guessed words) are reported as `readings` spend, as
        Mandarin's are, which the site counts with the reading aids: nothing else of the job's is that amount."""
        def film(lang, d, spend, **k):
            spend(0.0003)
            return lang

        made = self.new_job("yue", supplied=False, film=film)
        self.assertIn(("readings", 0.0003), made.spent)
        self.assertEqual([kind for kind, usd in made.spent if usd == 0.0003], ["readings"])
        self.assertEqual([usd for kind, usd in made.spent if kind == "readings"], [0.0003])


# "Hello", "thank you": the Taiwan gloss's lines, 謝 only traditional writes, and the mainland one's.
TAIWAN, MAINLAND = ["你好", "謝謝你"], ["你好", "谢谢你"]
PHRASE = ("traditional Chinese characters, with the words used in Taiwan, and every person's name written in Chinese "
          "characters as Taiwan transliterates it, never in Latin letters")


class TargetRegionTest(unittest.TestCase):
    """A job's `targetRegion`: the gloss in a region's words (Chinese in Taiwan's), asked for, stored and reported as
    such; a job without one is as before."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def test_a_job_s_region_is_one_of_its_target_s_for_a_gloss(self):
        self.assertEqual(job.target_region({"kind": "gloss", "target": "zh", "targetRegion": "TW"}), "TW")
        self.assertEqual(job.target_region({"kind": "entry", "target": "zh", "targetRegion": "TW"}), "TW")
        self.assertIsNone(job.target_region({"kind": "gloss", "target": "zh"}))
        self.assertIsNone(job.target_region({"kind": "subtitles", "target": "zh"}))
        for fields in ({"target": "de", "targetRegion": "TW"}, {"target": "zh", "targetRegion": "HK"},
                       {"targetRegion": "TW"}, {"target": "zh", "targetRegion": ""},
                       {"target": "zh", "targetRegion": None},
                       {"kind": "subtitles", "target": "zh", "targetRegion": "TW"}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                job.target_region({"kind": "gloss", **fields})

    def test_a_new_job_s_region_is_checked_and_kept_as_an_added_gloss_s(self):
        """A new learnsub (kind entry, or source in a family) asks for its gloss in Taiwan's words as an added gloss
        does (jobs.create sends `targetRegion` since 2026-11-25): it passes the job's checks and is the gloss's region;
        a region its target hasn't fails the job before anything is fetched or made."""
        class Made(Exception):
            pass

        for kind in job.NEW:
            new = {"kind": kind, "lang": "fr", "key": "12" * 32, "formatVersion": job.FORMAT_VERSION, "base": "base",
                   "inputs": {"audio": "audio"}, "target": "zh", "targetRegion": "TW"}
            rep = SimpleNamespace(published=lambda: {"source": None, "translations": []}, record=None)
            with self.subTest(kind=kind):
                self.assertEqual(job.target_region(new), "TW")
                with patch.object(job, "make_source", side_effect=Made), patch.object(job, "store_debug"), \
                        self.assertRaises(Made):
                    job.run(new, rep)
            for refused, region in (({"target": "en"}, "TW"), ({"targetRegion": "HK"}, "HK")):
                with self.subTest(kind=kind, refused=refused):
                    with self.assertRaises(ValueError):
                        job.target_region({**new, **refused})
                    with patch.object(job, "fetch", side_effect=AssertionError("fetched")), \
                            patch.object(job, "make_source", side_effect=AssertionError("made")), \
                            self.assertRaisesRegex(ValueError, f"region '{region}'"):
                        job.run({**new, **refused}, rep)

    def test_a_job_with_a_region_its_target_doesn_t_have_fails_before_anything_is_fetched(self):
        rep = SimpleNamespace(published=lambda: {"source": None, "translations": []})
        the_job = {"kind": "gloss", "lang": "fr", "key": "12" * 32, "formatVersion": job.FORMAT_VERSION, "base": "base",
                   "target": "zh", "targetRegion": "HK"}
        with patch.object(job, "fetch", side_effect=AssertionError("fetched")), \
                self.assertRaisesRegex(ValueError, "region 'HK'"):
            job.run(the_job, rep)

    def stored_source(self) -> dict:
        """A French source of two lines, each one word, as a job stores it."""
        from learnsubs.layers import source_layer
        made = self.d / "made"
        made.mkdir()
        srt(made / "src.srt", ["Bonjour", "Merci"])
        aligned = {"cues": [{"start": i, "end": i + 0.9, "offset": 0, "text": text,
                             "words": [{"surface": text, "core": text, "start": i, "end": i + 0.9}]}
                            for i, text in enumerate(["Bonjour", "Merci"])]}
        return source_layer(made, langs.get("fr"), aligned)

    def added_gloss(self, **fields) -> tuple[list[str], dict, list[dict], list]:
        """A gloss in Chinese added to a stored French source, run as job.run runs it, offline but for the model's
        answers (a Taiwan prompt's TAIWAN, another's MAINLAND), with its scoring and word glosses faked: the prompts
        sent, the layer uploaded, the events sent, and the TrLang each of scoring and word glosses was given."""
        from learnsubs import influence
        prompts, uploaded, sent, given = [], {}, [], []

        async def post(client, sem, body, what):
            prompts.append(prompt := body["messages"][0]["content"])
            content = json.dumps({"lines": TAIWAN if PHRASE in prompt else MAINLAND}, ensure_ascii=False)
            return {"choices": [{"message": {"content": content}}], "usage": {"cost": 0.001}}

        async def run_section(directory, lang, tr=None, spend=None, max_questions=None, progress=None):
            given.append(("influence", tr))
            units = json.loads((directory / "units.json").read_text())
            (directory / "units_merged.json").write_text(json.dumps(units))
            (directory / f"influence_jev_{influence.DEFAULT_MODE}.json").write_text(json.dumps(
                {str(u["id"]): [[0.5] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}))

        async def gloss_units(units, lang, tr, spend=None, directory=None):
            given.append(("word glosses", tr))
            return {}, 0.0, 0

        def upload_layers(rep, key, layers):
            uploaded.update(layers)
            return {role: f"stored/{role}" for role in layers}

        rep = SimpleNamespace(published=lambda: {"source": None, "translations": []},
                              send=lambda event, **k: sent.append(event) or True, stage=lambda *a, **k: None,
                              log=lambda *a, **k: None, spend=lambda *a, **k: None, record=None)
        the_job = {"kind": "gloss", "lang": "fr", "key": "12" * 32, "formatVersion": job.FORMAT_VERSION, "base": "base",
                   "target": "zh", **fields}
        with patch.object(job, "open_source", return_value=self.stored_source()), \
                patch.object(gloss, "provider", return_value=("https://provider.invalid", "offline")), \
                patch.object(gloss, "post", post), patch.object(influence, "run_section", run_section), \
                patch.object(wordgloss, "gloss_units", gloss_units), \
                patch.object(idiom, "run", AsyncMock(return_value={})), \
                patch.object(job, "upload_layers", upload_layers), \
                patch.object(job, "store_debug"), patch.object(job, "LogLines", lambda rep, stage: io.StringIO()):
            job.run(the_job, rep)
        self.assertEqual(list(uploaded), ["gloss"])
        return prompts, uploaded["gloss"], sent, given

    def test_a_taiwan_gloss_is_asked_for_in_its_words_and_stored_and_reported_with_its_region(self):
        prompts, layer, sent, given = self.added_gloss(targetRegion="TW")
        self.assertEqual(len(prompts), 1)
        self.assertIn(f"Write the Chinese in {PHRASE}.", prompts[0])
        self.assertEqual((layer["language"], layer["region"], layer["script"], layer["texts"]),
                         ("zh", "TW", "Hant", TAIWAN))
        self.assertEqual(layer["scripts"]["Hans"]["texts"], MAINLAND)
        [translation] = [e for e in sent if e["type"] == "translation"]
        self.assertEqual(list(translation)[:5], ["type", "key", "kind", "language", "region"])
        self.assertEqual((translation["language"], translation["region"]), ("zh", "TW"))
        self.assertEqual([(step, tr.code, tr.region) for step, tr in given],
                         [("influence", "zh", "TW"), ("word glosses", "zh", "TW")])

    def test_a_gloss_without_a_region_is_the_mainland_s_and_says_none(self):
        prompts, layer, sent, given = self.added_gloss()
        self.assertIn("Write the Chinese in simplified Chinese characters.", prompts[0])
        self.assertNotIn("Taiwan", prompts[0])
        self.assertEqual((layer["script"], layer["texts"]), ("Hans", MAINLAND))
        self.assertNotIn("region", layer)
        [translation] = [e for e in sent if e["type"] == "translation"]
        self.assertNotIn("region", translation)
        self.assertEqual([tr.region for _, tr in given], [None, None])

    def test_a_skipped_taiwan_gloss_says_its_region(self):
        sent = []
        rep = SimpleNamespace(published=lambda: {"source": None, "translations": []},
                              send=lambda event, **k: sent.append(event) or True, stage=lambda *a, **k: None,
                              log=lambda *a, **k: None, spend=lambda *a, **k: None, record=None)
        the_job = {"kind": "gloss", "lang": "fr", "key": "12" * 32, "formatVersion": job.FORMAT_VERSION, "base": "base",
                   "target": "zh", "targetRegion": "TW"}
        with patch.object(job, "open_source", return_value=self.stored_source()), \
                patch("learnsubs.gloss.gloss_srt", side_effect=RuntimeError("no answer")), \
                patch.object(job, "store_debug"), patch.object(job, "LogLines", lambda rep, stage: io.StringIO()), \
                self.assertRaisesRegex(RuntimeError, "no answer"):
            job.run(the_job, rep)
        [skipped] = [e for e in sent if e["type"] == "skipped"]
        self.assertEqual(skipped, {"type": "skipped", "kind": "gloss", "language": "zh", "region": "TW",
                                   "error": "RuntimeError: no answer"})


if __name__ == "__main__":
    unittest.main()
