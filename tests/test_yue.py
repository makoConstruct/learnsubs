import json
import re
import time
import unittest
import unittest.mock
from importlib.metadata import version
from pathlib import Path

from opencc import OpenCC

from learnsubs.langs import yue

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

    def test_a_cantonese_word_is_written_as_it_is_said(self):
        from learnsubs.langs import yue
        # the digit as Hong Kong speech says it, the text its letters (Word.roman) are made from
        self.assertEqual([(w.core, w.written, w.roman) for w in yue.tokenize("我有2個仔")][2], ("2", "兩", "liang"))
        self.assertEqual([(w.core, w.written) for w in yue.tokenize("$20")], [("20", "二十蚊")])
        self.assertEqual([w.written for w in yue.tokenize("佢哋喺邊度？")], ["佢哋", "喺", "邊度"])

    def test_a_number_span_over_several_words_is_targeted_once(self):
        from learnsubs.ctc import streams
        from learnsubs.langs import yue
        # "the 15th of the 2nd or 3rd month": the span's spoken form is the first word's, the others say nothing
        words = yue.tokenize("2、3月15日")
        self.assertEqual([(w.core, w.written) for w in words],
                         [("2", "兩三月十五號"), ("3", ""), ("月", ""), ("15", ""), ("日", "")])
        vocab = {"<blank>": 0, **{c: i for i, c in enumerate("兩三月十五號", 1)}}
        self.assertEqual(streams.STREAMS["written"](words, vocab, 0).ids, [[1, 2, 3, 4, 5, 6], [], [], [], []])
        self.assertEqual([(w.core, w.written) for w in yue.tokenize("No.1")], [("No", "numberone"), ("1", "")])

    def test_latin_words_are_whole_and_have_no_reading(self):
        from learnsubs.langs import yue
        self.assertEqual([(w.core, w.above, w.roman) for w in yue.tokenize("阿John話close file")][:2],  # "John said 'close file'"
                         [("阿", "aa3", "a"), ("John", "", "")])

    def test_a_character_pinyin_cannot_read_gets_letters(self):
        from learnsubs.langs import yue, zh
        letters = lambda text: {w.core: w.roman for w in yue.tokenize(text)}
        # pypinyin reads 嗰 "that" ge, but not 𠮶, the simplified form the aligner's text is given: ge as written
        self.assertEqual(letters("嗰啲人")["嗰啲"], "gedi")                 # "those people"
        # Neither form has pinyin: its Jyutping as pinyin spells the sound, the tone off and Jyutping's aa as a
        self.assertEqual(letters("係真㗎")["㗎"], "ga")                     # "it's true" (gaa3)
        self.assertEqual(letters("佢話好攰𡁜")["𡁜"], "wo")                # "he says he's tired, reportedly" (wo5)
        self.assertEqual(letters("係𠻺")["𠻺"], "a")                        # "yes, it is" (aa6)
        # ge2, the rarer form of the particle 嘅 ge3, as 嘅 is spelt: kai
        self.assertEqual(letters("唔同𠸏")["𠸏"], zh.roman("嘅"))            # "different, isn't it"
        self.assertEqual(zh.roman("嘅"), "kai")
        # Jyutping's j is pinyin's y: 𠵱 ji1 (an interjection)
        self.assertEqual(yue._unread("𠵱"), "yi")
        # The rest keep their letters, and a Latin word or a mark still has none
        self.assertEqual(letters("係真㗎")["係"], "xi")
        self.assertEqual([(w.core, w.roman) for w in yue.tokenize("OK㗎？")], [("OK", ""), ("㗎", "ga")])
        self.assertEqual(yue._unread("！"), "")
        # Mandarin is not given them: zh.roman reads only what pypinyin reads
        self.assertEqual(zh.roman("係真㗎"), "xizhen")

    def test_a_simplified_line_gives_the_same_letters(self):
        from learnsubs import langs
        hans = langs.in_script(langs.get("yue"), "Hans")
        self.assertEqual([(w.core, w.roman) for w in hans.tokenize("𠮶啲系真㗎")],   # "those are real"
                         [("𠮶啲", "gedi"), ("系", "xi"), ("真", "zhen"), ("㗎", "ga")])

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
    traditional characters with the Cantonese rules, then a fourth guard, for a chunk in Mandarin."""
    def test_a_loop_is_cut_to_two(self):
        from learnsubs.langs import yue
        self.assertEqual(yue.heard("唔好！" * 129, 20.0), ("唔好！唔好！", ["repeat"]))  # "don't!", 387 characters
        # aw3's own loop, in Mandarin (不要！ "don't!"): cut, then dropped whole as Mandarin (G4)
        self.assertEqual(yue.heard("不要！" * 129, 20.0), ("", ["repeat", "mandarin"]))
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
        # and CantoCaptions' spellings (han.SPELLINGS): "where can I find someone to chat with?"
        self.assertEqual(yue.heard("我去边度搵人倾计？", 3.0)[0], "我去邊度揾人傾偈？")
        # and 返 "back", 噉 "then" where the recogniser writes 翻 and 咁 (aw30): "then we can surely find little brother
        # again", read gam2 now
        self.assertEqual(yue.heard("咁我哋一定可以揾翻细佬啫。", 4.0)[0], "噉我哋一定可以揾返細佬啫。")
        self.assertEqual(yue.jyutping(yue.heard("咁你嚟呢度做咩啊？", 3.0)[0])[0], "gam2")  # "then why are you here?"

    def test_give_is_written_畀_and_read_as_俾_was(self):
        # A transcript writes 畀 "give" where Qwen writes 俾 (han.SPELLINGS); its words, readings and the aligner's
        # letters are those of the line with 俾, as the splitter and reader see it (PyCantonese glues 畀 to its
        # neighbours). Lines made up, but the first, The Last Dance as Qwen heard it.
        from learnsubs import langs
        from learnsubs.langs import yue
        self.assertEqual(yue.heard("咁你话俾我知系边个做啊？", 4.0)[0], "噉你話畀我知係邊個做啊？")
        said = lambda words: [(w.surface, w.core, w.above, w.roman) for w in words]
        yue_lang = langs.get("yue")
        transcript = langs.in_script(yue_lang, "Hant", transcribed=True)
        for given, written in (("我都會拆返一份俾你嘅。", "我都會拆返一份畀你嘅。"),
                               ("借本書俾我", "借本書畀我"), ("俾張紙巾佢", "畀張紙巾佢")):
            with self.subTest(given):
                before = said(yue_lang.tokenize(given))
                for tokenize in (yue_lang.tokenize, transcript.tokenize):  # as transcribed, and as its source
                    after = said(tokenize(written))
                    self.assertEqual([(s.replace("畀", "俾"), c.replace("畀", "俾"), r, m) for s, c, r, m in after], before)
                    self.assertEqual("".join(s for s, _, _, _ in after), written)  # the words keep the text as written
        # a supplied file's own 畀 is read as written, as before; a simplified one's 俾 keeps its words too
        self.assertEqual(yue._analysis("畀張紙巾佢", "Hant"), "畀張紙巾佢")
        self.assertEqual(yue._analysis("我俾你", "Hans"), "我俾你")
        self.assertEqual(yue._analysis("我畀你", "Hans"), "我畀你")
        with self.assertRaises(ValueError):  # a transcript is traditional
            langs.in_script(yue_lang, "Hans", transcribed=True)

    def test_a_chunk_in_mandarin_is_dropped(self):
        # What Qwen wrote over crying and shouting in Another World (aw30): Mandarin no one said, a word only Mandarin
        # writes and none only Cantonese does
        from learnsubs.langs import yue
        for text, seconds in (("太恐怖了！奶奶，你別過來！", 11.9),   # "so scary! Grandma, don't come here!"
                              ("不！不！", 2.9),                     # "no! no!"
                              ("我離不開你，古蘭。", 17.8),           # "I can't leave you, Gulan."
                              ("哎呀！打過來，小馬！", 5.2),          # "ouch! hit over here, pony!"
                              ("你别过来！", 3.0)):                   # simplified, as Qwen may write it
            with self.subTest(text):
                self.assertEqual(yue.heard(text, seconds), ("", ["mandarin"]))
        # Cantonese is kept, a word Cantonese writes too among it: "you just let him come over", "I didn't mean that,
        # but...", "take a taxi back", "what time is it now?", "tell right from wrong", "OK."
        for text in ("小鬼，你咪由佢過嚟咯。", "我唔係咁嘅意思，不過算啦。", "坐的士返去。", "現在幾點？", "明辨是非", "好。"):
            with self.subTest(text):
                self.assertEqual(yue.heard(text, 5.0)[1], [])
        # after the other guards: "haha" cut to two, then the chunk dropped
        self.assertEqual(yue.heard("哈哈哈哈哈你別過來！", 5.0), ("", ["repeat", "mandarin"]))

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


class SoundsTest(unittest.TestCase):
    """How a recogniser may hear a line's characters (yue.sounds): toneless Jyutping, n and l one, ng and no initial
    one, and codas by manner alone (-m, -n, -ng one; -p, -t, -k one). The pairs are our transcript's of Another World
    (鬼之牙, 獵耳國, 聶耳國, 劍翅) and characters chosen for the test."""

    def test_homophones_without_tones_sound_alike(self):
        self.assertEqual(yue.sounds("鬼之牙"), ["gwai", "zi", "aa"])  # gwai2 zi1 ngaa4
        self.assertEqual(yue.sounds("鬼之牙"), yue.sounds("鬼之衙"))

    def test_n_and_l_and_ng_and_no_initial_are_one(self):
        self.assertEqual(yue.sounds("獵耳國"), yue.sounds("聶耳國"))  # lip6 and nip6
        self.assertEqual(yue.sounds("鵝"), yue.sounds("柯"))  # ngo4 and o1
        self.assertNotEqual(yue.sounds("鳳凰"), yue.sounds("父王"))  # fung6 and fu6

    def test_codas_are_heard_by_manner_alone(self):
        self.assertEqual(yue.sounds("劍翅"), yue.sounds("見次"))  # gim3 and gin3
        self.assertEqual(yue.sounds("獵"), yue.sounds("列"))  # lip6 and lit6
        self.assertEqual(yue.sounds("生"), yue.sounds("山"))  # saang1 and saan1
        self.assertNotEqual(yue.sounds("生"), yue.sounds("新"))  # san1: the vowel stays
        self.assertNotEqual(yue.sounds("劍"), yue.sounds("結"))  # gim3 and git3: a nasal coda is no stop

    def test_a_syllable_of_a_nasal_alone_stays_and_a_mark_has_no_sound(self):
        self.assertEqual(yue.sounds("唔，吳"), ["m", "", "ng"])
        self.assertEqual(yue.sounds("A1"), ["", ""])

    def test_one_sound_per_character_read_in_its_line(self):
        line = "就可以掹走鬼之牙㗎啦，"
        self.assertEqual(len(yue.sounds(line)), len(line))
        self.assertEqual(yue.sounds(line)[5:8], yue.sounds("鬼之牙"))


class HongKongSpellingTest(unittest.TestCase):
    """The table against the Hong Kong Government's convention (yue_names.hk), and real names found by yue.spelt."""
    FIX = Path(__file__).parent / "fixtures" / "yue_names"
    # Spellings the rule does not give from any reading of the character: Hong Kong's own exceptions, kept in the table
    EXCEPTIONS = {("李", "Li"), ("吳", "Ng"), ("伍", "Ng"), ("羅", "Law"), ("蔡", "Choy"), ("葉", "Ip"),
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
        self.assertEqual(off, self.EXCEPTIONS)  # 525 of 553 spellings are the rule's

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
        # money collectively". With the rule's forms for every character's reading it was 343, against the same 3, on
        # 19,087 lines (these and five other sets: yue_names.hk).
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

    def test_董_and_涂_are_surnames_and_業_is_not_ip(self):
        from learnsubs.langs import yue_names
        self.assertEqual((yue_names.SURNAMES["董"], yue_names.SURNAMES["涂"]), (("Tung",), ("To",)))  # Tung Chee-hwa
        self.assertNotIn("ip", yue_names.spellings("業"))  # no Hong Kong name we can name writes 業 "trade" Ip

    def test_a_simplified_line_finds_surnames_its_traditional_copy_writes_otherwise(self):
        """A simplified line is read through its traditional copy, which writes 余 Yu as 餘 "remaining" in 同余文乐
        "with Yu Man-lok", 游 Yau as 遊 "roam", 范 Fan as 範 in 范生 "Mr Fan", 岳 Ngok as 嶽 in 岳生: those forms
        spell the surname too. 郁 Yuk stays 郁 in this converter's copy."""
        from learnsubs import langs, vocab
        from learnsubs.text import Cue
        spelt = langs.in_script(langs.get("yue"), "Hans").spelt
        for line, english, name in (("同余文乐倾偈", "Yu Man-lok", "余文乐"), ("同游天龙倾偈", "Yau Tin-lung", "游天龙"),
                                    ("范生同范志伟", "Fan Chi-wai", "范志伟"), ("岳生今日", "Ngok", None),
                                    ("我见到郁达夫。", "Yuk Tat-fu", "郁达夫")):
            keys = set(vocab.spellings([Cue(0, 1000, f"I met {english} and Mr Ngok Sang.")], hyphens=True)[0])
            found = {line[a:b] for _, a, b, _ in spelt([line], keys)}
            self.assertIn(name or "岳生", found, line)


class FilmWordsTest(unittest.TestCase):
    """A Cantonese film's own words (yue.py: nameable, guessed, unglued, knowing; vocab.film). Every cut of
    PyCantonese's below was printed by PyCantonese 5.0.0 on 2026-11-24."""
    cut = staticmethod(lambda tokenize, text: "|".join(w.core for w in tokenize(text)))

    def test_lexicon_is_e8_s(self):
        lines = Path("/Volumes/aux/git/learnsubs/work/chinese-support/experiments/e8-segmentation/out/pyc_lexicon.txt")
        if not lines.exists():  # outside the tree: checked on the machine that has it
            self.skipTest("E8's lexicon file is not on this machine")
        self.assertEqual(yue._lexicon(), frozenset(w for w in lines.read_text(encoding="utf-8").split("\n") if w))
        self.assertEqual(len(yue._lexicon()), 123_834)

    def test_proper_nouns_are_hkcancor_s_names(self):
        self.assertIn("香港", yue._proper())  # Hong Kong, tagged ns
        self.assertNotIn("大家", yue._proper())  # "everyone"

    def test_nameable(self):
        for word, ok in (("李嘉誠", True), ("郭志斌", True), ("香港", True), ("大家", False), ("我", False),
                         ("郭志斌話事人", False)):  # Li Ka-shing, Kwok Chi-bun, Hong Kong, "everyone", "I", too long
            self.assertEqual(yue.nameable(word), ok, word)

    def test_lexical(self):
        """Any word the splitter knows (_lexicon: rime-cantonese's table and HKCanCor), names among them: 零售 "retail"
        is in the table, though no word of HKCanCor's, so it can be a name (nameable) but is a word all the same."""
        for word, ok in (("零售", True), ("驪山", True), ("大家", True), ("零收", False), ("鬼之牙", False)):
            self.assertEqual(yue.lexical(word), ok, word)
        self.assertTrue(yue.nameable("零售"))
        from learnsubs import langs
        self.assertTrue(langs.in_script(langs.get("yue"), "Hant", transcribed=True).lexical("零售"))

    def test_guessed_words_are_the_words_alone(self):
        self.assertEqual(yue.guessed("佢係咪的士司機嚟㗎"), ["機嚟"])     # "is he a taxi driver?"
        self.assertEqual(yue.guessed("李嘉誠同梁振英都係香港人", {"李嘉誠": "", "梁振英": ""}), [])  # names are words
        # "this one must be Halu, brother Man": 文哥 is no guess once it is a name
        self.assertEqual(yue.guessed("誒呢位一定係哈魯文哥，"), ["哈魯", "文哥"])
        self.assertEqual(yue.guessed("誒呢位一定係哈魯文哥，", {"文哥": ""}), ["哈魯"])
        # a word guessed twice in a line is listed twice, as zh.guessed lists it
        self.assertEqual(yue.guessed("佢係咪的士司機嚟㗎？佢係咪的士司機嚟㗎"), ["機嚟", "機嚟"])

    def test_a_verdict_cuts_or_keeps_the_guess_alone(self):
        self.assertEqual(self.cut(yue.tokenize, "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機嚟|㗎")  # plain, as 4a
        # 司機 "driver" stays broken as PyCantonese broke it: a verdict on 機嚟 says nothing of 司 beside it. The known
        # loss of asking about each guess alone (the ruling of 2026-11-24: the neighbours did no better on real lines)
        tokenize = yue.knowing({}, {"機嚟": ["機", "嚟"]})
        self.assertEqual(self.cut(tokenize, "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機|嚟|㗎")
        self.assertEqual(self.cut(tokenize, "佢係咪的士司機嚟㗎？佢係咪的士司機嚟㗎"),  # at every place it stands
                         "佢|係|咪|的士|司|機|嚟|㗎|佢|係|咪|的士|司|機|嚟|㗎")
        self.assertEqual(self.cut(yue.knowing({}, {"機嚟": ["機嚟"]}), "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機嚟|㗎")

    def test_names_the_lexicon_knows_are_words(self):
        tokenize = yue.knowing({"李嘉誠": "", "梁振英": ""}, {})
        self.assertEqual(self.cut(tokenize, "李嘉誠同梁振英都係香港人"), "李嘉誠|同|梁振英|都|係|香港人")
        self.assertEqual(self.cut(yue.knowing({"郭志斌": ""}, {}), "郭志斌話"), "郭志斌|話")  # "Kwok Chi-bun says"

    def test_a_name_never_cuts_inside_a_dictionary_word(self):
        self.assertEqual(self.cut(yue.knowing({"家明": "kaming"}, {}), "大家明白"), "大家|明白")  # "everyone understands"

    def test_a_surname_joins_its_given_name(self):
        self.assertEqual(self.cut(yue.knowing({"大文": "taiman"}, {}), "陳大文今日"), "陳大文|今日")  # "Chan Tai-man today"
        kept = yue.knowing({}, {"大文": ["大文"]})
        self.assertEqual(self.cut(kept, "陳大文今日"), "陳大文|今日")
        # not a guess with no verdict (the free rule cuts 大|文 by 大 "big", 174), nor one the model cut, nor after a
        # character that is no surname
        self.assertEqual(self.cut(yue.knowing({}, {}), "陳大文今日"), "陳|大|文|今日")
        self.assertEqual(self.cut(yue.knowing({}, {"大文": ["大", "文"]}), "陳大文今日"), "陳|大|文|今日")
        self.assertEqual(self.cut(yue.knowing({"大文": ""}, {}), "我大文今日"), "我|大文|今日")

    def test_a_glued_particle_is_split_by_the_free_rule(self):
        # written after Step 1: if the measured GLUED keeps one of these whole, report it; don't move GLUED to fit
        for word, parts in (("機嚟", ["機", "嚟"]), ("走啦", ["走", "啦"]), ("無辜㗎", ["無辜", "㗎"])):  # particles 嚟, 啦, 㗎
            self.assertEqual(yue.unglued(word)[0], parts, word)
        self.assertEqual(yue.unglued("機嚟", sure=True)[0], ["機", "嚟"])
        # HKCanCor writes 嚟 "come" as 來: the number is its other character's, 機 "machine" (65)
        self.assertEqual(yue.unglued("機嚟"), (["機", "嚟"], 65))
        self.assertEqual(yue.unglued("雙髀"), (["雙髀"], 3))  # "both thighs": a word, kept
        self.assertEqual(yue.unglued("雙髀", sure=True)[0], ["雙", "髀"])
        self.assertEqual(yue.unglued("陳大文", {"大文": ""}, sure=True)[0], ["陳", "大文"])  # the film's names are words

    def test_readings_follow_the_film_s_words(self):
        tokenize = yue.knowing({"李嘉誠": ""}, {"機嚟": ["機", "嚟"]})
        self.assertEqual([w.above for w in tokenize("佢係咪的士司機嚟㗎")][4:7], ["si1", "gei1", "lai4"])
        self.assertEqual([w.above for w in tokenize("李嘉誠話")], ["lei5 gaa1 sing4", "waa6"])  # "Li Ka-shing says"

    # The riskiest places

    def test_a_name_across_two_guessed_words_cuts_them(self):
        # PyCantonese: 郭文|玥嗎, neither a lexicon word: "Kwok Man-yuet?"
        self.assertEqual(self.cut(yue.knowing({"郭文玥": ""}, {}), "郭文玥嗎"), "郭文玥|嗎")
        # 叫|我志斌得啦 "just call me Chi-bun": the guess left, 得啦, goes by the free rule
        self.assertEqual(self.cut(yue.knowing({"志斌": ""}, {}), "叫我志斌得啦"), "叫|我|志斌|得|啦")

    def test_a_name_beside_a_number(self):
        tokenize = yue.knowing({"郭志斌": ""}, {})
        self.assertEqual([(w.core, w.above) for w in tokenize("2個郭志斌")],
                         [("2", "loeng5"), ("個", "go3"), ("郭志斌", "gwok3 zi3 ban1")])
        self.assertEqual(self.cut(tokenize, "郭志斌2個"), "郭志斌|2|個")

    def test_the_longest_name_first_and_never_over_another(self):
        tokenize = yue.knowing({"郭志斌": "", "志斌": "", "斌哥": ""}, {})
        self.assertEqual(self.cut(tokenize, "郭志斌哥"), "郭志斌|哥")
        self.assertEqual(self.cut(tokenize, "斌哥同志斌"), "斌哥|同|志斌")  # "brother Bun and Chi-bun"

    def test_guesses_side_by_side_each_go_by_their_own_verdict(self):
        """Real lines of The Last Dance, as Qwen heard them. 到時正正經經著套西裝 "then dress properly in a suit":
        PyCantonese 到時|正正經|經著|套|西裝, two guesses side by side. A guess kept whole is a wall: nothing joins
        across it."""
        line = "到時正正經經著套西裝。"
        self.assertEqual(yue.guessed(line), ["正正經", "經著"])
        tokenize = yue.knowing({}, {"正正經": ["正正經"], "經著": ["經", "著"]})
        self.assertEqual(self.cut(tokenize, line), "到時|正正經|經|著|套|西裝")
        # both split: 經經 is no word, so each keeps its parts (正正經經 "properly" is not made one: no AABB rule)
        tokenize = yue.knowing({}, {"正正經": ["正正", "經"], "經著": ["經", "著"]})
        self.assertEqual(self.cut(tokenize, line), "到時|正正|經|經|著|套|西裝")
        # 做婚禮同做喪禮 "doing a wedding or a funeral": 做婚|禮同|做喪禮, three in a row, each cut or kept by its own
        # verdict, and 婚禮 "wedding" joined across the first two
        line = "做婚禮同做喪禮，喂。"
        self.assertEqual(self.cut(yue.tokenize, line), "做婚|禮同|做喪禮|喂")
        self.assertEqual(yue.guessed(line), ["做婚", "禮同", "做喪禮"])
        verdicts = {"做婚": ["做", "婚"], "禮同": ["禮", "同"], "做喪禮": ["做喪禮"]}
        self.assertEqual(self.cut(yue.knowing({}, verdicts), line), "做|婚禮|同|做喪禮|喂")
        verdicts["做喪禮"] = ["做", "喪禮"]  # 同做 is no word: 同 "and" and 做 "do" stay apart
        self.assertEqual(self.cut(yue.knowing({}, verdicts), line), "做|婚禮|同|做|喪禮|喂")

    def test_a_word_across_two_split_guesses_is_joined(self):
        """啲正仆街嚟㗎 "they're real bastards" (The Last Dance, ld2): PyCantonese 啲|正仆|街嚟㗎, both guesses split
        by the model; 仆街 "bastard" lies across them, its 仆 rarely a word alone (HKCanCor: once)."""
        line = "啲正仆街嚟㗎"
        self.assertEqual(yue.guessed(line), ["正仆", "街嚟㗎"])
        tokenize = yue.knowing({}, {"正仆": ["正", "仆"], "街嚟㗎": ["街", "嚟", "㗎"]})
        self.assertEqual(self.cut(tokenize, line), "啲|正|仆街|嚟|㗎")
        # cut by the free rule (unglued) they are as well known not to be one word
        self.assertEqual(self.cut(yue.knowing({}, {}), line), "啲|正|仆街|嚟㗎")
        # one ruled one word is a wall
        self.assertEqual(self.cut(yue.knowing({}, {"正仆": ["正仆"], "街嚟㗎": ["街", "嚟", "㗎"]}), line),
                         "啲|正仆|街|嚟|㗎")
        # 同圓|規畫個 "with compasses draw a": 圓規 "compasses" across them, 圓 never a word alone
        line = "同圓規畫個正六角形"
        self.assertEqual(yue.guessed(line), ["同圓", "規畫個", "正六角形"])
        tokenize = yue.knowing({}, {"同圓": ["同", "圓"], "規畫個": ["規", "畫", "個"], "正六角形": ["正六角形"]})
        self.assertEqual(self.cut(tokenize, line), "同|圓規|畫|個|正六角形")
        # a join is of whole parts only, and no part is cut again: with 規畫 "plan" a part, 圓+規畫 is no word, and
        # 規畫 survives
        tokenize = yue.knowing({}, {"同圓": ["同", "圓"], "規畫個": ["規畫", "個"], "正六角形": ["正六角形"]})
        self.assertEqual(self.cut(tokenize, line), "同|圓|規畫|個|正六角形")
        # the parts that touch no word across the boundary stay as given, even where they are no lexicon word
        line = "面向同雙手掹住條扶把"  # "face (the barre) and grab the barre with both hands"
        self.assertEqual(yue.guessed(line), ["面向同雙手", "掹住條扶把"])
        verdicts = {"面向同雙手": ["面向", "同", "雙手"], "掹住條扶把": ["掹住", "條", "扶把"]}
        self.assertEqual(self.cut(yue.knowing({}, verdicts), line), "面向|同|雙手|掹住|條|扶把")

    def test_no_join_of_two_common_words(self):
        """Where either character at the boundary is a common word alone (HKCanCor: more than GLUED times), the parts
        stay apart: 逗下|人得 "tease a bit, someone ...", not 下人 "servant" (下 alone 393 times)."""
        line = "咁你幫手逗下人得唔得啊？"  # "so can you help me tease someone a bit?" (The Last Dance)
        self.assertEqual(yue.guessed(line), ["逗下", "人得"])
        self.assertEqual(yue._hkcancor()[2]["下"], 393)
        self.assertEqual(self.cut(yue.knowing({}, {"逗下": ["逗", "下"], "人得": ["人", "得"]}), line),
                         "咁|你|幫手|逗|下|人|得|唔|得|啊")

    def test_no_join_after_a_measure_word(self):
        """A measure word before its noun stays apart, though a word list holds the two as one: 入間|房度 "into the
        room", not 間房 "a room". 間 is a measure word (HKCanCor's tag q) 143 of the 145 times it is a word alone,
        and 房 "room" is rare alone (13)."""
        line = "我跟佢走咗入間房度。"
        self.assertEqual(yue.guessed(line), ["入間", "房度"])
        self.assertIn("間房", yue._lexicon())
        self.assertIn("間", yue._measure_words())
        self.assertNotIn("仆", yue._measure_words())
        self.assertEqual(self.cut(yue.knowing({}, {"入間": ["入", "間"], "房度": ["房", "度"]}), line),
                         "我|跟|佢|走|咗|入|間|房|度")

    def test_a_joined_word_is_timed_across_the_aligner_s_words(self):
        """A transcript's word made of the end of one timed word and the start of the next (仆街 of 正仆|街嚟㗎) starts
        with its first character's share of the one and ends with its last's of the next (source_timing)."""
        from learnsubs.source_timing import by_character, inherit_timestamps
        from learnsubs.text import Cue
        line = "啲正仆街嚟㗎"
        words = yue.knowing({}, {"正仆": ["正", "仆"], "街嚟㗎": ["街", "嚟", "㗎"]})(line)
        timed = [{"word": "啲", "start": 1.0, "end": 1.2}, {"word": "正仆", "start": 1.2, "end": 1.6},
                 {"word": "街嚟㗎", "start": 1.6, "end": 2.2}]
        stats = inherit_timestamps([(Cue(1000, 2500, line), words)], timed, by_character(timed))
        self.assertEqual(stats["timed_words"], 5)
        self.assertEqual([w.core for w in words], ["啲", "正", "仆街", "嚟", "㗎"])
        self.assertEqual([(round(w.start, 3), round(w.end, 3)) for w in words],
                         [(1.0, 1.2), (1.2, 1.4), (1.4, 1.8), (1.8, 2.0), (2.0, 2.2)])

    def test_names_as_long_are_placed_leftmost_first(self):
        """志斌哥同陳大文哥 "Brother Chi-bun and Brother Tai-man Chan", with 志斌, 斌哥 "Brother Bun", 文哥 "Brother Man" and
        大文 all names: 志斌 starts before 斌哥, and 大文 before 文哥, so those are placed (and 陳 joins 大文), whatever
        order the names are given in."""
        names = ["志斌", "斌哥", "文哥", "大文"]
        for order in (names, names[::-1], names[1::2] + names[::2]):
            self.assertEqual(self.cut(yue.knowing(dict.fromkeys(order, "")), "志斌哥同陳大文哥"), "志斌|哥|同|陳大文|哥")
            self.assertEqual(yue.guessed("志斌哥同陳大文哥", order), [])

    def test_the_placement_is_the_same_in_every_process(self):
        """A set of strings is ordered differently in each process (PYTHONHASHSEED): the cut must not follow it, or a
        paid run and its offline replay would ask the model different things."""
        import subprocess, sys
        script = ("from learnsubs.langs import yue; n = {'志斌': '', '斌哥': '', '文哥': '', '大文': '', '陳大': ''}; "
                  "print([w.core for w in yue.knowing(n)('志斌哥同陳大文哥')], yue.guessed('斌哥同志斌哥', n), "
                  "sorted(yue._measure_words()), [w.core for w in yue.knowing({})('我跟佢走咗入間房度啲正仆街嚟㗎')])")
        out = {subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=True,
                              env={**__import__("os").environ, "PYTHONHASHSEED": seed}).stdout for seed in "1234"}
        self.assertEqual(len(out), 1, out)

    def test_parts_that_spell_the_guess_cut_it_and_no_others_do(self):
        # 我雙髀好痛 "my thighs hurt": 雙髀 "both thighs" is guessed, and the free rule keeps it whole (by 雙, 3)
        line = "我雙髀好痛"
        self.assertEqual(yue.guessed(line), ["雙髀", "好痛"])
        self.assertEqual(yue.unglued("雙髀"), (["雙髀"], 3))
        self.assertEqual(self.cut(yue.knowing({}, {"雙髀": ["雙", "髀"]}), line), "我|雙|髀|好|痛")
        # parts as long that spell other characters (双 simplified for 雙) are no verdict, as in Mandarin (zh.knowing):
        # the free rule keeps it whole (vocab._said gives knowing parts cut from the word itself)
        for parts in (["双", "髀"], ["雙", "腳"], ["雙髀好"], ["雙"]):
            self.assertEqual(self.cut(yue.knowing({}, {"雙髀": parts}), line), "我|雙髀|好|痛", parts)

    def test_a_guess_not_judged_goes_by_the_free_rule(self):
        self.assertEqual(self.cut(yue.knowing({}, {}), "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機|嚟|㗎")
        self.assertEqual(self.cut(yue.knowing({}), "我哋去音樂會"), "我哋|去|音樂|會")  # no guess: as PyCantonese cut it

    def test_a_line_with_no_film_words_is_cut_as_tokenize_cuts_it(self):
        tokenize = yue.knowing({"郭志斌": ""}, {"機嚟": ["機", "嚟"]})
        for line in ("佢哋喺邊度？", "我有2個仔", "阿John話close file", "3：15見", "$20"):
            self.assertEqual([(w.surface, w.core, w.above, w.roman) for w in tokenize(line)],
                             [(w.surface, w.core, w.above, w.roman) for w in yue.tokenize(line)], line)

    def test_a_simplified_line(self):
        """A supplied simplified source: each rule reads the traditional copy, and the words keep the characters as
        written (佢系咪的士司机嚟㗎 "is he a taxi driver?")."""
        from learnsubs import langs
        hans = langs.in_script(langs.get("yue"), "Hans")
        line = "佢系咪的士司机嚟㗎"
        self.assertEqual(hans.guessed(line), ["机嚟"])
        self.assertEqual(yue.guessed(line), ["系咪", "机嚟㗎"])  # read as written: not so
        tokenize = hans.knowing({}, {"机嚟": ["机", "嚟"]})
        self.assertEqual([(w.core, w.above) for w in tokenize(line)][4:7], [("司", "si1"), ("机", "gei1"), ("嚟", "lai4")])
        self.assertEqual(hans.unglued("机嚟"), (["机", "嚟"], 65))
        self.assertTrue(hans.nameable("郭志斌"))
        self.assertFalse(hans.nameable("大家"))
        self.assertEqual(self.cut(hans.knowing({"李嘉诚": ""}, {}), "李嘉诚话"), "李嘉诚|话")  # "Li Ka-shing says"
        self.assertEqual(self.cut(hans.knowing({"大文": ""}, {}), "陈大文今日"), "陈大文|今日")  # 陈 as 陳, a surname

    def test_the_language_has_the_rules(self):
        from learnsubs import langs
        lang = langs.get("yue")
        self.assertEqual((lang.knowing, lang.guessed, lang.unglued, lang.nameable), (yue.knowing, yue.guessed,
                                                                                    yue.unglued, yue.nameable))
        hant = langs.in_script(lang, "Hant")
        self.assertEqual(self.cut(hant.knowing({}, {"機嚟": ["機", "嚟"]}), "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機|嚟|㗎")

    def test_a_film_of_1500_lines_is_split_quickly(self):
        """knowing's tokenize runs once a line in a job: 1,500 of HKCanCor's lines, with 60 names and 300 judged
        words (each kept whole: so every guess is looked up). Measured 2026-11-24: about 1 s, as tokenize's own."""
        import pycantonese
        lines = ["".join(w for w in words if w) for words in pycantonese.hkcancor().words(by_utterance=True)]
        lines = [l for l in lines if len(l) > 5]
        given = "斌明文華強偉輝傑欣詩慧國家嘉俊志生日一大芬嫻娥堅謙堯鵬茂霞蓉瑤菁鈞茵昕杰鈺嫣根柱燊泰驊樺嬅寰寵應影珮帆臻創奕憶伊起汶嶺達"
        names = {f"郭{c}": "" for c in given[:60]}
        words = {}
        for line in lines:
            for g in yue.guessed(line, names):
                words.setdefault(g, [g])
            if len(words) >= 300:
                break
        words = dict(list(words.items())[:300])
        self.assertEqual((len(names), len(words)), (60, 300))
        tokenize = yue.knowing(names, words)
        start = time.perf_counter()
        for line in lines[:1500]:
            tokenize(line)
        self.assertLess(time.perf_counter() - start, 10)


class ReadingsTest(unittest.TestCase):
    """Words real runs read wrong (yue._WORDS): The Last Dance, two paid excerpts, 2026-11-24."""

    def test_the_particle_咯_is_lo3(self):
        from learnsubs.langs import yue
        self.assertEqual(yue.jyutping("佢知就得咯。")[4], "lo3")  # "as long as he knows, that's fine"
        self.assertEqual(yue.jyutping("咯血")[0], "gok1")  # "cough blood": as ToJyutping reads it
        self.assertEqual(yue.jyutping("咯痰")[0], "gok1")  # "cough phlegm"

    def test_a_particle_closing_a_clause_is_read_as_the_conventions_write_it(self):
        # CantoCaptions' particle table, where ToJyutping reads another syllable (another word's: 嚕 lou1 of 嚕囌
        # "nagging"); the tone of the others is left, a transcript doesn't write it
        from learnsubs.langs import yue
        last = lambda text: yue.jyutping(text)[len(text.rstrip("。？！，")) - 1]
        for text, reading in (("唔得㗇", "gaa5"),        # "that won't do"
                              ("好嘢嚱？", "he2"),       # "great, eh?"
                              ("佢走咗嚛。", "lok3"),     # "he's gone now"
                              ("準備好嚕。", "lu3")):     # "it's ready" (Tatoeba)
            self.assertEqual(last(text), reading, text)
        self.assertEqual(yue.jyutping("佢走咗嚛喎")[3], "lok3")  # before another particle
        # not inside a word of the lexicon ("gurgle", lu4 there), nor before a word
        self.assertEqual(last("咕嚕。"), "lu4")
        self.assertEqual(yue.jyutping("嚛佢")[0], "huk1")
        # the pairs that differ only in tone, or in n and l, are left: 嗎 maa1, 呀 aa3, 呢 ne1, 嗱 naa4
        for text, reading in (("係嗎？", "maa1"), ("係呀。", "aa3"), ("你呢？", "ne1")):
            self.assertEqual(last(text), reading, text)

    def test_a_file_that_follows_the_table_has_its_particles_read_by_it(self):
        # A supplied file whose particles' characters tell their tone (follows_table): each sentence-final particle
        # closing a clause read as CantoCaptions' table reads it, where ToJyutping and the house rules give another
        # tone or syllable. Lines made up for the test.
        from learnsubs.langs import yue
        for text, at, plain, table in (("你去邊度呀？", 4, "aa3", "aa4"),     # "where are you going?"
                                       ("係嗎？", 1, "maa1", "maa5"),         # "is it?"
                                       ("保護佢喇吓", 4, "haa5", "haa2"),     # "protect him, OK?"
                                       ("好嘢嗬", 2, "ho4", "ho2"),           # "great, eh"
                                       ("唔係嘎？", 2, "gaa1", "gaa4"),       # "isn't it?"
                                       ("係咪𡅅", 2, "ngaak6", "aak3"),       # "right?"
                                       ("好咧", 1, "le2", "le4"),             # "fine, then"
                                       ("去咗嘞", 2, "laa3", "laak3")):       # "has gone"
            with self.subTest(text):
                self.assertEqual(yue.jyutping(text)[at], plain)
                self.assertEqual(yue.jyutping(text, table=True)[at], table)
        for text, at, reading in (("呀媽，你好", 0, "aa3"),   # not closing a clause: "mum, hello"
                                  ("你呢？", 1, "ne1"),       # n and l are left as said: 呢 ne1, not le1
                                  ("點解嘅呢？", 2, "ga3"),    # 嘅 before 呢 is ga3, as their table of pairs has it
                                  ("睇下。", 1, "haa5"),       # 下 "a bit" and 罷 are words too, left
                                  ("咕嚕。", 1, "lu4")):       # inside a word of the lexicon ("gurgle")
            with self.subTest(text):
                self.assertEqual(yue.jyutping(text, table=True)[at], reading)
        # every other character as without the table
        line = "佢話呀，我哋今日食咗飯㗎喇。"  # "he said, we've eaten today"
        self.assertEqual([r for i, r in enumerate(yue.jyutping(line, table=True)) if i != 2],
                         [r for i, r in enumerate(yue.jyutping(line)) if i != 2])

    def test_what_follows_the_table(self):
        # It writes a particle only the table has (outside the Basic Multilingual Plane: 𠸏 𠻺 𡁜...), both 喇 laa3 and 啦
        # laa1, the rarer at least a tenth of the two, and 啊 aa3 more than 呀 (the table's aa4). Lines made up.
        from learnsubs.langs import yue
        table = ["我走喇。", "一齊去啦", "係咪佢做㗎𠸏？", "好啊", "唔好啊"]  # "I'm off", "let's go", "did he do it?"
        self.assertTrue(yue.follows_table(table))
        self.assertFalse(yue.follows_table([l.replace("𠸏", "") for l in table]))  # no character only the table has
        self.assertFalse(yue.follows_table([l.replace("啦", "喇") for l in table]))  # 喇 for both, as HKCanCor writes
        self.assertFalse(yue.follows_table(table + ["係呀", "好呀", "對呀"]))  # 呀 for aa3, as UD and Tatoeba write
        # a transcript: Qwen writes no 喇 and none of those characters (The Last Dance, as it heard it)
        self.assertFalse(yue.follows_table(["咩事咁火啊？", "飲茶啦，老屎忽！", "唔使理佢，佢係噉嘅。"]))

    def test_a_reading_by_the_table_is_the_lang_s_for_a_file_that_follows_it(self):
        from learnsubs import langs
        lang = langs.in_script(langs.get("yue"), "Hant", table=True)
        [word] = [w for w in lang.tokenize("你去邊度呀？") if w.core == "呀"]
        self.assertEqual(word.above, "aa4")
        [word] = [w for w in langs.in_script(langs.get("yue"), "Hant").tokenize("你去邊度呀？") if w.core == "呀"]
        self.assertEqual(word.above, "aa3")
        with self.assertRaises(ValueError):  # Mandarin has no table
            langs.in_script(langs.get("zh"), "Hant", table=True)

    def test_哩_is_read_as_tojyutping_reads_it(self):
        # 哩 le5 was tried and withdrawn: HKCanCor writes 哩 for 呢 "this" (272 of 275 read ni1), which closes a
        # clause too (最後哩， "the last... this,"; 哩吓點算？ "what now?")
        from learnsubs.langs import yue
        for text in ("奇妙哩。", "最後哩，", "哩吓點算？"):
            self.assertEqual(yue.jyutping(text)[text.index("哩")], "li1", text)

    def test_下_after_逗_is_a_bit(self):
        from learnsubs.langs import yue
        line = "咁你幫手逗下人得唔得啊？"  # "so can you help me tease someone a bit?" (The Last Dance, as Qwen heard it)
        self.assertEqual(yue.jyutping(line)[4:6], ["dau6", "haa5"])
        self.assertEqual(yue.jyutping("逗下午")[1], "haa6")  # "afternoon" after it stays as ToJyutping reads it

    def test_行_is_the_trade_in_its_words(self):
        from learnsubs.langs import yue
        line = "咪就行外人同行內人嘅分別咯。"  # "that's the difference between an outsider and an insider to the trade"
        self.assertEqual([yue.jyutping(line)[i] for i in (2, 5, 6)], ["hong4", "tung4", "hong4"])
        # 同 "with" before another 行 word is left as ToJyutping reads it
        for line in ("同行政長官", "同行李", "同行動"):  # "with the Chief Executive", "with the luggage", "with the operation"
            self.assertEqual(yue.jyutping(line)[1], "hang4", line)
        self.assertEqual(yue.jyutping("同行外人")[:2], ["tung4", "hong4"])  # "and outsiders"
        for word, reading in (("行業", "hong4"), ("行情", "hong4"), ("銀行", "hong4"), ("行家", "hong4"),
                              ("行街", "haang4"), ("進行", "hang4")):  # left as ToJyutping reads them
            self.assertEqual(yue.jyutping(word)[word.index("行")], reading, word)


def bench_source(lines, lang=None) -> dict:
    """A src_aligned.json value of (start, text) lines, a second each, its words (as `lang` tokenizes them, Cantonese
    by default) spread evenly over it."""
    from learnsubs import langs
    lang = lang or langs.get("yue")
    cues = []
    for start, text in lines:
        words = lang.tokenize(lang.clean(text))
        step = 1 / max(1, len(words))
        cues.append({"start": start, "end": start + 1, "offset": 0, "text": lang.clean(text), "words": [
            {**vars(w), "start": start + k * step, "end": start + (k + 1) * step, "score": 1.0}
            for k, w in enumerate(words)]})
    return {"lang": "yue", "cues": cues}


class SourceBenchTest(unittest.TestCase):
    """The debugger's comparison of the subtitles (first) with the transcript (yue.compare_words): interjections are
    sounds, one word's spellings are one word, particles are counted apart, and words alike only without tone are
    homophones. Lines made up, or a transcript's own (aw30, Another World, as Qwen heard it)."""

    def kinds(self, sub: str, heard: str, sub_lang=None) -> list[tuple]:
        from learnsubs import langs
        from learnsubs.debug.compare import compare, flat
        a, b = bench_source([(10, sub)], sub_lang), bench_source([(10, heard)])
        w, h = flat(a), flat(b)
        return [(w[p["sub"]][1]["core"] if p["sub"] is not None else None,
                 h[p["heard"]][1]["core"] if p["heard"] is not None else None, p["kind"], *p.get("notes", ()))
                for p in compare(a, b, langs.get("yue"))["pairs"] if p["kind"] != "equal" or p.get("notes")]

    def test_interjections_and_screams_are_sounds(self):
        # "mm, have you eaten?"; "ah! go quickly!" (aw30's transcript); "ouch!", cut 哎|呀; a scream of 啊 after 啊
        self.assertEqual(self.kinds("你食咗飯未啊？", "嗯，你食咗飯未啊？"), [(None, "嗯", "sound")])
        self.assertEqual(self.kinds("快啲走", "啊！快啲走！"), [(None, "啊", "sound")])
        self.assertEqual(self.kinds("好痛", "哎呀！好痛"), [(None, "哎", "sound"), (None, "呀", "sound")])
        self.assertEqual(self.kinds("走", "啊！啊啊！走"), [(None, "啊", "sound")] * 3)
        self.assertEqual(self.kinds("係你", "Oh，係你"), [(None, "Oh", "sound")])  # "oh, it's you"
        # two sounds written differently, not one sound written two ways ("sigh" and "mm")
        self.assertEqual(self.kinds("唉，算啦", "嗯，算啦"), [("唉", "嗯", "sound")])
        # 喂 "hey" is a word the conventions always write
        self.assertEqual(self.kinds("你係邊個？", "喂，你係邊個？"), [(None, "喂", "only-heard")])

    def test_one_word_spelt_two_ways_or_in_either_script_is_equal(self):
        # "I want to go back home": 返 and 翻 faan1 "back"; "give me the money": 畀 and 俾; "it won't do like that": 噉樣
        # and 咁樣
        self.assertEqual(self.kinds("我要返屋企", "我要翻屋企"), [("返", "翻", "equal", "script")])
        self.assertEqual(self.kinds("畀錢我", "俾錢我"), [("畀錢", "俾錢", "equal", "script")])
        self.assertEqual(self.kinds("噉樣唔得", "咁樣唔得")[0], ("噉樣", "咁樣", "equal", "script"))
        # "I'm leaving now": 而家 and 宜家, the conventions' pair; "what did he say": 説 and 說, one form
        self.assertEqual(self.kinds("我而家走", "我宜家走"), [("而家", "宜家", "equal", "script")])
        self.assertEqual(self.kinds("佢説乜", "佢說乜"), [])
        # "let's go and eat": a simplified source against a traditional transcript
        from learnsubs import langs
        hans = langs.in_script(langs.get("yue"), "Hans")
        self.assertEqual(self.kinds("我哋去食饭", "我哋去食飯", hans), [("食饭", "食飯", "equal", "script")])

    def test_a_particle_in_another_tone_is_spelling_and_another_or_none_is_noted_a_particle(self):
        # "I'm leaving now": 喇 laa3 and 啦 laa1, the transcript's 啦 glued to its verb (走啦); "it's dear": 吖 aa1 and
        # 啊 aa3, 㗎 and 嘅; "he says he isn't coming": 喎 dropped
        self.assertEqual(self.kinds("我走喇", "我走啦"), [("走", "走啦", "spelling", "split", "particle"),
                                                    ("喇", None, "spelling", "split", "particle")])
        self.assertEqual(self.kinds("好貴吖", "好貴啊"), [("吖", "啊", "spelling", "particle")])
        self.assertEqual(self.kinds("好貴㗎", "好貴嘅"), [("㗎", "嘅", "different", "particle")])
        self.assertEqual(self.kinds("佢唔嚟喎", "佢唔嚟"), [("喎", None, "only-written", "particle")])
        # 嘅 "'s" inside a clause is no particle ("my friend has come")
        self.assertEqual(self.kinds("我嘅朋友嚟咗", "我朋友嚟咗"), [("嘅", None, "only-written")])

    def test_words_alike_only_without_tone_are_homophones(self):
        # "he chipped a tooth" against "a sprout" (both ngaa4); "his tummy" (tou5) against "his bunny" (tou3)
        self.assertEqual(self.kinds("整崩咗隻牙", "整崩咗隻芽"), [("牙", "芽", "different", "homophone")])
        self.assertEqual(self.kinds("佢個肚仔", "佢個兔仔"), [("肚仔", "兔仔", "different", "homophone")])

    def test_the_summary_counts_particles_for_cantonese_and_not_for_mandarin(self):
        from learnsubs import langs
        from learnsubs.debug.compare import NOTES, compare
        a, b = bench_source([(10, "我走喇")]), bench_source([(10, "我走")])
        self.assertEqual(compare(a, b, langs.get("yue"))["summary"]["notes"],
                         {"split": 0, "script": 0, "homophone": 0, "moved": 0, "particle": 1})
        zh = langs.get("zh")
        a, b = bench_source([(10, "我走了")], zh), bench_source([(10, "我走")], zh)
        self.assertEqual(tuple(compare(a, b, zh)["summary"]["notes"]), NOTES)
