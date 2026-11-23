import json
import re
import time
import unittest
import unittest.mock
from importlib.metadata import version
from pathlib import Path

from opencc import OpenCC

FIX = Path(__file__).parent / "fixtures" / "yue_numbers"
_t2s = OpenCC("t2s")
norm = lambda s: _t2s.convert(re.sub(r"[^\w]|_", "", s).lower())  # EXP/e10-numbers/scripts/score.py's comparison


class PackagesTest(unittest.TestCase):
    def test_the_cantonese_packages_are_the_ones_measured(self):
        self.assertEqual((version("pycantonese"), version("rustling"), version("ToJyutping")), ("5.0.0", "0.9.0", "3.2.0"))

    def test_they_split_and_read_cantonese(self):
        import pycantonese, ToJyutping
        self.assertEqual(pycantonese.segment("佢哋喺邊度"), ["佢哋", "喺", "邊度"])  # "where are they"
        self.assertEqual(ToJyutping.get_jyutping_list("佢哋"), [("佢", "keoi5"), ("哋", "dei6")])


class NumbersTest(unittest.TestCase):
    def test_the_221_forms_give_their_spoken_form_but_the_six_known(self):
        from learnsubs.langs.yue_numbers import spoken
        missed = {(name, x["id"]) for name in ("testset", "heldout")
                  for x in json.loads((FIX / f"{name}.json").read_text(encoding="utf-8"))
                  if norm(spoken(x["written"])) != norm(x["spoken"])}
        # 97年 (a count or a year), $1,000,000 (with 蚊 "dollars" or without), 1203號房 (room number read as a cardinal),
        # a bare 2 answering "how many?", iPhone 15 (read in English), 25% (廿五 for 二十五)
        self.assertEqual(missed, {("testset", 47), ("testset", 107), ("testset", 122), ("testset", 145),
                                  ("testset", 180), ("heldout", 27)})
        self.assertEqual(sum(len(json.loads((FIX / f"{n}.json").read_text())) for n in ("testset", "heldout")), 221)

    def test_spans_say_where_the_digits_are_and_how_they_are_said(self):
        from learnsubs.langs.yue_numbers import spans
        self.assertEqual(spans("我有2個仔"), [(2, 3, "兩")])        # "I have two sons": 兩 before a measure word
        self.assertEqual(spans("2個"), [(0, 1, "兩")])              # "two (of something)": the 2 alone, not 個
        self.assertEqual(spans("3:15見"), [(0, 4, "三點三")])       # "see you at 3:15", in five-minute units
        self.assertEqual(spans("3:15"), [(0, 4, "三點三")])         # "3:15"
        self.assertEqual(spans("$20"), [(0, 3, "二十蚊")])          # "twenty dollars"
        self.assertEqual(spans("2-3個"), [(0, 3, "兩三")])          # "two or three (of something)"
        self.assertEqual(spans("No.1"), [(0, 4, "number one")])     # "number one": one span, its N kept
        self.assertEqual(spans("2024年3月2日"), [(0, 4, "二零二四"), (5, 6, "三"), (7, 9, "二號")])  # "2 March 2024"
        self.assertEqual(spans("佢哋喺邊度"), [])                   # "where are they": no digits

    def test_spans_give_a_spoken_form_only_to_the_characters_that_say_it(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        # "one, two, three": the range rule reads 1、2 as 一二 ("one or two") and drops its comma; the 3 stays alone
        self.assertEqual(spoken("1、2、3"), "一二、三")
        self.assertEqual(spans("1、2、3"), [(0, 3, "一二"), (4, 5, "三")])
        # each span with the shared 、 it was trimmed of is a piece spoken() reads the same on its own
        self.assertEqual((spoken("1、2、"), spoken("3")), ("一二、", "三"))

    def test_spans_rebuild_the_spoken_form_of_every_one_of_the_221_forms(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        for name in ("testset", "heldout"):
            for x in json.loads((FIX / f"{name}.json").read_text(encoding="utf-8")):
                text, at, said = x["written"], 0, ""
                with self.subTest(name=name, id=x["id"]):
                    for start, end, part in spans(text):
                        self.assertLessEqual(at, start)
                        self.assertLess(start, end)
                        said += text[at:start] + part
                        at = end
                    self.assertEqual(said + text[at:], spoken(text))

    def test_a_shop_or_a_floor_is_read_beside_han_characters_as_it_is_alone(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        self.assertEqual(spoken("7-11"), "seven eleven")              # 7-Eleven, the shop
        self.assertEqual(spoken("去7-11買嘢"), "去seven eleven買嘢")  # "go to 7-Eleven to buy things"
        self.assertEqual(spans("去7-11買嘢"), [(1, 5, "seven eleven")])
        self.assertEqual(spoken("12/F"), "十二樓")                    # "12th floor"
        self.assertEqual(spoken("喺12/F等"), "喺十二樓等")            # "wait on the 12th floor"
        self.assertEqual(spans("喺12/F等"), [(1, 5, "十二樓")])
        self.assertEqual(spoken("G/F"), "地下")                       # "ground floor"
        self.assertEqual(spoken("G/F見"), "地下見")                   # "see you on the ground floor"
        self.assertEqual(spoken("喺G/F見"), "喺地下見")               # "see you on the ground floor"
        self.assertEqual(spans("喺G/F見"), [(1, 4, "地下")])

    def test_a_half_before_a_time_word_is_said_after_its_measure_word(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("2.5個鐘"), "兩個半鐘")      # "two and a half hours"
        self.assertEqual(spoken("2.5個月"), "兩個半月")      # "two and a half months"
        self.assertEqual(spoken("1.5小時"), "一個半小時")    # "an hour and a half"

    def test_dollars_written_after_an_amount_are_said_once(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        self.assertEqual(spoken("$3.50蚊"), "三蚊半")        # "three dollars fifty"
        self.assertEqual(spans("$3.50蚊"), [(0, 6, "三蚊半")])
        self.assertEqual(spoken("$20蚊"), "二十蚊")          # "twenty dollars"
        self.assertEqual(spoken("$3.50"), "三蚊半")

    def test_a_time_with_a_full_width_colon_is_read_as_a_time(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("３：１５"), "三點三")       # "3:15", in five-minute units
        self.assertEqual(spoken("3：15見"), "三點三見")      # "see you at 3:15"
        self.assertEqual(spoken("佢話：好"), "佢話：好")     # "he said: fine": no time, the colon kept

    def test_a_latin_word_after_a_number_is_not_part_of_its_span(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        self.assertEqual(spoken("No.1Alpha"), "number oneAlpha")
        self.assertEqual(spans("No.1Alpha"), [(0, 4, "number one")])
        self.assertEqual(spans("2024年"), [(0, 4, "二零二四")])  # "the year 2024": a run of digits stays whole

    def test_a_line_without_numbers_is_read_once(self):
        from learnsubs.langs import yue_numbers
        with unittest.mock.patch.object(yue_numbers, "spoken", wraps=yue_numbers.spoken) as spoken:
            self.assertEqual(yue_numbers.spans("佢哋喺邊度"), [])   # "where are they"
        self.assertEqual(spoken.call_count, 1)

    def test_a_line_with_three_numbers_is_cut_quickly(self):
        from learnsubs.langs.yue_numbers import spans
        # "Tomorrow at 3:15 we'll wait at exit A of Mong Kok MTR station; bring $200, the ticket is only cheaper when two
        # people buy together; don't be late, they've said so many times"
        line = "我哋聽日3:15喺旺角地鐵站A出口等，記得帶$200，因為入場費要成2個人一齊買先有平啲，唔好遲到呀，佢哋講咗好多次啦嘛"
        self.assertEqual(len(line), 60)
        self.assertEqual(spans(line), [(4, 8, "三點三"), (22, 26, "兩百蚊"), (34, 35, "兩")])
        took = []
        for _ in range(5):
            began = time.perf_counter()
            spans(line)
            took.append(time.perf_counter() - began)
        self.assertLess(min(took), 0.05)  # about 2 ms on the M-series Macs


# Each form as the module read it before 4a's final wave (work/chinese-varieties-4a/final/yue_numbers_before.py), when
# its numbers were right: the hyphen is kept as written, as for any range of two numbers that are not consecutive
BEFORE_THE_WAVE = {
    "7-11點": "七-十一點",  # "7 to 11 o'clock"
    "7-11號": "七-十一號",  # "the 7th to the 11th"
    "7-11日": "七-十一日",  # "the 7th to the 11th" (or "7 to 11 days")
    "7-11月": "七-十一月",  # "July to November"
    "7-11時": "七-十一時",  # "7 to 11 o'clock" (formal)
    "7-11歲": "七-十一歲",  # "7 to 11 years old"
}


class CarriedOverTest(unittest.TestCase):
    def test_a_full_width_colon_time_whose_minutes_start_with_0(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("10：00"), spoken("10:00"))           # "ten o'clock": 十點
        self.assertEqual(spoken("10：00"), "十點")
        self.assertEqual(spoken("3：05"), spoken("3:05"))             # "five past three": as testset id 67 reads 3:05
        # a full-width colon not between digits is a label's, and the number after it is still read digit by digit
        self.assertEqual(spoken("請打：999"), "請打：九九九")                          # "please call: 999"
        self.assertEqual(spoken("電話：0912345678"), "電話：零九一二三四五六七八")    # "phone: 0912 345 678"
        self.assertEqual(spoken("熱線：0800"), "熱線：零八零零")                      # "hotline: 0800"
        # and a label's ： does not stop the time or score after it
        self.assertEqual(spoken("時間：10：00"), "時間：十點")            # "time: 10:00"
        self.assertEqual(spoken("開會：10：05"), "開會：十點零五分")      # "meeting: 10:05"

    def test_7_11_before_a_time_or_a_date_is_two_numbers(self):
        from learnsubs.langs.yue_numbers import spoken
        for form in ("7-11點", "7-11號", "7-11日", "7-11月", "7-11時", "7-11歲"):  # "7 to 11 o'clock", "the 7th to the 11th"...
            with self.subTest(form):
                self.assertNotIn("seven eleven", spoken(form))
                self.assertEqual(spoken(form), BEFORE_THE_WAVE[form])
        self.assertEqual(spoken("去7-11買嘢"), "去seven eleven買嘢")  # "go to 7-Eleven to buy things": still the shop

    def test_no_1_after_a_han_character(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("佢係No.1"), "佢係number one")       # "he's number one"

    def test_a_score_with_a_full_width_colon(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("贏咗2：1"), "贏咗二比一")             # "won 2-1", as 贏咗3:2 (testset id 164) reads
        self.assertEqual(spoken("比數：2：1"), "比數：二比一")         # "score: 2-1": after a label's ：

    def test_a_half_day_or_year_is_said_after_its_noun(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("2.5日"), "兩日半")                   # "two and a half days", not 兩個半日
        self.assertEqual(spoken("1.5年"), "一年半")                   # "a year and a half"
        self.assertEqual(spoken("2.5個鐘"), "兩個半鐘")               # "two and a half hours": as before
        self.assertEqual(spoken("1.5小時"), "一個半小時")             # "an hour and a half": testset id 91, as before
        self.assertEqual(spoken("2.5年前"), "兩年半前")               # "two and a half years ago"
        # 日元 and 日圓 "yen" are not days: read as before this rule, itself a known miss (see the module's docstring)
        self.assertEqual(spoken("2.5日元"), "兩個半日元")             # "2.5 yen"
        self.assertEqual(spoken("2.5日圓"), "兩個半日圓")             # "2.5 yen"


class WordsTest(unittest.TestCase):
    """Cantonese's words (learnsubs/langs/yue.py): PyCantonese's cut, Jyutping over each word, and the aligner's
    letters, toneless pinyin of what the word says."""
    def words(self, text):
        from learnsubs.langs import yue
        return [(w.surface, w.core, w.above, w.roman) for w in yue.tokenize(text)]

    def test_words_jyutping_and_the_aligners_letters(self):
        self.assertEqual(self.words("佢哋喺邊度？"), [  # "where are they?"
            ("佢哋", "佢哋", "keoi5 dei6", "qudie"), ("喺", "喺", "hai2", "xi"), ("邊度？", "邊度", "bin1 dou6", "biandu")])

    def test_the_override_list(self):
        from learnsubs.langs import yue
        above = lambda text: {w.core: w.above for w in yue.tokenize(text)}
        self.assertEqual(above("坐下啦")["坐下"], "co5 haa5")   # "sit down": not zo6 haa5
        self.assertEqual(yue.jyutping("睇下先")[1], "haa5")     # "have a look first"
        self.assertEqual(yue.jyutping("返屋企")[0], "faan1")    # "go home"
        self.assertEqual(yue.jyutping("咪係囉")[0], "mai6")     # "isn't that so"
        self.assertEqual(yue.jyutping("唧")[0], "zek1")         # a particle
        self.assertEqual(yue.jyutping("你冇事呀嘛")[3], "aa3")  # "you're all right, aren't you": ToJyutping says aa6
        for verb in "睇試諗搵唱等傾行坐問食玩聽講飲休息瞓洗執學望揾":
            self.assertEqual(yue.jyutping(verb + "下")[1], "haa5", verb)

    def test_digits_are_read_as_said_and_kept_as_written(self):
        from learnsubs.langs import yue
        self.assertEqual([(w.core, w.above, w.roman) for w in yue.tokenize("我有2個仔")][2], ("2", "loeng5", "liang"))
        self.assertEqual([(w.surface, w.above) for w in yue.tokenize("3:15見")],   # "see you at 3:15"
                         [("3:15", "saam1 dim2 saam1"), ("見", "gin3")])
        self.assertEqual([(w.surface, w.above) for w in yue.tokenize("3：15見")],  # the same, with a full-width colon
                         [("3：15", "saam1 dim2 saam1"), ("見", "gin3")])
        self.assertEqual([(w.surface, w.above, w.roman) for w in yue.tokenize("$20")], [("$20", "ji6 sap6 man1", "ershiwen")])
        self.assertEqual("".join(w.roman for w in yue.tokenize("我有2個仔")), "woyoulianggezai")

    def test_latin_words_are_whole_and_have_no_reading(self):
        from learnsubs.langs import yue
        self.assertEqual([(w.core, w.above, w.roman) for w in yue.tokenize("阿John話close file")][:2],  # "John said 'close file'"
                         [("阿", "aa3", "a"), ("John", "", "")])

    def test_spelling_variants_compare_equal(self):
        from learnsubs.langs import yue
        self.assertEqual(yue.compare_key("佢哋喺邊度？"), "keoideihaibindou")

    def test_a_simplified_line_is_read_through_its_traditional_form(self):
        from learnsubs import langs
        hans = langs.in_script(langs.get("yue"), "Hans")
        self.assertEqual([(w.core, w.above, w.roman) for w in hans.tokenize("我系学生")],  # "I am a student"
                         [("我", "ngo5", "wo"), ("系", "hai6", "xi"), ("学生", "hok6 saang1", "xuesheng")])

    def test_a_span_over_several_words_is_said_by_the_first(self):
        from learnsubs.langs import yue
        said = lambda text: [(w.surface, w.above, w.roman) for w in yue.tokenize(text)]
        # "see you on the 15th of the 2nd or 3rd month": one span, said 兩三月十五號, all of it over 2; 3, 月 "month", 15
        # and 日 "day" are inside it and say nothing; 見 "see" is its own
        self.assertEqual(said("2、3月15日見"), [
            ("2、", "loeng5 saam1 jyut6 sap6 ng5 hou6", "liangsanyueshiwuhao"), ("3", "", ""), ("月", "", ""),
            ("15", "", ""), ("日", "", ""), ("見", "gin3", "jian")])
        # "120 million dollars": one span said 一億二, over $1.2; 億 "hundred million" is inside it
        self.assertEqual(said("$1.2億"), [("$1.2", "jat1 jik1 ji6", "yiyier"), ("億", "", "")])
        # "30 °C": two spans that touch, 三十 "thirty" and 度 "degrees", both over 30° (the ° is its mark); the C says
        # nothing, in compare_key too
        self.assertEqual(said("30°C"), [("30°", "saam1 sap6 dou6", "sanshidu"), ("C", "", "")])
        self.assertEqual(yue.compare_key("30°C"), "saamsapdou")
        self.assertEqual(yue.compare_key("阿John話"), "aajohnwaa")  # "John said": a Latin word as written

    def test_a_line_without_digits_is_not_looked_at_for_numbers(self):
        from learnsubs.langs import yue
        with unittest.mock.patch.object(yue, "spans", wraps=yue.spans) as spans:
            yue.tokenize("佢哋喺邊度？")  # "where are they?"
            yue.tokenize("今日好熱，三十度")  # "it's hot today, thirty degrees": numbers in characters
            self.assertEqual(spans.call_count, 0)
            yue.tokenize("我有2個仔")  # "I have two sons"
            self.assertEqual(spans.call_count, 1)

    def test_hah_alone_is_huh_and_after_a_word_is_a_bit(self):
        from learnsubs.langs import yue
        at = lambda text: [r for c, r in zip(text, yue.jyutping(text)) if c == "吓"]
        # an utterance of its own (haa2): "huh?"; "on the road… huh?"; "huh, I didn't"; "huh, what did you say?"
        for text in ("吓？", "上路喎，吓？", "吓，我冇", "吓話？"):
            self.assertEqual(at(text), ["haa2"], text)
        # after a word, "a bit" (haa5): "take a look at me", "lend a hand", "a bit higher", "like this, sort of",
        # "do a bit", "try a bit" (which ToJyutping reads haa5 already)
        for text in ("睇吓我", "幫吓手", "高少少吓。", "咁樣吓，", "做吓", "試吓"):
            self.assertEqual(at(text), ["haa5"], text)
        self.assertEqual(at("等吓，吓？"), ["haa5", "haa2"])  # "wait a moment, huh?"

    def test_a_verb_before_a_word_that_starts_with_down_leaves_its_reading(self):
        from learnsubs.langs import yue
        down = lambda text: [r for c, r in zip(text, yue.jyutping(text)) if c == "下"]
        self.assertEqual(down("我哋去飲下午茶"), ["haa6"])  # "we're going for afternoon tea"
        self.assertEqual(down("坐下面嗰度"), ["haa6"])      # "sit down below there"
        self.assertEqual(down("等下晝先講"), ["haa6"])      # "wait till the afternoon to talk"
        self.assertEqual(down("我哋講下次先"), ["haa6"])    # "let's talk about next time first"
        self.assertEqual(down("飲下茶"), ["haa5"])          # "have some tea"
        self.assertEqual(yue.jyutping("坐下"), ["co5", "haa5"])  # "sit a bit"
        self.assertEqual(down("睇下一個"), ["haa5"])        # "take a look at one" as often as "see the next one"
        # 下 "a bit" before a question word that starts with 邊: "let's see who arrives first", "ask who", "look for
        # where it's sold"
        self.assertEqual(down("睇下邊個先到"), ["haa5"])
        self.assertEqual(down("問下邊個"), ["haa5"])
        self.assertEqual(down("搵下邊度有得賣"), ["haa5"])


class HeardTest(unittest.TestCase):
    """What a Cantonese transcript keeps of Qwen3-ASR's answer for a chunk (yue.heard): the three guards of E1b, then
    traditional characters with the Cantonese rules."""
    def test_a_loop_is_cut_to_two(self):
        from learnsubs.langs import yue
        self.assertEqual(yue.heard("不要！" * 129, 20.0), ("不要！不要！", ["repeat"]))  # "don't!", 387 characters (aw3)
        self.assertEqual(yue.heard("哈哈哈哈哈", 2.0)[0], "哈哈")                          # "haha"

    def test_other_scripts_are_removed_and_latin_kept(self):
        from learnsubs.langs import yue
        self.assertEqual(yue.heard("佢走咗。สวัสดีครับ。OK啦", 5.0), ("佢走咗。OK啦", ["script"]))  # "he's gone. OK"

    def test_a_chunk_too_dense_to_be_speech_is_dropped(self):
        from learnsubs.langs import yue
        # "I don't know what you want, but now isn't the time; they're all here": 19 characters, none repeated in a
        # run (a run would be cut by G1 first)
        line = "我唔知你想點但係而家唔係時候佢哋都喺度"
        self.assertEqual(yue.heard(line, 2.0), ("", ["dense"]))        # 9.5 tokens a second
        self.assertEqual(yue.heard(line[:18], 2.0), (line[:18], []))  # 9.0 a second is kept

    def test_the_text_is_made_traditional_with_the_cantonese_rules(self):
        from learnsubs.langs import yue
        self.assertEqual(yue.heard("咁富翁都未死噶，嗬？", 6.9), ("咁富翁都未死㗎，嗬？", []))  # "so the rich man isn't dead yet, huh?"
        self.assertEqual(yue.heard("今日嗰个靓仔点啊？", 3.0)[0], "今日嗰個靚仔點啊？")        # "how's that handsome guy today?"

    def test_every_guard_that_changed_a_chunk_is_named_in_order(self):
        from learnsubs.langs import yue
        # "haha" five times, a Thai word, then 19 characters in 2 s: cut, removed, then dropped
        self.assertEqual(yue.heard("哈哈哈哈哈สวัสดี我唔知你想點但係而家唔係時候佢哋都喺度", 2.0),
                         ("", ["repeat", "script", "dense"]))
        self.assertEqual(yue.heard("ไอ้สร้างอะ", 6.5), ("", ["script"]))  # a Thai answer (ld1, chunk 16): no speech left

    def test_the_language_has_it_and_its_transcripts_say_so(self):
        from learnsubs import langs, serve
        from learnsubs.langs import yue
        self.assertIs(langs.get("yue").heard, yue.heard)
        self.assertIsNone(langs.get("zh").heard)
        self.assertIsNone(langs.get("fr").heard)
        self.assertEqual(serve.source_engine(langs.get("yue"), True)["transcribe"],
                         f"qwen/qwen3-asr-1.7b {serve.ENGINES['transcribe']} {serve.ENGINES['heard']}")
        self.assertEqual(serve.source_engine(langs.get("zh"), True)["transcribe"],
                         f"{langs.MAI} {serve.ENGINES['transcribe']}")


class NamesTest(unittest.TestCase):
    """Names a Latin translation spells, found in Cantonese lines (yue.spelt) by Jyutping and by Hong Kong's spellings
    (learnsubs/langs/yue_names.py)."""

    def test_the_table(self):
        from learnsubs.langs import yue_names
        self.assertGreaterEqual(len(yue_names.SURNAMES), 140)
        self.assertGreaterEqual(len(yue_names.GIVEN), 140)
        for chars, spelt in {**yue_names.SURNAMES, **yue_names.GIVEN}.items():
            self.assertRegex(chars, r"^[一-鿿]{1,2}$")
            for s in spelt:
                self.assertRegex(s, r"^[A-Z][a-z]*(-[A-Za-z][a-z]*)?$")
        for chars, s in (("陳", "Chan"), ("黃", "Wong"), ("王", "Wong"), ("吳", "Ng"), ("伍", "Ng"), ("張", "Cheung"),
                         ("鄭", "Cheng"), ("楊", "Yeung"), ("周", "Chow"), ("周", "Chau"), ("曾", "Tsang"), ("莫", "Mok"),
                         ("葉", "Yip"), ("謝", "Tse"), ("徐", "Tsui"), ("蔡", "Choi"), ("蔡", "Tsoi"), ("許", "Hui"),
                         ("歐陽", "Au-Yeung"), ("郭", "Kwok"), ("魏", "Ngai"), ("朱", "Chu"), ("杜", "To")):
            self.assertIn(s, yue_names.SURNAMES[chars], chars)
        for chars, s in (("志", "Chi"), ("偉", "Wai"), ("國", "Kwok"), ("家", "Ka"), ("嘉", "Ka"), ("俊", "Chun"),
                         ("文", "Man"), ("明", "Ming"), ("華", "Wah"), ("強", "Keung"), ("輝", "Fai"), ("傑", "Kit"),
                         ("欣", "Yan"), ("詩", "Sze"), ("慧", "Wai"), ("斌", "Bun"), ("阿", "Ah"), ("道", "To"),
                         ("生", "Sang"), ("玥", "Yuet"), ("燕", "Yin")):
            self.assertIn(s, yue_names.GIVEN[chars], chars)

    def test_a_character_is_spelt_by_the_table_and_by_its_usual_jyutping_reading(self):
        from learnsubs.langs import yue_names
        self.assertEqual(yue_names.spellings("曾"), {"tsang", "cang"})  # the surname Tsang, and cang4 "once"; not zang1
        self.assertEqual(yue_names.spellings("呢"), {"ne"})  # "this", a particle: not li1 or le1 (呢係 would be "Lie")
        self.assertEqual(yue_names.spellings("單"), {"daan", "sin"})  # daan1 "single", and the surname Sin (sin6)
        self.assertEqual(yue_names.spellings("歐陽"), {"auyeung"})
        self.assertIn("au", yue_names.spellings("區"))  # the surname Au, and keoi1 "district"
        self.assertIn("keoi", yue_names.spellings("區"))
        # A reading without a vowel is no spelling: 唔 m4 "not" would spell the m of "Kam" with 家 Ka; 吳 Ng is the table's
        self.assertEqual(yue_names.spellings("唔"), frozenset())
        self.assertEqual(yue_names.spellings("吳"), {"ng"})
        # Nor a reading of two syllables: ToJyutping's saa1 aa6 for 卅 "thirty"
        self.assertEqual(yue_names.spellings("卅"), frozenset())

    def test_names_of_the_last_dance_are_matched_by_their_hong_kong_spellings(self):
        from learnsubs.langs import yue
        # From The Last Dance's subtitles (EXP/e1-transcription/subs/last-dance.hant.srt: 郭志斌 "Kwok Chi-bun", file
        # line 3447; 你是郭文玥嗎 "are you Kwok Man-yuet?", line 4455) and Qwen's transcript of its 550-850 s (ld1
        # job.4): 叫我志斌得啦 "just call me Chi-bun", 阿明哥叫我嚟 "Brother Ah Ming sent me", 我叫杜生 "I'm Mr To" (Qwen's
        # hearing of 道生)
        self.assertEqual(yue.spelt(["叫我志斌得啦"], {"chibun"}), [(0, 2, 4, "chibun")])
        self.assertEqual(yue.spelt(["郭志斌"], {"kwokchibun"}), [(0, 0, 3, "kwokchibun")])
        self.assertEqual(yue.spelt(["你是郭文玥嗎？"], {"kwokmanyuet"}), [(0, 2, 5, "kwokmanyuet")])
        self.assertEqual(yue.spelt(["阿明哥叫我嚟"], {"ahming"}), [(0, 0, 2, "ahming")])
        self.assertIn((0, 2, 4, "tosang"), yue.spelt(["我叫杜生"], {"tosang"}))
        self.assertEqual(yue.spelt(["叫我志斌得啦"], {"ziban"}), [(0, 2, 4, "ziban")])  # Jyutping zi3 ban1 without tones

    def test_a_two_character_surname_is_matched_as_one(self):
        from learnsubs.langs import yue
        # "Au-Yeung Chun is here": 歐陽 by its own spelling, not 歐 Au and 陽 joeng4; the places are the line's own
        self.assertEqual(yue.spelt(["，歐陽俊嚟咗"], {"auyeungchun", "szeto"}), [(0, 1, 4, "auyeungchun")])
        self.assertEqual(yue.spelt(["司徒"], {"szeto"}), [(0, 0, 2, "szeto")])

    def test_a_one_syllable_name_is_not_matched(self):
        from learnsubs.langs import yue
        # Another World, 760-1060 s: "General Mok is innocent" over 莫將軍係無辜㗎, "Uncle Yin" over 燕叔叔
        self.assertEqual(yue.spelt(["莫將軍係無辜㗎，", "燕叔叔"], {"mok", "yin"}), [])

    def test_a_translation_s_hyphenated_name_is_found_in_the_lines(self):
        from learnsubs import langs, vocab
        from learnsubs.text import Cue
        # Qwen's line at 254 s of the excerpt, and an English line written for this test (the film has none)
        src = [Cue(254_224, 255_789, "啊，叫我志斌得啦。")]
        tr = [Cue(254_300, 255_789, "Ah, just call me Chi-bun.")]
        self.assertTrue(langs.get("yue").hyphens)
        found = vocab.translation_names(langs.get("yue"), src, tr)
        self.assertEqual({n: v["spelt"] for n, v in found["names"].items()}, {"志斌": "Chi-bun"})

    def test_mandarin_is_spelt_by_pinyin_as_before(self):
        from learnsubs import langs
        from learnsubs.langs import zh
        self.assertFalse(langs.get("zh").hyphens)
        self.assertEqual(zh.spelt(["程小时来了"], {"chengxiaoshi", "chibun"}), [(0, 0, 3, "chengxiaoshi")])


class HongKongSpellingTest(unittest.TestCase):
    """The table against the Hong Kong Government's convention (yue_names.hk), and real names found by yue.spelt."""
    FIX = Path(__file__).parent / "fixtures" / "yue_names"
    # Spellings the rule does not give from any reading of the character: Hong Kong's own exceptions, kept in the table
    EXCEPTIONS = {("李", "Li"), ("吳", "Ng"), ("伍", "Ng"), ("羅", "Law"), ("蔡", "Choy"), ("葉", "Ip"), ("業", "Ip"),
                  ("周", "Chow"), ("鄒", "Chow"), ("盧", "Lou"), ("易", "Yick"), ("廖", "Liao"), ("蔣", "Chiang"),
                  ("佘", "Sheh"), ("志", "Chee"), ("志", "Che"), ("智", "Chee"), ("家", "Kar"), ("嘉", "Kar"),
                  ("寶", "Bo"), ("保", "Bo"), ("炳", "Bing"), ("麒", "Ki"), ("斌", "Bun"), ("彬", "Bun"), ("孟", "Man"),
                  ("勳", "Fun"), ("芬", "Fun"), ("茂", "Mo")}

    def test_the_rule(self):
        from learnsubs.langs.yue_names import hk
        self.assertEqual(hk("can4"), {"chan", "tsan", "chun", "tsun"})  # 陳 Chan; 振 zan3 Chun (Leung Chun-ying)
        self.assertEqual(hk("zi3"), {"chi", "tsz", "tze"})  # 志 Chi, 子 Tsz, Tze
        self.assertEqual(hk("joeng4"), {"yeung", "yeong"})  # 楊 Yeung
        self.assertEqual(hk("gwok3"), {"kwok"})  # 郭 Kwok
        self.assertEqual(hk("seoi2"), {"sui", "shui"})  # 水 Sui, Shui
        self.assertEqual(hk("jyut6"), {"yuet"})  # 月 Yuet
        self.assertEqual(hk("ng4"), frozenset())  # 吳 Ng is the table's

    def test_every_table_spelling_is_the_rule_s_for_one_of_its_readings_or_a_known_exception(self):
        import itertools, re
        import ToJyutping
        from learnsubs.langs import yue_names

        def forms(chars):
            readings = [[r for r in ToJyutping.get_jyutping_candidates(c)[0][1] if " " not in r] for c in chars]
            return {"".join(p) for p in itertools.product(*[[f for r in rs for f in yue_names.hk(r)] for rs in readings])}
        off = {(chars, s) for table in (yue_names.SURNAMES, yue_names.GIVEN) for chars, spelt in table.items()
               for s in spelt if re.sub("[^a-z]", "", s.lower()) not in forms(chars)}
        self.assertEqual(off, self.EXCEPTIONS)  # 497 of 526 spellings are the rule's

    def test_real_names_are_found_by_their_english_spellings(self):
        # 178 Hong Kong public figures (fixtures/yue_names/public_names.tsv), 173 with a given name of two characters or
        # more; measured 2026-11-24: 141 given names with the table as first written, 144 with the reviewer's 13
        # characters, 160 (and 159 of 178 full names) with 18 characters taken from this set's missed names: that last is
        # measured on the set the table was extended from. The 13 missed are spelt against the convention (Tung
        # Chee-hwa 董建華, To Kun-sun 涂謹申).
        from learnsubs import vocab
        from learnsubs.langs import yue
        from learnsubs.text import Cue
        rows = [l.split("\t") for l in (self.FIX / "public_names.tsv").read_text(encoding="utf-8").splitlines()
                if l and not l.startswith("#")]
        given = full = several = 0
        for surname, name, english in rows:
            keys = set(vocab.spellings([Cue(0, 1000, f"I met {english}.")], hyphens=True)[0])
            found = {(a, b) for _, a, b, _ in yue.spelt([f"我見到{surname}{name}。"], keys)}  # "I saw …"
            at = 3 + len(surname)
            several += len(name) > 1
            given += len(name) > 1 and (at, at + len(name)) in found
            full += (3, at + len(name)) in found
        self.assertEqual((len(rows), several), (178, 173))
        self.assertGreaterEqual(given, 157)
        self.assertGreaterEqual(full, 156)

    def test_english_words_seldom_spell_cantonese_lines(self):
        # HKCanCor's 16,162 lines against 386 keys an English translation gives (fixtures/yue_names/english_keys.txt):
        # measured 2026-11-24, 3 false matches: "Mama" over 麻麻 "so-so" twice, "Taiwan" over 體揾 in 集體揾錢 "earn
        # money collectively". With the rule's forms for every character's reading it was 343 on 19,000 lines.
        import pycantonese
        from learnsubs.langs import yue
        keys = {l for l in (self.FIX / "english_keys.txt").read_text(encoding="utf-8").split("\n") if l and not l.startswith("#")}
        lines = []
        for words in pycantonese.hkcancor().words(by_utterance=True):
            text = ""
            for w in (w for w in words if w):
                text += (" " if text and re.match(r"[A-Za-z0-9]", w[0]) and re.search(r"[A-Za-z0-9]$", text) else "") + w
            if text:
                lines.append(text)
        found = [(lines[i][a:b], key) for i, a, b, key in yue.spelt(lines, keys)]
        self.assertEqual(len(lines), 16162)
        self.assertLessEqual(len(found), 5, found)
