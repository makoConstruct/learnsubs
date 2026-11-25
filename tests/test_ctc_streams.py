"""CTC target streams: a cue's words become the model's token ids, never the blank; inline readings borrow."""
import importlib.util
import unicodedata
import unittest

from learnsubs import langs
from learnsubs.ctc import streams
from learnsubs.ctc.streams import ANY, ja_reazon, written
from learnsubs.text import Word

HAS_FUGASHI = importlib.util.find_spec("fugashi") is not None


def word(core, above="", roman="", surface=None, written=""):
    return Word(surface if surface is not None else core, core, "", roman, "", above=above, written=written)


def ja_words(text):
    lang = langs.get("ja")
    return lang.tokenize(lang.clean(text))


def char_vocab(words):
    """<unk> at 0 (B's blank), then every character the words' cores use, as the stream normalises them."""
    vocab = {"<unk>": 0}
    for w in words:
        for ch in unicodedata.normalize("NFKC", w.core).lower():
            vocab.setdefault(ch, len(vocab))
    return vocab


class MmsRomanTest(unittest.TestCase):
    VOCAB = {"<blank>": 0, "a": 1, "b": 2, "k": 3, "o": 4}

    def test_roman_characters_map_to_ids(self):
        t = streams.STREAMS["mms_roman"]([word("x", roman="ab"), word("y", roman="koa")], self.VOCAB, 0)
        self.assertEqual(t.ids, [[1, 2], [3, 4, 1]])

    def test_characters_outside_the_vocab_are_skipped(self):
        t = streams.STREAMS["mms_roman"]([word("x", roman="a'z-b"), word("y", roman="")], self.VOCAB, 0)
        self.assertEqual(t.ids, [[1, 2], []])

    def test_borrow_is_empty(self):
        self.assertEqual(streams.STREAMS["mms_roman"]([word("x(", roman="ab")], self.VOCAB, 0).borrow, {})


class WrittenTest(unittest.TestCase):
    def ids(self, *words, vocab, blank=0):
        return streams.STREAMS["written"](list(words), vocab, blank).ids

    def test_a_word_is_its_written_characters(self):
        vocab = char_vocab([word("don't")])
        self.assertEqual(self.ids(word("Don't", written="don't"), vocab=vocab), [[1, 2, 3, 4, 5]])

    def test_a_character_the_vocabulary_lacks_is_any(self):
        vocab = char_vocab([word("ab")])
        self.assertEqual(self.ids(word("añb", written="añb"), vocab=vocab), [[1, ANY, 2]])

    def test_a_han_character_is_tried_in_the_other_script(self):
        self.assertEqual(self.ids(word("學", written="學"), vocab=char_vocab([word("学")])), [[1]])
        self.assertEqual(self.ids(word("学", written="学"), vocab=char_vocab([word("學")])), [[1]])
        self.assertEqual(self.ids(word("學", written="學"), vocab=char_vocab([word("x")])), [[ANY]])

    def test_a_word_with_nothing_written_has_no_target(self):
        # as a word with no roman had none for MMS: a word inside a number span another word says
        vocab = char_vocab([word("ab")])
        self.assertEqual(self.ids(word("Ab"), word("B", written="b"), vocab=vocab), [[], [2]])

    def test_punctuation_and_spaces_are_never_targets(self):
        vocab = char_vocab([word("ab")])
        self.assertEqual(self.ids(word("a b", written="a b"), word("a-b", written="a-b"), word("-", written="-"),
                                  vocab=vocab), [[1, 2], [1, 2], []])

    def test_a_digit_is_any_even_where_the_vocabulary_has_it(self):
        # a number no speller wrote out (Hindi, Urdu): the model would write it in words, not as the digits
        vocab = char_vocab([word("a15")])
        self.assertEqual(self.ids(word("a15", written="a15"), word("१५", written="१५"), vocab=vocab),
                         [[1, ANY, ANY], [ANY, ANY]])

    def test_no_target_is_the_blank(self):
        vocab = char_vocab([word("ab")])
        self.assertEqual(self.ids(word("ab", written="ab"), vocab=vocab, blank=vocab["a"]), [[ANY, 2]])

    def test_borrow_is_empty(self):
        self.assertEqual(streams.STREAMS["written"]([word("x(", written="x")], {"<unk>": 0}, 0).borrow, {})


class WrittenJaTest(unittest.TestCase):
    VOCAB = {"<unk>": 0, "と": 1, "い": 2, "う": 3, "こ": 4, "で": 5, "す": 6, "ということです": 7, "という": 8,
             "こと": 9, "3": 10, "2": 11, "7": 12, "a": 13, "i": 14, "。": 15, "、": 16, "?": 17, "!": 18, "▁": 19,
             "は": 20, "ら": 21}

    def ids(self, *words, blank=0):
        return streams.STREAMS["written_ja"](list(words), self.VOCAB, blank).ids

    def test_full_width_digits_and_latin_are_normalised(self):
        self.assertEqual(self.ids(word("３２７"), word("ＡＩ")), [[10, 11, 12], [13, 14]])

    def test_longest_match_picks_the_longest_token(self):
        self.assertEqual(self.ids(word("ということです")), [[7]])
        self.assertEqual(self.ids(word("ということ")), [[8, 9]])

    def test_punctuation_tokens_are_dropped(self):
        self.assertEqual(self.ids(word("こ。、?!▁？！と")), [[4, 1]])

    def test_a_word_with_a_character_outside_the_vocab_is_encoded_from_its_kana(self):
        self.assertEqual(self.ids(word("祓い", above="はらい")), [[20, 21, 2]])

    def test_a_character_missing_even_from_the_kana_is_any(self):
        self.assertEqual(self.ids(word("祓"), word("祓", above="ゐ"), word("祓い", above="はゐ"), word("と")),
                         [[ANY], [ANY], [20, ANY], [1]])

    def test_no_target_is_the_blank(self):
        words = [word("祓と"), word("<unk>"), word("x<unk>こ", above="ゐ"), word("ということです"), word("といい")]
        for blank in (0, self.VOCAB["と"]):
            with self.subTest(blank=blank):
                self.assertNotIn(blank, [i for ids in self.ids(*words, blank=blank) for i in ids])

    def test_punctuation_and_an_empty_word_have_no_targets(self):
        t = streams.STREAMS["written_ja"]([word("祓"), word("…"), word("")], self.VOCAB, 0)
        self.assertEqual((t.ids, t.borrow), ([[ANY], [], []], {}))

    @unittest.skipUnless(HAS_FUGASHI, "needs fugashi")
    def test_a_japanese_word_is_written_as_its_core(self):
        self.assertEqual([(w.core, w.written) for w in ja_words("ＡＩです。水仙")], [("ＡＩです", "AIです"), ("水仙", "水仙")])


class JaReazonTest(unittest.TestCase):
    """reazon-ja's stream, the same rules until it goes: a character its vocabulary lacks has no target."""
    VOCAB = WrittenJaTest.VOCAB

    def test_a_word_not_representable_even_as_kana_gets_no_targets(self):
        t = streams.STREAMS["ja_reazon"]([word("祓"), word("祓", above="ゐ"), word("と")], self.VOCAB, 0)
        self.assertEqual(t.ids, [[], [], [1]])

    def test_a_reading_with_no_targets_leaves_its_words_aligned_as_written(self):
        words = [word("水仙", surface="水仙("), word("ゐ"), word("ゑ", surface="ゑ)"), word("と")]
        vocab = {"<unk>": 0, "水": 1, "仙": 2, "と": 3}
        self.assertEqual(ja_reazon.inline_readings(words), ({1, 2}, {0: 1}))
        t = streams.STREAMS["ja_reazon"](words, vocab, 0)
        self.assertEqual((t.ids, t.borrow), ([[1, 2], [], [], [3]], {}))


@unittest.skipUnless(HAS_FUGASHI, "needs fugashi")
class InlineReadingsTest(unittest.TestCase):
    """Words as production tokenises them: the `(` trails the kanji word, the `)` trails the reading's last word."""

    def check(self, text, surfaces, reading, borrow):
        words = ja_words(text)
        self.assertEqual([w.surface for w in words], surfaces)
        self.assertEqual(written.inline_readings(words), (reading, borrow))
        t = streams.STREAMS["written_ja"](words, char_vocab(words), 0)
        self.assertEqual(t.borrow, borrow)
        self.assertEqual([i for i, ids in enumerate(t.ids) if not ids], sorted(borrow))
        self.assert_borrows_from_targeted_words(t)

    def assert_borrows_from_targeted_words(self, t):
        for k, to in t.borrow.items():
            self.assertEqual(t.ids[k], [], k)
            self.assertNotEqual(t.ids[to], [], to)

    def test_the_spike_examples(self):
        cases = [
            ("切れ者(もん)", ["切れ者(", "もん)"], {1}, {0: 1}),
            ("南新浜(みなみにいはま)４区", ["南", "新浜(", "みなみ", "に", "い", "は", "ま)", "４", "区"],
             {2, 3, 4, 5, 6}, {0: 2, 1: 2}),
            ("水仙(すいせん)と", ["水仙(", "すいせん)", "と"], {1}, {0: 1}),
            ("脳潜入(ブレインダイビング)", ["脳", "潜入(", "ブレイン", "ダイビング)"], {2, 3}, {0: 2, 1: 2}),
            ("洗脳装置(ゴーストコントローラー)", ["洗脳", "装置(", "ゴースト", "コントローラー)"], {2, 3}, {0: 2, 1: 2}),
            # ライン is spoken: a pure-kana word before the `(` word keeps its own targets
            ("ライン４(フォー)に", ["ライン", "４(", "フォー)", "に"], {2}, {1: 2}),
        ]
        for text, surfaces, reading, borrow in cases:
            with self.subTest(text):
                self.check(text, surfaces, reading, borrow)

    def test_a_pure_kana_word_holding_the_paren_borrows(self):
        self.check("あの(もん)だ", ["あの(", "もん)", "だ"], {1}, {0: 1})

    def test_an_unmatched_paren_leaves_everything_targeted(self):
        self.check("切れ者(もん", ["切れ者(", "もん"], set(), {})
        self.check("切れ者もん)だ", ["切れ者", "もん)", "だ"], set(), {})

    def test_two_groups_in_one_cue_are_independent(self):
        self.check("水仙(すいせん)と脳潜入(ブレインダイビング)",
                   ["水仙(", "すいせん)", "と", "脳", "潜入(", "ブレイン", "ダイビング)"], {1, 5, 6}, {0: 1, 3: 5, 4: 5})
        # adjacent groups: the walk back stops at the previous group's reading
        self.check("東京(とうきょう)大阪(おおさか)", ["東京(", "とうきょう)", "大阪(", "おおさか)"], {1, 3}, {0: 1, 2: 3})
        # a word that closes one group and opens the next: the second group borrows nothing
        self.check("東京(とうきょう)(笑)", ["東京(", "とうきょう)(", "笑)"], {1, 2}, {0: 1})
        self.check("水仙(すいせん)(すい)と", ["水仙(", "すいせん)(", "すい)", "と"], {1, 2}, {0: 1})

    def test_a_paren_at_the_start_of_the_cue_borrows_nothing(self):
        self.check("(すいせん)と", ["(すいせん)", "と"], {0}, {})
        self.check("(すいせん)と水仙(すいせん)", ["(すいせん)", "と", "水仙(", "すいせん)"], {0, 3}, {2: 3})
        self.check("水仙(すいせん)", ["水仙(", "すいせん)"], {1}, {0: 1})

    def stream_without(self, text, missing):
        words = ja_words(text)
        vocab = {k: i for k, i in char_vocab(words).items() if k not in missing}
        t = streams.STREAMS["written_ja"](words, vocab, 0)
        self.assert_borrows_from_targeted_words(t)
        return words, t

    def test_a_reading_word_the_vocabulary_lacks_is_any_and_still_lends_its_span(self):
        words, t = self.stream_without("脳潜入(ゐゑダイビング)", "ゐゑ")
        self.assertEqual([w.surface for w in words], ["脳", "潜入(", "ゐ", "ゑ", "ダイビング)"])
        self.assertEqual(written.inline_readings(words), ({2, 3, 4}, {0: 2, 1: 2}))
        self.assertEqual((t.ids[2], t.ids[3], t.borrow), ([ANY], [ANY], {0: 2, 1: 2}))

    def test_a_reading_the_vocabulary_lacks_entirely_is_still_the_span(self):
        words, t = self.stream_without("水仙(ゐゑ)と", "ゐゑ")
        self.assertEqual([w.surface for w in words], ["水仙(", "ゐ", "ゑ)", "と"])
        self.assertEqual(written.inline_readings(words), ({1, 2}, {0: 1}))
        self.assertEqual((t.ids[1], t.ids[2], t.borrow), ([ANY], [ANY], {0: 1}))

if __name__ == "__main__":
    unittest.main()
