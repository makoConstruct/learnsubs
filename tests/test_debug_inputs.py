"""The debugger's inputs (learnsubs/debug/inputs.py): a film's tracks as ffprobe reads them, the site's choice among
them (chooseTracks, through node), and the audio and subtitles a job would be given, on films ffmpeg makes here."""
import json
import shutil
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

from learnsubs.debug.inputs import WEB, choose, extract, probe

HAS_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
HAS_NODE = bool(shutil.which("node")) and (WEB / "node_modules" / "tsx").exists()

JA = [(1000, 1800, "いち"), (2500, 3500, "に"), (4000, 4800, "さん"), (5500, 5900, "よん")]
EN = [(500, 1500, "SIGN ONE"), (4500, 5500, "SIGN TWO")]


def srt(cues):
    def stamp(ms):
        return f"00:00:{ms // 1000:02d},{ms % 1000:03d}"
    return "".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n" for i, (a, b, text) in enumerate(cues, 1))


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def cues(path):
    import pysubs2
    return [(e.start, e.end, e.text) for e in pysubs2.load(str(path))]


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
class InputsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        (self.dir / "ja.srt").write_text(srt(JA), encoding="utf-8")
        (self.dir / "en.srt").write_text(srt(EN), encoding="utf-8")
        self.film = self.dir / "film.mkv"
        ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-f", "lavfi", "-i", "sine=frequency=660:duration=6",
               "-i", self.dir / "ja.srt", "-i", self.dir / "en.srt", "-map", "0", "-map", "1", "-map", "2", "-map", "3",
               "-c:a", "aac", "-c:s", "srt",
               "-metadata:s:a:0", "language=jpn", "-metadata:s:a:1", "language=eng",
               "-metadata:s:s:0", "language=jpn", "-metadata:s:s:1", "language=eng", "-metadata:s:s:1", "title=Signs",
               self.film)
        self.bare = self.dir / "bare.mkv"
        ffmpeg("-f", "lavfi", "-i", "sine=duration=6", "-c:a", "aac", self.bare)

    def test_probe_numbers_each_kind_of_track_from_0_with_its_language_and_flags(self):
        tracks = probe(self.film)
        self.assertAlmostEqual(tracks["duration_ms"], 6000, delta=100)
        self.assertEqual([(a["number"], a["language"], a["codec"]) for a in tracks["audio"]], [(0, "jpn", "aac"), (1, "eng", "aac")])
        self.assertEqual([(t["number"], t["language"], t["name"], t["supported"]) for t in tracks["text"]],
                         [(0, "jpn", "", True), (1, "eng", "Signs", True)])
        self.assertEqual(set(tracks["audio"][0]), {"number", "language", "name", "isDefault", "original", "commentary", "description", "codec"})
        self.assertEqual(set(tracks["text"][0]),
                         {"number", "language", "name", "isDefault", "isForced", "commentary", "description", "codec", "supported"})
        self.assertEqual(probe(self.bare)["audio"][0]["language"], "")
        self.assertEqual(probe(self.bare)["text"], [])

    @unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
    def test_choose_takes_the_learned_language_its_audio_and_the_subtitles_the_site_would(self):
        chosen = choose(probe(self.film), native="en", learning="ja")
        self.assertEqual((chosen["lang"]["value"], chosen["lang"]["rule"]), ("ja", "learning"))
        self.assertEqual(chosen["audioTrack"]["value"], 0)
        # Two audio languages and no known originals: Japanese may be a dub, so its subtitles aren't the source.
        self.assertEqual((chosen["srcSubs"]["value"], chosen["srcSubs"]["rule"], chosen["trSubs"]["value"]), (None, "dub", 1))
        japanese = probe(self.film)
        japanese["audio"] = japanese["audio"][:1]
        chosen = choose(japanese, native="en", learning="ja")
        self.assertEqual((chosen["srcSubs"]["value"], chosen["srcSubs"]["rule"]), (0, "only-plain"))
        self.assertEqual((chosen["trSubs"]["value"], chosen["trSubs"]["rule"]), (1, "fullest"))
        given = choose(probe(self.film), native="en", learning="ja", lang="en")
        self.assertEqual((given["lang"]["value"], given["lang"]["rule"], given["audioTrack"]["value"]), ("en", "given", 1))

    @unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
    def test_choose_on_untagged_audio_without_subtitles_has_no_subtitles(self):
        chosen = choose(probe(self.bare), native="en", learning="ja")
        self.assertEqual((chosen["lang"]["value"], chosen["lang"]["rule"], chosen["audioTrack"]["value"]), ("ja", "untagged-learning", 0))
        self.assertIsNone(chosen["srcSubs"]["value"])
        self.assertIsNone(chosen["trSubs"]["value"])

    def test_extract_cuts_a_clip_so_it_starts_at_0(self):
        out = self.dir / "inputs"
        got = extract(self.film, out, audio_track=0, src_subs=0, tr_subs=1, clip=(2, 5))
        self.assertEqual(got, {"audio": out / "audio.opus", "src_subs": out / "src.subs", "tr_subs": out / "tr.subs",
                               "duration_ms": got["duration_ms"]})
        self.assertAlmostEqual(got["duration_ms"], 3000, delta=50)
        opus = json.loads(subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", out / "audio.opus"],
                                         capture_output=True, check=True).stdout)["streams"]
        self.assertEqual([(s["codec_name"], s["channels"]) for s in opus], [("opus", 1)])
        with wave.open(str(out / "audio.wav")) as w:
            self.assertEqual((w.getframerate(), w.getnchannels()), (16000, 1))
            self.assertAlmostEqual(w.getnframes() / 16, 3000, delta=50)
        self.assertEqual(cues(out / "src.subs"), [(500, 1500, "に"), (2000, 2800, "さん")])
        self.assertEqual(cues(out / "tr.subs"), [(2500, 3000, "SIGN TWO")])  # cut at the clip's end

    def test_extract_without_a_clip_copies_tracks_and_files_whole(self):
        out = self.dir / "inputs"
        got = extract(self.film, out, audio_track=1, src_subs=0, tr_subs=self.dir / "en.srt", clip=None)
        self.assertAlmostEqual(got["duration_ms"], 6000, delta=50)
        self.assertEqual(cues(got["src_subs"]), [(a, b, t) for a, b, t in JA])
        self.assertEqual((out / "tr.subs").read_bytes(), (self.dir / "en.srt").read_bytes())

    def test_extract_an_external_file_is_cut_like_a_track(self):
        got = extract(self.film, self.dir / "inputs", audio_track=0, src_subs=None, tr_subs=self.dir / "ja.srt", clip=(2, 5))
        self.assertIsNone(got["src_subs"])
        self.assertEqual(cues(got["tr_subs"]), [(500, 1500, "に"), (2000, 2800, "さん")])

    def test_extract_without_subtitles_writes_none(self):
        out = self.dir / "inputs"
        got = extract(self.bare, out, audio_track=0, src_subs=None, tr_subs=None, clip=None)
        self.assertEqual((got["src_subs"], got["tr_subs"]), (None, None))
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["audio.opus", "audio.wav"])


if __name__ == "__main__":
    unittest.main()
