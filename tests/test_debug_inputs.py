"""The debugger's inputs (learnsubs/debug/inputs.py): a film's tracks as ffprobe reads them, the site's choice among
them (chooseTracks, through node), and the audio and subtitles a job would be given, on films ffmpeg makes here."""
import json
import shutil
import subprocess
import tempfile
import unittest
import wave
from array import array
from pathlib import Path
from unittest import mock

from learnsubs.debug import inputs
from learnsubs.debug.inputs import WEB, choose, extract, probe

HAS_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
HAS_NODE = bool(shutil.which("node")) and (WEB / "node_modules" / "tsx").exists()

JA = [(1000, 1800, "いち"), (2500, 3500, "に"), (4000, 4800, "さん"), (5500, 5900, "よん")]
EN = [(500, 1500, "SIGN ONE"), (4500, 5500, "SIGN TWO")]


def srt(cues):
    def stamp(ms):
        return f"00:00:{ms // 1000:02d},{ms % 1000:03d}"
    return "".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n" for i, (a, b, text) in enumerate(cues, 1))


# The test films' audio is PCM, which has no encoder priming, so their timestamps are the ones written on any ffmpeg.
# An AAC film starts 1024 samples early, and older ffmpeg builds shift the whole film to make that non-negative, which
# moves its subtitles too: test_extract_keeps_an_aac_films_audio_and_subtitles_together checks that case by agreement.
PCM = ("-c:a", "pcm_s16le")
FRAME_MS = 1024 / 44100 * 1000  # one AAC frame at 44.1 kHz


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def sound_starts_ms(wav):
    """Where the first loud sample of a 16-bit mono WAV is."""
    with wave.open(str(wav)) as w:
        samples = array("h", w.readframes(w.getnframes()))
        return next(i for i, v in enumerate(samples) if abs(v) > 1000) * 1000 / w.getframerate()


def cues(path):
    import pysubs2
    return [(e.start, e.end, e.text) for e in pysubs2.load(str(path))]


def cues_of(text):
    import pysubs2
    return [e.text for e in pysubs2.SSAFile.from_string(text)]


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
               *PCM, "-c:s", "srt",
               "-metadata:s:a:0", "language=jpn", "-metadata:s:a:1", "language=eng",
               "-metadata:s:s:0", "language=jpn", "-metadata:s:s:1", "language=eng", "-metadata:s:s:1", "title=Signs",
               self.film)
        self.bare = self.dir / "bare.mkv"
        ffmpeg("-f", "lavfi", "-i", "sine=duration=6", *PCM, self.bare)

    def test_probe_numbers_each_kind_of_track_from_0_with_its_language_and_flags(self):
        tracks = probe(self.film)
        self.assertAlmostEqual(tracks["duration_ms"], 6000, delta=100)
        self.assertEqual([(a["number"], a["language"], a["codec"]) for a in tracks["audio"]], [(0, "jpn", "pcm_s16le"), (1, "eng", "pcm_s16le")])
        self.assertEqual([(t["number"], t["language"], t["name"], t["supported"]) for t in tracks["text"]],
                         [(0, "jpn", "", True), (1, "eng", "Signs", True)])
        self.assertEqual(set(tracks["audio"][0]), {"number", "language", "name", "isDefault", "original", "commentary", "description", "codec", "start_ms"})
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
        # Known to be a Japanese work, its Japanese audio is no dub.
        chosen = choose(probe(self.film), native="en", learning="ja", originals=["ja"])
        self.assertEqual((chosen["srcSubs"]["value"], chosen["srcSubs"]["rule"]), (0, "only-plain"))
        given = choose(probe(self.film), native="en", learning="ja", lang="en")
        self.assertEqual((given["lang"]["value"], given["lang"]["rule"], given["audioTrack"]["value"]), ("en", "given", 1))

    @unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
    def test_choose_on_untagged_audio_without_subtitles_has_no_subtitles(self):
        chosen = choose(probe(self.bare), native="en", learning="ja")
        self.assertEqual((chosen["lang"]["value"], chosen["lang"]["rule"], chosen["audioTrack"]["value"]), ("ja", "untagged-learning", 0))
        self.assertIsNone(chosen["srcSubs"]["value"])
        self.assertIsNone(chosen["trSubs"]["value"])

    def written_cantonese_film(self):
        """A Cantonese film as Hong Kong releases tag one: audio `chi` titled 粤语 "Cantonese", and one subtitle track
        tagged `chi`, untitled, whose text is written Cantonese in traditional characters."""
        lines = ["我唔知你想點。", "但係而家唔係時候。", "佢哋都喺度。", "你食咗飯未呀？"]
        # "I don't know what you want." "But now is not the time." "They are all here." "Have you eaten yet?"
        # Enough of them for the text to say what it is in (languageFromText reads none from six lines).
        (self.dir / "yue.srt").write_text(srt([(i * 250, i * 250 + 200, lines[i % 4]) for i in range(24)]),
                                          encoding="utf-8")
        film = self.dir / "cantonese.mkv"
        ffmpeg("-f", "lavfi", "-i", "sine=duration=6", "-i", self.dir / "yue.srt", "-map", "0", "-map", "1", *PCM,
               "-c:s", "srt", "-metadata:s:a:0", "language=chi", "-metadata:s:a:0", "title=粤语",
               "-metadata:s:s:0", "language=chi", film)
        return film

    def test_texts_reads_every_text_track_and_leaves_out_what_it_cannot(self):
        texts = inputs.texts(self.film, probe(self.film))
        self.assertEqual(sorted(texts), [0, 1])
        self.assertEqual(cues_of(texts[0]), [t for _, _, t in JA])
        self.assertEqual(cues_of(texts[1]), [t for _, _, t in EN])
        tracks = probe(self.film)
        tracks["text"][1] |= {"codec": "hdmv_pgs_subtitle", "supported": False}  # an image track isn't read
        self.assertEqual(sorted(inputs.texts(self.film, tracks)), [0])
        # A track ffmpeg can't extract fails the one pass: each is then extracted alone, and that one left out.
        tracks = probe(self.film)
        tracks["text"].append({**tracks["text"][1], "number": 5})
        self.assertEqual(sorted(inputs.texts(self.film, tracks)), [0, 1])
        self.assertEqual(inputs.texts(self.bare, probe(self.bare)), {})

    @unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
    def test_choose_reads_a_chinese_tracks_text_as_the_get_page_does(self):
        film = self.written_cantonese_film()
        tracks = probe(film)
        # By its tag alone, the track is written Chinese: a Cantonese film's translation, and it is transcribed.
        chosen = choose(tracks, native="en", learning=None)
        self.assertEqual((chosen["lang"]["value"], chosen["srcSubs"]["value"]), ("yue", None))
        self.assertEqual((chosen["trSubs"]["value"], chosen["trSubs"]["rule"]), (0, "written-chinese"))
        # Its text says written Cantonese: the spoken line, as the Get page takes it once it has read the track.
        chosen = choose(tracks, native="en", learning=None, texts=inputs.texts(film, tracks))
        self.assertEqual((chosen["srcSubs"]["value"], chosen["srcSubs"]["rule"]), (0, "only-plain"))
        self.assertEqual(chosen["srcSubs"]["considered"], [{"number": 0, "score": None, "note": "plain"}])
        self.assertEqual((chosen["trSubs"]["value"], chosen["trSubs"]["rule"]), (None, "none"))

    @unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
    def test_choose_takes_what_wikidata_states_and_where_the_work_was_made(self):
        # The Last Dance's copy (work/chinese-support/media/last-dance.mka, by ffprobe): audio `chi` titled 粤语
        # "Cantonese" and 国语 "Mandarin"; subtitles `chi` titled 简体 "simplified" and 繁体 "traditional".
        track = lambda n, name: {"number": n, "language": "chi", "name": name, "isDefault": True, "commentary": False,
                                 "description": False}
        tracks = {"audio": [track(0, "粤语") | {"original": False}, track(1, "国语") | {"original": False}],
                  "text": [track(0, "简体") | {"isForced": False, "supported": True},
                           track(1, "繁体") | {"isForced": False, "supported": True}]}
        # Cantonese and Mandarin audio and nothing known of the work: Chinese and Cantonese count as one language, so
        # neither is judged a dub; with another language's audio as well (English), they are.
        self.assertFalse(choose(tracks, native="en", learning=None)["dub"])
        english = track(2, "English") | {"language": "eng", "original": False}
        self.assertTrue(choose(tracks | {"audio": tracks["audio"] + [english]}, native="en", learning=None)["dub"])
        # Wikidata states Cantonese (P364 Q7033959, Yue Chinese): the Cantonese track is the original; Mandarin isn't.
        chosen = choose(tracks, native="en", learning=None, stated=["yue"])
        self.assertEqual((chosen["lang"]["value"], chosen["audioTrack"]["value"], chosen["dub"]), ("yue", 0, False))
        self.assertEqual((chosen["trSubs"]["value"], chosen["trSubs"]["rule"]), (1, "written-chinese"))
        self.assertTrue(choose(tracks, native="en", learning=None, stated=["cmn"])["dub"])
        # Of a simplified and a traditional track, the spoken line of a Mandarin film is in its country's script.
        mandarin = lambda **known: choose(tracks, native="en", learning="zh", lang="zh", originals=["zh"], **known)["srcSubs"]
        self.assertEqual((mandarin()["value"], mandarin()["rule"]), (0, "simplified"))
        hong_kong = mandarin(made_in=["Q8646"])
        self.assertEqual((hong_kong["value"], hong_kong["rule"]), (1, "traditional"))

    def test_extract_cuts_a_clip_so_it_starts_at_0(self):
        out = self.dir / "inputs"
        got = extract(self.film, out, audio_track=0, src_subs=0, tr_subs=1, clip=(2, 5))
        self.assertEqual(got, {"audio": out / "audio.opus", "src_subs": out / "src.subs", "tr_subs": out / "tr.subs",
                               "duration_ms": got["duration_ms"], "audio_start_ms": 0})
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

    def test_extract_pads_a_late_audio_track_to_the_films_start_so_it_meets_the_subtitles(self):
        # A silent track from 0 and a tone that starts 500 ms in, with a cue said at 500 ms.
        (self.dir / "late.srt").write_text(srt([(500, 1500, "now")]), encoding="utf-8")
        late = self.dir / "late.mkv"
        ffmpeg("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-itsoffset", "0.5", "-f", "lavfi",
               "-i", "sine=frequency=440:duration=3", "-i", self.dir / "late.srt",
               "-map", "0", "-map", "1", "-map", "2", "-t", "4", *PCM, "-c:s", "srt", late)
        self.assertEqual([a["start_ms"] for a in probe(late)["audio"]], [0, 500])
        got = extract(late, self.dir / "whole", audio_track=1, src_subs=0, tr_subs=None, clip=None)
        self.assertEqual(got["audio_start_ms"], 500)
        [(cue, _, _)] = cues(got["src_subs"])
        self.assertAlmostEqual(sound_starts_ms(self.dir / "whole" / "audio.wav"), cue, delta=30)
        got = extract(late, self.dir / "clip", audio_track=1, src_subs=0, tr_subs=None, clip=(0.2, 2))
        [(cue, _, _)] = cues(got["src_subs"])
        self.assertEqual(cue, 300)
        self.assertAlmostEqual(sound_starts_ms(self.dir / "clip" / "audio.wav"), cue, delta=30)

    def test_extract_keeps_an_aac_films_audio_and_subtitles_together(self):
        # A tone from 1 s with a cue at 1 s. ffmpeg 9 marks AAC's priming (CodecDelay) and keeps the cue at 1000; older
        # builds shift the film by the priming, the cue to 1023 and the sound with it. The ADTS remux lays a film out
        # that way here: its audio has no priming marked, so it plays from 0 with the tone 23 ms in, and its cue is
        # moved by as much. Either way, sound and cue must agree to well within a frame.
        (self.dir / "one.srt").write_text(srt([(1000, 2000, "now")]), encoding="utf-8")
        tone = ("-f", "lavfi", "-i", "aevalsrc=if(gte(t\\,1)\\,0.25*sin(2*PI*440*t)\\,0):s=44100:d=4")
        aac, adts, shifted = self.dir / "aac.mkv", self.dir / "tone.aac", self.dir / "shifted.mkv"
        ffmpeg(*tone, "-i", self.dir / "one.srt", "-map", "0", "-map", "1", "-c:a", "aac", "-c:s", "srt", aac)
        ffmpeg(*tone, "-c:a", "aac", adts)
        ffmpeg("-i", adts, "-itsoffset", str(FRAME_MS / 1000), "-i", self.dir / "one.srt", "-map", "0", "-map", "1",
               "-c", "copy", shifted)
        for film in (aac, shifted):
            with self.subTest(film=film.name):
                out = self.dir / film.stem
                got = extract(film, out, audio_track=0, src_subs=0, tr_subs=None, clip=None)
                [(cue, _, _)] = cues(got["src_subs"])
                self.assertAlmostEqual(sound_starts_ms(out / "audio.wav"), cue, delta=FRAME_MS / 2)
                got = extract(film, out, audio_track=0, src_subs=0, tr_subs=None, clip=(0.5, 3))
                [(cue, _, _)] = cues(got["src_subs"])
                self.assertAlmostEqual(sound_starts_ms(out / "audio.wav"), cue, delta=FRAME_MS / 2)

    def test_extract_refuses_a_track_it_does_not_have_or_cannot_read(self):
        out = self.dir / "inputs"
        with self.assertRaisesRegex(ValueError, "no subtitle track 2"):
            extract(self.film, out, audio_track=0, src_subs=2, tr_subs=None, clip=None)
        with self.assertRaisesRegex(ValueError, "no audio track 2"):
            extract(self.film, out, audio_track=2, src_subs=None, tr_subs=None, clip=None)
        pictures = probe(self.film)
        pictures["text"][1] |= {"codec": "hdmv_pgs_subtitle", "supported": False}
        with mock.patch.object(inputs, "probe", return_value=pictures), \
                self.assertRaisesRegex(ValueError, "subtitle track 1 is hdmv_pgs_subtitle"):
            extract(self.film, out, audio_track=0, src_subs=0, tr_subs=1, clip=None)
        self.assertFalse(out.exists())

    def test_extract_without_subtitles_writes_none(self):
        out = self.dir / "inputs"
        got = extract(self.bare, out, audio_track=0, src_subs=None, tr_subs=None, clip=None)
        self.assertEqual((got["src_subs"], got["tr_subs"]), (None, None))
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["audio.opus", "audio.wav"])


if __name__ == "__main__":
    unittest.main()
