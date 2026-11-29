"""ASR timestamps are inherited, never acoustically refined or interpolated."""
import contextlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import langs, source_timing
from learnsubs.text import Cue, Word


def word(text):
    return Word(text, text, "", "", "")


class SourceTimingTests(unittest.TestCase):
    def test_default_section_runner_routes_by_supplied_subtitles_not_cached_transcripts(self):
        from learnsubs import extract, __main__ as runner
        cfg = {"sources": {"asr": {"lang": "fr", "src_sub_stream": None},
                           "native": {"lang": "fr", "src_subs": "native.srt"}},
               "sections": [{"name": "generated", "source": "asr"}, {"name": "provided", "source": "native"}]}
        with patch.object(extract, "load_config", return_value=cfg), \
                patch("sys.argv", ["learnsubs", "--only=align"]), \
                patch.object(source_timing, "asr_section") as asr, \
                patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(
                    make_aligner=lambda lang, remote=True: "aligner",
                    align_section=lambda *args: native.append(args))}):
            native = []
            runner.main()
        self.assertEqual(asr.call_args.args[0], Path("work/generated"))
        self.assertEqual(len(native), 1)
        self.assertEqual(native[0][1], Path("work/provided"))

    def test_the_section_runner_makes_one_aligner_a_language(self):
        # Japanese's aligner reads its words with a stream of its own (ctc/models.py for_language): it is not another
        # language's, though the model is the same
        from learnsubs import extract, __main__ as runner
        cfg = {"sources": {code: {"lang": code, "src_subs": f"{code}.srt"} for code in ("fr", "ja")},
               "sections": [{"name": "fr1", "source": "fr"}, {"name": "ja1", "source": "ja"},
                            {"name": "fr2", "source": "fr"}]}
        made, used = [], []
        with patch.object(extract, "load_config", return_value=cfg), \
                patch("sys.argv", ["learnsubs", "--only=align"]), \
                patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(
                    make_aligner=lambda lang, remote=True: made.append(lang.code) or f"{lang.code}'s aligner",
                    align_section=lambda aligner, d, lang, separate: used.append((d.name, aligner)))}):
            runner.main()
        self.assertEqual(made, ["fr", "ja"])
        self.assertEqual(used, [("fr1", "fr's aligner"), ("ja1", "ja's aligner"), ("fr2", "fr's aligner")])

    def test_a_transcript_the_aligner_timed_is_timed_by_the_section_runner_as_any_transcript(self):
        # Cantonese's (Lang.times "aligner"): its words were timed as it was transcribed (transcribe_section), and its
        # lines are timed from them as a French transcript's are, with no aligner made
        from learnsubs import extract, __main__ as runner
        cfg = {"sources": {"yue": {"lang": "yue", "src_sub_stream": None}, "fr": {"lang": "fr", "src_sub_stream": None}},
               "sections": [{"name": "cantonese", "source": "yue"}, {"name": "french", "source": "fr"}]}
        timed = []
        with patch.object(extract, "load_config", return_value=cfg), \
                patch("sys.argv", ["learnsubs", "--only=align"]), \
                patch.object(source_timing, "asr_section", lambda d, lang: timed.append(("asr_section", d.name))), \
                patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(
                    make_aligner=lambda lang, remote=True: timed.append("make_aligner"))}):
            runner.main()
        self.assertEqual(timed, [("asr_section", "cantonese"), ("asr_section", "french")])

    def test_local_makes_the_section_runner_time_a_transcript_s_words_on_this_machine(self):
        # Cantonese's words are timed by the aligner as it is transcribed (extract's transcript_srt, transcribe's
        # transcribe_section): with --local, on the CPU, as supplied subtitles are; else by the CTC app, made when
        # needed. A French transcript has its transcriber's times: no aligner either way.
        from learnsubs import extract, transcribe, __main__ as runner
        cfg = {"sources": {"yue": {"lang": "yue", "src_sub_stream": None, "movie": "m.mkv", "src_audio_stream": 1},
                           "fr": {"lang": "fr", "src_sub_stream": None, "movie": "m.mkv", "src_audio_stream": 1}},
               "sections": [{"name": "cantonese", "source": "yue", "start": 0, "end": 10},
                            {"name": "french", "source": "fr", "start": 0, "end": 10}]}
        for flags, want in (([], [None, None]), (["--local"], ["the aligner on the CPU", None])):
            for stage in ("extract", "transcribe"):
                with self.subTest(flags=flags, stage=stage), tempfile.TemporaryDirectory() as temp:
                    given = []
                    stub = SimpleNamespace(make_aligner=lambda lang, remote=True:
                                           "the aligner on the CPU" if not remote else "the aligner on the CTC app")
                    with patch.object(extract, "load_config", return_value=cfg), \
                            patch.object(transcribe, "load_config", return_value=cfg), \
                            patch.object(extract, "WORK", Path(temp)), patch.object(transcribe, "WORK", Path(temp)), \
                            patch.object(extract, "sh"), patch("sys.argv", ["learnsubs", f"--only={stage}", *flags]), \
                            patch.object(transcribe, "transcript_srt",
                                         lambda d, lang, prompt=None, aligner=None: given.append(aligner)), \
                            patch.object(transcribe, "transcribe_section",
                                         lambda d, lang, cues, aligner=None: given.append(aligner) or
                                         {"audio": "src_full.wav", "cost": 0.0}), \
                            patch.dict("sys.modules", {"learnsubs.align": stub}), patch("builtins.print"):
                        runner.main()
                    self.assertEqual(given, want)

    def test_split_and_joined_learner_words_inherit_complete_provider_intervals(self):
        units = [(Cue(1000, 4000, "ありがとうございます"), [word("ありがとう"), word("ございます")]),
                 (Cue(5000, 6000, "C'est"), [word("C'est")])]
        provider = [
            {"word": "ありがとうございます", "start": 1.1234, "end": 3.8765},
            {"word": "C'", "start": 5.1, "end": 5.2},
            {"word": "est", "start": 5.3, "end": 5.8},
        ]
        stats = source_timing.inherit_timestamps(units, provider)
        self.assertEqual([(w.start, w.end) for _, ws in units for w in ws],
                         [(1.1234, 3.8765), (1.1234, 3.8765), (5.1, 5.8)])
        self.assertEqual(stats["timed_words"], 3)

    def test_repeated_occurrences_and_split_provider_words_keep_their_owners(self):
        units = [(Cue(1000, 2000, "oui"), [word("oui")]),
                 (Cue(2000, 3000, "oui"), [word("oui")]),
                 (Cue(4000, 4500, "日本"), [word("日本")]),
                 (Cue(4500, 5000, "語"), [word("語")])]
        source_timing.inherit_timestamps(units, [
            {"word": "oui", "start": 1.1, "end": 1.8},
            {"word": "oui", "start": 2.1, "end": 2.8},
            {"word": "日本語", "start": 4., "end": 5.},
        ])
        self.assertEqual([(w.start, w.end) for _, ws in units for w in ws],
                         [(1.1, 1.8), (2.1, 2.8), (4., 5.), (4., 5.)])

    def test_ambiguous_missing_or_different_text_stays_untimed(self):
        units = [(Cue(0, 2000, "oui"), [word("oui")]),
                 (Cue(3000, 4000, "cat"), [word("cat")]),
                 (Cue(5000, 6000, "missing"), [word("missing")])]
        stats = source_timing.inherit_timestamps(units, [
            {"word": "oui", "start": .1, "end": .5},
            {"word": "oui", "start": 1., "end": 1.5},
            {"word": "dog", "start": 3., "end": 4.},
            {"word": "missing", "start": None, "end": None},
        ])
        self.assertTrue(all(w.start is None and w.end is None for _, ws in units for w in ws))
        self.assertEqual(stats["untimed_words"], 3)
        self.assertEqual(stats["invalid_provider_words"], 1)

    def test_letters_inside_another_asr_word_are_not_a_matching_occurrence(self):
        for cue_text, provider_text in (("he", "the"), ("oui", "fouine"), ("the", "there")):
            with self.subTest(cue=cue_text, provider=provider_text):
                units = [(Cue(0, 1000, cue_text), [word(cue_text)])]
                stats = source_timing.inherit_timestamps(units, [
                    {"word": provider_text, "start": .1, "end": .9}])
                self.assertEqual(stats["timed_words"], 0)
                self.assertIsNone(units[0][1][0].start)

    def test_unrelated_later_text_cannot_justify_a_partial_provider_token(self):
        units = [(Cue(0, 1000, "the"), [word("the")]), (Cue(5000, 6000, "re"), [word("re")])]
        stats = source_timing.inherit_timestamps(units, [{"word": "there", "start": .1, "end": .9}])
        self.assertEqual(stats["timed_words"], 0)

    def test_partial_match_inside_an_invalid_provider_interval_stays_untimed(self):
        units = [(Cue(0, 1000, "the"), [word("the")]), (Cue(0, 1000, "re"), [word("re")])]
        stats = source_timing.inherit_timestamps(units, [
            {"word": "start", "start": .1, "end": .2},
            {"word": "there", "start": None, "end": None},
            {"word": "end", "start": .8, "end": .9},
        ])
        self.assertEqual(stats["timed_words"], 0)
        self.assertEqual(stats["invalid_provider_words"], 1)

    def test_a_mismatched_continuation_cannot_justify_a_partial_token(self):
        units = [(Cue(0, 1000, "the"), [word("the")]), (Cue(0, 1000, "red"), [word("red")])]
        stats = source_timing.inherit_timestamps(units, [{"word": "there", "start": .1, "end": .9}])
        self.assertEqual(stats["timed_words"], 0)

    def test_events_are_not_speech_and_invalid_times_are_never_written(self):
        for bad in (float("nan"), float("inf"), -1, None):
            units = [(Cue(0, 1000, "bonjour"), [word("bonjour")])]
            stats = source_timing.inherit_timestamps(units, [
                {"word": "bonjour", "start": bad, "end": .8},
                {"word": "bonjour", "type": "audio_event", "start": .1, "end": .8},
            ])
            self.assertIsNone(units[0][1][0].start)
            self.assertEqual(stats["timed_words"], 0)

    # He Paki Taonga i a Māui E15 (Te Papa), Scribe's words at 0:49: Kāore e rite te kaitā ki taku waka, arā ki te waka
    # a Maui. Engari "Its size isn't equal to my waka, that is, Māui's waka. But". Its "e" starts and ends at 49.56 s
    # (Scribe gives no length to some particles), which had left the line's 15 words untimed.
    PAKI = [("Kāore", 49.18, 49.56), ("e", 49.56, 49.56), ("rite", 49.62, 49.88), ("te", 49.94, 50.06),
            ("kaitā", 50.1, 50.56), ("ki", 50.62, 50.72), ("taku", 50.78, 51.04), ("waka,", 51.08, 51.34),
            ("arā", 51.88, 52.14), ("ki", 52.56, 52.64), ("te", 52.7, 52.8), ("waka", 52.84, 53.16),
            ("a", 53.18, 53.26), ("Maui.", 53.32, 53.78), ("Engari", 54.46, 54.84)]

    def test_a_word_the_transcriber_gave_no_length_is_timed_at_its_instant_and_its_line_with_it(self):
        mi = langs.get("mi")
        text = "Kāore e rite te kaitā ki taku waka, arā ki te waka a Maui. Engari"
        units = [(Cue(49180, 54840, text), mi.tokenize(text))]
        stats = source_timing.inherit_timestamps(units, [{"word": w, "start": a, "end": b} for w, a, b in self.PAKI])
        self.assertEqual([(w.surface, w.start, w.end) for w in units[0][1]], self.PAKI)
        self.assertEqual(stats, {"timed_words": 15, "untimed_words": 0, "unmatched_cues": 0,
                                 "invalid_provider_words": 0})

    def test_a_word_of_no_length_where_two_lines_meet_belongs_to_the_line_that_says_it(self):
        # Te Karere 2022-03-02 (TVNZ) at 19:41: Mō tō mahi i tō mahi? "About your work?" ends at 1181.28 s, where
        # I muri i pā tērā tuāhuatanga ki aku hoa mahi o "After that situation befell my colleagues of" starts on its
        # "I", of no length (my English is approximate); and at 10:31, i tēnei- "in this-", two words of no length
        # together at the end of a line.
        mi = langs.get("mi")
        lines = [(1176750, 1181280, "Mō tō mahi i tō mahi?"),
                 (1181280, 1184360, "I muri i pā tērā tuāhuatanga ki aku hoa mahi o"),
                 (630000, 631240, "i tōku pūrongo i tēnei-")]
        units = [(Cue(a, b, text), mi.tokenize(text)) for a, b, text in lines]
        words = [("Mō", 1177.03, 1177.15), ("tō", 1177.17, 1177.31), ("mahi", 1177.37, 1177.57), ("i", 1177.61, 1177.65),
                 ("tō", 1177.71, 1177.85), ("mahi?", 1177.89, 1178.15), ("I", 1181.28, 1181.28),
                 ("muri", 1181.28, 1181.3799999999999), ("i", 1181.48, 1181.54), ("pā", 1181.66, 1181.86),
                 ("tērā", 1181.94, 1182.32), ("tuāhuatanga", 1182.3999999999999, 1183.22), ("ki", 1183.32, 1183.42),
                 ("aku", 1183.46, 1183.72), ("hoa", 1183.76, 1183.96), ("mahi", 1184.04, 1184.26), ("o", 1184.3, 1184.36),
                 ("i", 630.49, 630.51), ("tōku", 630.53, 630.75), ("pūrongo", 630.8100000000001, 631.19),
                 ("i", 631.21, 631.21), ("tēnei-", 631.21, 631.21)]
        stats = source_timing.inherit_timestamps(units, [{"word": w, "start": a, "end": b} for w, a, b in words])
        self.assertEqual(stats["untimed_words"], 0)
        self.assertEqual([(w.surface, w.start, w.end) for _, ws in units for w in ws], words)

    def test_a_line_framed_by_a_word_of_no_length_starts_or_ends_at_its_instant(self):
        # the Paki line as asr_section writes it: from its first word's start to its last's end (frames.by_words)
        for first, second, want in (("Kāore e", "rite te", [(49.18, 49.56), (49.62, 50.06)]),
                                    ("Kāore", "e rite te", [(49.18, 49.56), (49.56, 50.06)])):
            with self.subTest(first=first), tempfile.TemporaryDirectory() as tmp:
                d = Path(tmp)
                (d / "src.srt").write_text(f"1\n00:00:49,180 --> 00:00:49,600\n{first}\n\n"
                                           f"2\n00:00:49,560 --> 00:00:50,100\n{second}\n", encoding="utf-8")
                (d / "transcript.json").write_text(json.dumps({"model": "elevenlabs/scribe-v2", "words": [
                    {"word": w, "start": a, "end": b} for w, a, b in self.PAKI[:4]]}, ensure_ascii=False),
                    encoding="utf-8")
                with patch("builtins.print"):
                    source_timing.asr_section(d, langs.get("mi"))
                cues = json.loads((d / "src_aligned.json").read_text(encoding="utf-8"))["cues"]
                self.assertEqual([(c["start"], c["end"]) for c in cues], want)

    def test_file_output_preserves_cues_readings_and_provenance_without_the_aligner(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nBonjour\n", encoding="utf-8")
            (d / "transcript.json").write_text(json.dumps({
                "model": "elevenlabs/scribe-v2", "words": [{"word": "Bonjour", "start": 1.12, "end": 1.83}],
                "segments": [{"text": "Bonjour", "start": 1, "end": 2}],
            }))
            with patch.dict("sys.modules", {"learnsubs.align": None, "learnsubs.ctc.engine": None}):
                source_timing.asr_section(d, langs.get("fr"))
            result = json.loads((d / "src_aligned.json").read_text())
            self.assertEqual(result["timing"]["method"], "asr")
            self.assertEqual(result["timing"]["model"], "elevenlabs/scribe-v2")
            self.assertEqual(len(result["timing"]["transcript_sha256"]), 64)
            self.assertEqual(result["cues"][0]["offset"], 0)
            # The line runs from its first word to its last (frames.by_words), where its segment ran from 1 s to 2 s.
            self.assertEqual((result["cues"][0]["start"], result["cues"][0]["end"]), (1.12, 1.83))
            self.assertEqual(result["cues"][0]["words"][0]["start"], 1.12)
            self.assertEqual(result["cues"][0]["words"][0]["end"], 1.83)
            from learnsubs.transcribe import compare
            summary, _ = compare(d, langs.get("fr"))
            self.assertIsNone(summary["mean_align_conf"])
            json.dumps(summary, allow_nan=False)


class ByCharacterTests(unittest.TestCase):
    """A Cantonese transcript's words were timed by the aligner inside each chunk before the film's own words were
    known (align.chunk_words, then vocab.py): the film's tokenizer may cut a word out of a timed one (a guess cut by its
    verdict or by the free rule: 嚟拍檔 "come + partner" to 嚟|拍檔), which takes its characters' share of its time."""

    def test_a_word_of_han_characters_is_one_a_character_sharing_its_interval_in_equal_parts(self):
        words = [{"word": "機嚟", "start": 1.0, "end": 1.4, "score": 0.8},
                 {"word": "show", "start": 1.4, "end": 1.9, "score": None}]
        self.assertEqual(source_timing.by_character(words), [
            {"word": "機", "start": 1.0, "end": 1.2, "score": 0.8},
            {"word": "嚟", "start": 1.2, "end": 1.4, "score": 0.8},
            {"word": "show", "start": 1.4, "end": 1.9, "score": None}])

    def test_a_mark_stays_with_the_character_before_it_and_the_last_piece_ends_at_the_word_s_end(self):
        # 靚仔。 "handsome guy."
        self.assertEqual(source_timing.by_character([{"word": "靚仔。", "start": 0.25, "end": 0.75, "score": None}]),
                         [{"word": "靚", "start": 0.25, "end": 0.5, "score": None},
                          {"word": "仔。", "start": 0.5, "end": 0.75, "score": None}])
        # three characters: the last piece ends at the word's end exactly, whatever the arithmetic gives
        pieces = source_timing.by_character([{"word": "「司機嚟", "start": 0.1, "end": 0.4, "score": 0.7}])
        self.assertEqual([p["word"] for p in pieces], ["「司", "機", "嚟"])  # a mark before the first goes with it
        self.assertEqual((pieces[0]["start"], pieces[-1]["end"]), (0.1, 0.4))
        self.assertEqual([p["end"] for p in pieces[:-1]], [p["start"] for p in pieces[1:]])
        self.assertTrue(all(p["start"] < p["end"] for p in pieces))

    def test_a_word_of_one_character_latin_or_without_valid_times_is_as_it_was(self):
        # 啊？ a particle "huh?"; 佢哋 "they" with no times; OK㗎 Latin and Han together
        words = [{"word": "啊？", "start": 1.0, "end": 1.2, "score": 0.5},
                 {"word": "佢哋", "start": None, "end": None, "score": None},
                 {"word": "佢哋", "start": 2.0, "end": 1.9, "score": 0.1},
                 {"word": "OK㗎", "start": 2.0, "end": 2.5, "score": 0.3},
                 {"word": "3:15", "start": 3.0, "end": 3.5, "score": 0.3}]
        self.assertEqual(source_timing.by_character(json.loads(json.dumps(words))), words)

    def test_a_word_of_no_length_is_cut_into_characters_at_its_instant(self):
        # as inherit_timestamps takes it (a word starting where it ends is timed there): 佢哋 "they"
        self.assertEqual(source_timing.by_character([{"word": "佢哋", "start": 2.0, "end": 2.0, "score": 0.1}]),
                         [{"word": "佢", "start": 2.0, "end": 2.0, "score": 0.1},
                          {"word": "哋", "start": 2.0, "end": 2.0, "score": 0.1}])

    def write_transcript(self, d, lines, words):
        (d / "src.srt").write_text("".join(f"{k + 1}\n00:00:0{a},000 --> 00:00:0{b},000\n{text}\n\n"
                                           for k, (a, b, text) in enumerate(lines)), encoding="utf-8")
        (d / "transcript.json").write_text(json.dumps({"model": "qwen3-asr-flash", "words": words, "segments": [
            {"text": "".join(t for _, _, t in lines), "start": 0, "end": 9}]}, ensure_ascii=False), encoding="utf-8")

    # 佢係咪的士司機嚟㗎？ "Is he a taxi driver?", PyCantonese's words as the aligner timed them (司機 "driver" broken,
    # 機嚟 guessed); 我哋走啦。 "Let's go."
    LINES = [(0, 3, "佢係咪的士司機嚟㗎？"), (3, 5, "我哋走啦。")]
    TIMED = [("佢", 0.5, 0.75), ("係", 0.75, 1.0), ("咪", 1.0, 1.25), ("的士", 1.25, 1.75), ("司", 1.75, 2.0),
             ("機嚟", 2.0, 2.5), ("㗎？", 2.5, 2.75), ("我哋", 3.25, 3.75), ("走啦。", 3.75, 4.25)]

    def cantonese(self, d, lang):
        self.write_transcript(d, self.LINES,
                              [{"word": w, "start": a, "end": b, "score": 0.5} for w, a, b in self.TIMED])
        with patch("builtins.print"):
            source_timing.asr_section(d, lang)
        return json.loads((d / "src_aligned.json").read_text(encoding="utf-8"))

    def test_a_word_the_film_s_tokenizer_cuts_out_of_a_timed_word_takes_its_characters_share(self):
        from dataclasses import replace
        from learnsubs.langs import yue
        film = replace(langs.in_script(langs.get("yue"), "Hant"), tokenize=yue.knowing({}, {"機嚟": ["機", "嚟"]}))
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        cues = self.cantonese(d, film)["cues"]
        words = [(w["surface"], w["start"], w["end"]) for line in cues for w in line["words"]]
        # 機嚟 cut by its verdict, and 走啦 "go (particle)", a guess the model gave no verdict on, cut by the free rule
        # (yue.unglued): each half of the timed word's interval
        self.assertEqual(words, [("佢", 0.5, 0.75), ("係", 0.75, 1.0), ("咪", 1.0, 1.25), ("的士", 1.25, 1.75),
                                 ("司", 1.75, 2.0), ("機", 2.0, 2.25), ("嚟", 2.25, 2.5), ("㗎？", 2.5, 2.75),
                                 ("我哋", 3.25, 3.75), ("走", 3.75, 4.0), ("啦。", 4.0, 4.25)])
        starts = [a for _, a, _ in words]
        self.assertEqual(len(set(starts)), len(starts))  # no two words share a start

    def test_where_the_film_s_words_are_the_timed_words_nothing_moves(self):
        lang = langs.in_script(langs.get("yue"), "Hant")
        made = []
        for split in (True, False):
            d = Path(self.enterContext(tempfile.TemporaryDirectory()))
            with contextlib.ExitStack() as stack:
                if not split:
                    stack.enter_context(patch.object(source_timing, "by_character", lambda words: words))
                self.cantonese(d, lang)
            made.append((d / "src_aligned.json").read_bytes())
        self.assertEqual(made[0], made[1])

    def test_a_line_of_one_character_is_found_at_its_own_word_not_inside_a_neighbour_s(self):
        """The Last Dance 2153-2453 s (work/chinese-varieties-4c/runs/ld2-4c, job 1), lines 97 and 98 and their words as
        the aligner timed them: 我死梗啊！ "I'm dead for sure!", then 係。 "Yes." The next line is made 係咪呀？ "isn't
        it?", its first word starting where line 98's cue ends, as a neighbour's word does in the windows of 24 to 50
        lines a film (the three real transcripts of task 6). 係 of 係咪 is a character of a timed word, not a word:
        the line is found at its own word, as with whole words, and 係咪's words still take their characters' share."""
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (d / "src.srt").write_text("1\n00:04:36,965 --> 00:04:39,850\n我死梗啊！\n\n"
                                   "2\n00:04:39,850 --> 00:04:40,458\n係。\n\n"
                                   "3\n00:04:40,458 --> 00:04:41,500\n係咪呀？\n\n", encoding="utf-8")
        timed = [("我", 278.266, 278.486, 0.982), ("死梗", 278.486, 279.166, 0.715), ("啊！", 279.166, 279.186, 0.735),
                 ("係。", 280.247, 280.287, 0.0), ("係咪", 280.458, 280.758, 0.5), ("呀？", 280.758, 280.958, 0.5)]
        (d / "transcript.json").write_text(json.dumps({"words": [
            {"word": w, "start": a, "end": b, "score": s} for w, a, b, s in timed]}, ensure_ascii=False),
            encoding="utf-8")
        with patch("builtins.print"):
            source_timing.asr_section(d, langs.in_script(langs.get("yue"), "Hant"))
        result = json.loads((d / "src_aligned.json").read_text(encoding="utf-8"))
        self.assertEqual(result["timing"]["unmatched_cues"], 0)
        self.assertEqual([[(w["surface"], w["start"], w["end"]) for w in line["words"]] for line in result["cues"]],
                         [[("我", 278.266, 278.486), ("死梗", 278.486, 279.166), ("啊！", 279.166, 279.186)],
                          [("係。", 280.247, 280.287)],
                          [("係", 280.458, 280.608), ("咪", 280.608, 280.758), ("呀？", 280.758, 280.958)]])

    def test_pieces_whose_letters_are_not_the_words_are_not_used(self):
        # 我哋走啦。 "Let's go.": pieces of other words (here, of 我哋 alone) leave every word its own word's times
        words = [{"word": "我哋", "start": 1.0, "end": 1.4}, {"word": "走啦。", "start": 1.4, "end": 1.8}]
        units = [(Cue(1000, 2000, "我哋走啦。"), [word("我哋"), word("走"), word("啦。")])]
        source_timing.inherit_timestamps(units, words, source_timing.by_character(words[:1]))
        self.assertEqual([(w.start, w.end) for _, ws in units for w in ws], [(1.0, 1.4), (1.4, 1.8), (1.4, 1.8)])
        source_timing.inherit_timestamps(units, words, source_timing.by_character(words))
        self.assertEqual([(w.start, w.end) for _, ws in units for w in ws], [(1.0, 1.4), (1.4, 1.6), (1.6, 1.8)])

    def test_a_transcript_with_times_of_its_own_is_never_cut_into_characters(self):
        # 我們走吧。 "Let's go." in Mandarin, its transcriber's words with their own times
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.write_transcript(d, [(0, 2, "我們走吧。")], [{"word": "我們", "start": 0.5, "end": 0.9},
                                                       {"word": "走吧。", "start": 0.9, "end": 1.4}])
        with patch.object(source_timing, "by_character", side_effect=AssertionError("cut")), patch("builtins.print"):
            source_timing.asr_section(d, langs.get("zh"))
        cues = json.loads((d / "src_aligned.json").read_text(encoding="utf-8"))["cues"]
        # jieba cuts 走吧 "go (particle)" in two: each shares its transcriber's word's whole interval, as before
        self.assertEqual([(w["surface"], w["start"], w["end"]) for w in cues[0]["words"]],
                         [("我們", 0.5, 0.9), ("走", 0.9, 1.4), ("吧。", 0.9, 1.4)])


def heard(text, start, step=0.2):
    """The transcriber's words for `text`, a character each (as it gives Chinese), `step` s apart; marks have none."""
    letters = [c for c in text if c.isalnum()]
    return [{"word": c, "start": round(start + k * step, 3), "end": round(start + k * step + 0.08, 3)}
            for k, c in enumerate(letters)]


class RespellTests(unittest.TestCase):
    """A transcript line whose name is written another way (vocab.py): the transcriber's words under it are rewritten
    with it, so the line's words still find their times. Lines of Link Click S01E02's transcript: the transcriber
    wrote Lin Zhen as 林真, 林震, 林珍 and 林臻."""

    def test_the_words_under_the_line_are_rewritten_and_keep_their_times(self):
        words = heard("林震，可真有你的。", 1082.4) + heard("林震", 1090.0)  # You're a genius, Lin Zhen!
        before = [(w["start"], w["end"]) for w in words]
        self.assertTrue(source_timing.respell(words, 1082395, 1087033, "林震，可真有你的。", "林真，可真有你的。"))
        self.assertEqual("".join(w["word"] for w in words), "林真可真有你的林震")  # the later line's 林震 is its own
        self.assertEqual([(w["start"], w["end"]) for w in words], before)
        units = [(Cue(1082395, 1087033, "林真，可真有你的。"), [word("林真，"), word("可"), word("真"), word("有"), word("你"), word("的。")])]
        stats = source_timing.inherit_timestamps(units, words)
        self.assertEqual((stats["timed_words"], stats["untimed_words"]), (6, 0))
        self.assertEqual((units[0][1][0].start, units[0][1][0].end), (1082.4, 1082.68))

    def test_a_word_of_several_letters_is_rewritten_in_place(self):
        words = [{"word": "林震，", "start": 712.76, "end": 713.0}]
        self.assertTrue(source_timing.respell(words, 712760, 713040, "林震，", "林真，"))
        self.assertEqual(words, [{"word": "林真，", "start": 712.76, "end": 713.0}])

    def test_a_line_not_written_once_in_the_words_under_it_changes_nothing(self):
        twice = heard("林震", 712.76, step=0.05) + heard("林震", 712.9, step=0.05)
        missing = heard("林真", 712.76)
        for words in (twice, missing, []):
            was = json.dumps(words)
            self.assertFalse(source_timing.respell(words, 712760, 713040, "林震，", "林真，"))
            self.assertEqual(json.dumps(words), was)

    def test_only_a_text_of_as_many_letters_can_take_its_place(self):
        words = heard("林震", 712.76)
        self.assertFalse(source_timing.respell(words, 712760, 713040, "林震，", "林真真，"))
        self.assertFalse(source_timing.respell(words, 712760, 713040, "林震，", "林震。"))  # nothing to rewrite
        self.assertEqual("".join(w["word"] for w in words), "林震")


if __name__ == "__main__":
    unittest.main()
