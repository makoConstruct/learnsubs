"""The notes on words that play several roles, in the languages of translations (langs/noted.py): what is wrong with a
language's file, what it is behind in, which of its notes are told, and every file there is."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs import langs
from learnsubs.langs import noted

LE = noted.english()["zh"]["了"]  # [completed] — ...; [new situation] — ..., which is [completed] (终于找到了)
# a note of four words and a label, as 就's was: the tests' own, whatever the language's is now
JIU = ("then — for what follows (你去我就去, 那就走吧); just — limiting (就这些, 就一个); exactly — pinning down (就在这儿, 就是他); "
       "already — for sooner than expected (三岁就会); [emphasis] — for a stance stressed (我就不去)")


def german_le(**changed):
    told = {"first": "[abgeschlossen]", "first_when": "zwischen einem Verb und dem, was ihm im Satz folgt, für eine ausgeführte Handlung (哭了一晚, 做了什么)",
            "second": "[neue Lage]", "second_when": "als letztes Wort eines Satzes, dafür, wie die Dinge jetzt stehen, mit 别 oder 不 nicht mehr, mit 太 zu sehr "
            "(知道了, 懂了, 好多年了, 别吃了, 太贵了), außer die Zeile berichtet nur, dass etwas getan wurde, das ist [abgeschlossen] (终于找到了)"} | changed
    return {"en": LE, "roles": [[told["first"], told["first_when"]], [told["second"], told["second_when"]]]}


class EnglishNotesTest(unittest.TestCase):
    def test_the_spoken_languages_notes_are_read_from_their_modules(self):
        self.assertEqual({code: "".join(notes) for code, notes in noted.english().items()},
                         {"zh": "的了吧呢就才都还", "yue": "嘅㗎啊啦咯喎啫嘛呢嚟", "ja": "のにがとでもか"})
        self.assertEqual(noted.english()["ja"]["が"], langs.get("ja").noted(["が"])["が"])

    def test_a_note_is_its_roles_each_a_gloss_a_dash_and_when(self):
        self.assertEqual([gloss for gloss, _ in noted.roles(JIU)], ["then", "just", "exactly", "already", "[emphasis]"])
        self.assertEqual(noted.note(noted.roles(JIU)), JIU)
        self.assertEqual(noted.note(noted.roles(LE)), LE)

    def test_every_spoken_language_s_notes_are_in_the_form_a_request_can_be_told(self):
        # whatever spoken language brings notes: a gloss that is a label in square brackets or plain words (no slash
        # between alternatives, no quotation marks: each was copied into answers), a spaced dash, and when
        for spoken, notes in noted.english().items():
            for word, own in notes.items():
                for role in own.split("; "):
                    with self.subTest(spoken=spoken, word=word, role=role):
                        self.assertRegex(role, r"^(\[[a-z -]+\]|[a-z][a-z -]*) — \S")
                        self.assertEqual(role.count(" — "), 1)

    def test_a_role_is_one_use_and_the_roles_of_one_gloss_are_told_as_one(self):
        # a particle that marks a case has a label for each use, not a word of the translation's language
        ni = noted.english()["ja"]["に"]
        self.assertEqual([gloss for gloss, _ in noted.roles(ni)],
                         ["[destination]", "[recipient]", "[source]", "[result]", "[target]", "[location]", "[time]", "[agent]",
                          "[deadline]", "[purpose]", "[adverb]", "although", "[regret]"])
        # a word that English has for two uses is two roles, told once with both
        dou = noted.english()["zh"]["都"]
        self.assertEqual([gloss for gloss, _ in noted.roles(dou)], ["all", "all", "any", "even", "not even", "already"])
        told = noted.note(noted.roles(dou))
        self.assertTrue(told.startswith("all — summing up the people or things named before it (我们都去, 这些都是), after a "
                                        "question word, for every one there could be (什么都吃, 谁都知道); any — "))
        # roles of one gloss are one wherever they stand, where the first of them is: a language's own glosses decide
        self.assertEqual(noted.note([["en", "a"], ["con", "b"], ["en", "c"]]), "en — a, c; con — b")
        self.assertEqual(noted.note([["-에", "a"], ["-에게", "b"], ["-이/가", "c"], ["-에", "d"], ["-에", "e"]]),
                         "-에 — a, d, e; -에게 — b; -이/가 — c")


class ProblemsTest(unittest.TestCase):
    def wrong(self, entry, code="de", own=LE):
        return noted.entry_problems(code, own, entry)

    def test_a_note_written_role_for_role_has_nothing_wrong(self):
        self.assertEqual(self.wrong(german_le()), [])

    def test_roles_must_be_a_gloss_and_when_for_each_english_role(self):
        self.assertEqual(self.wrong({"en": LE}), ["no list of roles"])
        self.assertEqual(self.wrong({"roles": [["[a]"]]}), ["a role is not [gloss, when]"])
        self.assertEqual(self.wrong({"roles": german_le()["roles"][:1]}), ["1 roles, the English note has 2"])
        self.assertEqual(self.wrong(german_le(first=" ")), ["role 0: empty"])

    def test_a_label_stays_a_label_and_a_word_a_word(self):
        self.assertEqual(self.wrong(german_le(first="abgeschlossen")),
                         ["role 0: 'abgeschlossen' is not a label in square brackets, unlike '[completed]'"])
        roles = [["[dann]", "x (你去我就去, 那就走吧)"], ["nur", "x (就这些, 就一个)"], ["genau", "x (就在这儿, 就是他)"],
                 ["schon [früh]", "x (三岁就会)"], ["[Betonung]", "x (我就不去)"]]
        self.assertEqual(self.wrong({"roles": roles}, own=JIU),
                         ["role 0: '[dann]' is a label in square brackets, unlike 'then'",
                          "role 3: 'schon [früh]' is a label in square brackets, unlike 'already'"])

    def test_the_marks_a_note_is_told_with_are_refused(self):
        for changed in ({"second": "[neue; Lage]"}, {"second": "[neue — Lage]"}, {"second": "[neue\nLage]"}):
            with self.subTest(changed=changed):
                self.assertEqual(self.wrong(german_le(**changed)),
                                 ["role 1: a line break, a semicolon or a dash between spaces, which a note is told with"])
        for changed in ({"first_when": german_le()["roles"][0][1].replace(", für", "; für")},
                        {"first_when": german_le()["roles"][0][1].replace(", für", " — für")},
                        {"first_when": german_le()["roles"][0][1].replace(", für", "\nfür")}):
            with self.subTest(changed=changed):
                self.assertEqual(self.wrong(german_le(**changed)),
                                 ["role 0: a line break, a semicolon or a dash between spaces, which a note is told with"])

    def test_every_example_is_kept_as_it_is(self):
        when = german_le()["roles"][0][1].replace("做了什么", "machte etwas")
        self.assertEqual(self.wrong(german_le(first_when=when)), ["role 0: without the example 做了什么"])

    def test_a_label_the_english_names_in_a_description_is_named_in_the_language_there(self):
        when = german_le()["roles"][1][1].replace("das ist [abgeschlossen]", "das ist [completed]")
        self.assertEqual(self.wrong(german_le(second_when=when)),
                         ["role 1: names [completed] in English, where the English names it, and not [abgeschlossen]"])

    def test_a_note_in_another_script_is_refused_whatever_chinese_it_quotes(self):
        self.assertEqual(self.wrong(german_le(), code="ko"), ["the lines are mostly in Latin letters, not Hangul"])
        korean = {"roles": [["[완료]", "동사와 그 뒤에 오는 말 사이에서, 이루어진 동작을 나타낼 때 (哭了一晚, 做了什么)"],
                            ["[새 상황]", "문장이나 절의 마지막 말로, 지금 상황이 어떠한지를 나타낼 때, 别 이나 不 와 함께 더 이상, 太 와 함께 너무 "
                             "(知道了, 懂了, 好多年了, 别吃了, 太贵了), 다만 동작이 끝났음만 알리는 줄에서는 [완료] (终于找到了)"]]}
        self.assertEqual(self.wrong(korean, code="ko"), [])

    def test_a_file_names_only_spoken_languages_with_notes_other_than_its_own_and_their_words(self):
        self.assertEqual(noted.problems("de", {"zh": {"了": german_le()}}), [])
        self.assertEqual(noted.problems("de", {"fr": {}, "zh": {"好": german_le()}}),
                         ["fr: not a spoken language whose notes de is told", "zh 好: the language has no note for it"])
        self.assertEqual(noted.problems("zh", {"zh": {}}), ["zh: not a spoken language whose notes zh is told"])
        self.assertEqual(noted.problems("en", {}), ["en: not a language a translation's notes are written in"])
        self.assertEqual(noted.problems("de", {"zh": {"了": german_le(first="x")}})[0][:6], "zh 了: ")
        # a note written from English that has since changed is behind, not wrong, whatever it holds
        self.assertEqual(noted.problems("de", {"zh": {"了": {"en": "older English", "roles": [["x", "y"]]}}}), [])
        self.assertEqual(len(noted.problems("de", {"zh": {"了": {"roles": [["x", "y"]]}}})), 1)  # not stamped yet: looked at


class ToldTest(unittest.TestCase):
    def setUp(self):
        noted.told_in.cache_clear()
        self.addCleanup(noted.told_in.cache_clear)

    def test_a_note_is_behind_until_it_is_written_from_the_english_as_it_is(self):
        every = [f"{spoken} {word}" for spoken, notes in noted.english().items() for word in notes]
        self.assertEqual(noted.behind("de", {}), every)
        self.assertEqual(noted.behind("de", {"zh": {"了": german_le()}}), [w for w in every if w != "zh 了"])
        self.assertEqual(noted.behind("de", {"zh": {"了": german_le() | {"en": "older English"}}}), every)
        self.assertEqual(noted.behind("zh", {}), [w for w in every if not w.startswith("zh ")])  # not its own language's

    def test_only_notes_written_from_the_english_as_it_is_with_nothing_wrong_are_told(self):
        file = {"zh": {"了": german_le(), "的": {"en": "older English", "roles": [["[a]", "b"]]},
                       "吧": {"en": noted.english()["zh"]["吧"], "roles": [["[a]", "b"]]}}}
        with patch.object(noted, "stored", return_value=file):
            told = noted.told_in("zh", "de")
        self.assertEqual(list(told), [LE])
        self.assertTrue(told[LE].startswith("[abgeschlossen] — zwischen einem Verb"))
        self.assertIn("; [neue Lage] — als letztes Wort", told[LE])
        with patch.object(noted, "stored", return_value={}):
            noted.told_in.cache_clear()
            self.assertEqual(noted.told_in("zh", "de"), {})

    def test_stamping_records_the_english_each_note_was_written_from(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(noted, "DIR", Path(temp)), contextlib.redirect_stdout(io.StringIO()) as out:
            (Path(temp) / "de.json").write_text(json.dumps({"zh": {"了": {"roles": german_le()["roles"]}}}, ensure_ascii=False))
            self.assertEqual(noted.main(["de"]), 0)
            self.assertIn("de: 0 problems; 25 behind (zh 的, zh 了,", out.getvalue())
            self.assertEqual(noted.main(["--stamp", "de"]), 0)
            self.assertEqual(json.loads((Path(temp) / "de.json").read_text())["zh"]["了"]["en"], LE)
            self.assertIn("de: 0 problems; 24 behind (zh 的, zh 吧,", out.getvalue())
            (Path(temp) / "de.json").write_text(json.dumps({"zh": {"了": {"roles": []}}}))
            self.assertEqual(noted.main(["de"]), 1)
            self.assertIn("  zh 了: 0 roles, the English note has 2", out.getvalue())


class FilesTest(unittest.TestCase):
    def test_every_file_is_a_translation_language_s_and_has_nothing_wrong(self):
        for path in sorted(noted.DIR.glob("*.json")):
            with self.subTest(path.stem):
                self.assertIn(path.stem, langs.REGISTRY)
                self.assertEqual(noted.problems(path.stem), [])


if __name__ == "__main__":
    unittest.main()
