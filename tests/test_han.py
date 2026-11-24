"""Chinese's two scripts: the converter between them, OpenCC 1.4.2 (PyPI `OpenCC`, the official package)."""
import json
import unittest
from importlib.metadata import version
from pathlib import Path
from unittest.mock import patch

from opencc import OpenCC

from learnsubs import langs
from learnsubs.langs import han

# Lines of Link Click (episodes 1 to 3) and The Last Dance with their official track in the other script: `to_hant`
# holds lines s2tw writes as the traditional track does (of e4-conversion's q9 items, where s2tw's pick at a
# one-to-many position was the track's), `to_hans` lines to_hans writes as the simplified track does, nine of them
# with 著 as the particle. Neither film's tracks have 著名 or 顯著: Converting.test_to_hans holds those.
# `to_hant_wrong` holds where s2tw's pick is not the track's (KnownLimits).
FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "han.json").read_text())


class Package(unittest.TestCase):
    def test_the_converter_is_opencc_1_4_2(self):
        self.assertEqual(version("OpenCC"), "1.4.2")

    def test_t2s_and_s2tw_keep_length(self):
        for config, text in (("t2s", "這個世界最令人難受的是「窮」"), ("s2tw", "这个世界最令人难受的是“穷”"),
                             ("t2s", "嗰個人喺邊度"), ("s2tw", "头发 发现 面条 里面")):
            self.assertEqual(len(OpenCC(config).convert(text)), len(text), (config, text))

    def test_mandarin_t2s_is_what_the_old_package_gave(self):
        # 3,583 film lines gave identical output under both packages (e4-conversion); these are the pipeline's own cases
        self.assertEqual(OpenCC("t2s").convert("陸光這什麼情況啊"), "陆光这什么情况啊")
        self.assertEqual(OpenCC("t2s").convert("跟著我"), "跟著我")  # t2s leaves 著: han.to_hans handles it


class Tables(unittest.TestCase):
    def test_six_hong_kong_characters_count_for_neither_script(self):
        for c in "晒吓响糍恒咤":
            self.assertNotIn(c, langs.HAN_ONLY["Hans"]); self.assertNotIn(c, langs.HAN_ONLY["Hant"])


class ScriptOf(unittest.TestCase):
    def test_the_majority_decides(self):
        # 22 characters only one script writes in each set (the bar is 20)
        hant = ["這個世界最令人難受的是窮", "我們當喃嘸師傅的說句好聽的就是吃十方飯", "說句難聽的就是發死人財",
                "想要得到別人尊重還是請你們幫個忙"]
        hans = ["这个世界最令人难受的是穷", "我们当喃呒师傅的说句好听的就是吃十方饭", "说句难听的就是发死人财",
                "想要得到别人尊重还是请你们帮个忙"]
        self.assertEqual(han.script_of(hant, "Hans"), "Hant")
        self.assertEqual(han.script_of(hans, "Hant"), "Hans")

    def test_a_film_title_in_the_other_script_does_not(self):
        lines = ["我们昨晚看了樂來越愛你", "这部电影让人难过得说不出话来", "你们觉得这个导演怎么样",
                 "还是那个导演的电影讓人难过", "他们说这样的电视剧没什么意思"]   # 29 simplified-only, 4 traditional-only
        self.assertEqual(han.script_of(lines, "Hant"), "Hans")

    def test_thin_evidence_is_the_default(self):
        self.assertEqual(han.script_of(["你好", "OK", "Hello there"], "Hant"), "Hant")
        self.assertEqual(han.script_of(["你好", "這"], "Hans"), "Hans")
        self.assertEqual(han.script_of([], "Hans"), "Hans")


class Converting(unittest.TestCase):
    def test_the_fixture(self):
        for s, t in FIXTURE["to_hant"]:
            with self.subTest(simplified=s):
                self.assertEqual(han.to_hant(s), t)
        for t, s in FIXTURE["to_hans"]:
            with self.subTest(traditional=t):
                self.assertEqual(han.to_hans(t), s)

    def test_to_hans(self):
        self.assertEqual(han.to_hans("跟著我"), "跟着我")
        self.assertEqual(han.to_hans("他很著名"), "他很著名")
        self.assertEqual(han.to_hans("效果很顯著"), "效果很显著")  # "the effect is marked"
        self.assertEqual(han.to_hans("他說「你好」"), "他说“你好”")
        self.assertEqual(han.to_hans("嗰個人"), "嗰个人")          # t2s alone gives 𠮶 (U+20BB6)
        self.assertEqual(han.to_hans("这个人"), "这个人")
        self.assertEqual(han.to_hans("他說『好』"), "他说‘好’")

    def test_to_hant(self):
        self.assertEqual(han.to_hant("他说“你好”"), "他說「你好」")
        self.assertEqual(han.to_hant("头发"), "頭髮")
        self.assertEqual(han.to_hant("樂來越愛你"), "樂來越愛你")

    def test_to_hant_changes_double_quotation_marks_only_and_only_beside_han_characters(self):
        # ’ is the apostrophe of English words in these subtitles
        self.assertEqual(han.to_hant("don’t stop"), "don’t stop")
        self.assertEqual(han.to_hant("他说“don’t”"), "他說「don’t」")
        self.assertEqual(han.to_hant("“Hello”"), "“Hello”")

    def test_length_is_kept_in_code_points(self):
        for text in ("嗰個𡃁仔", "他說「你好」", "这个世界"):
            self.assertEqual(len(han.to_hans(text)), len(text)); self.assertEqual(len(han.to_hant(text)), len(text))


class CantoneseRulesTest(unittest.TestCase):
    def test_each_rule(self):
        cases = [("我系学生", "我係學生"),      # "I am a student": 系 "to be"
                 ("系统", "系統"), ("体系", "體系"), ("派系", "派系"),  # "system", "system", "faction": 系 kept
                 ("联系", "聯繫"), ("关系", "關係"),  # "contact" keeps 繫; "relation" is 係 already
                 ("系咪", "係咪"),              # "isn't it"
                 ("𠮶个", "嗰個"), ("揾工", "揾工"),  # "that one", "look for work"
                 ("做晒", "做晒"), ("晒太阳", "曬太陽"),  # "all done"; "sunbathe" keeps 曬
                 ("等吓", "等吓"), ("吓一跳", "嚇一跳"),  # "wait a bit"; "gave a start" keeps 嚇 "scare"
                 ("郁手", "郁手"), ("忧郁", "憂鬱"),  # "make a move"; "melancholy" keeps 鬱
                 ("哗", "嘩"),                  # "wow"
                 ("噶喇", "㗎喇"), ("你咧？", "你呢？"),  # particles: 噶 to 㗎, 咧 to 呢 ("and you?")
                 ("箇", "個"), ("呢只狗", "呢隻狗"), ("一只狗", "一隻狗"),  # "this dog", "a dog": 隻 the measure word
                 ("只系", "只係")]              # "it's only": 只 "only" kept
        for simplified, traditional in cases:
            with self.subTest(simplified):
                self.assertEqual(han.to_hant(simplified, cantonese=True), traditional)
                self.assertEqual(len(han.to_hant(simplified, cantonese=True)), len(simplified))

    def test_mandarin_is_converted_as_before(self):
        for line in ("我系学生", "你咧？", "一只狗"):
            self.assertEqual(han.to_hant(line), OpenCC("s2tw").convert(line))

    def assert_cantonese(self, cases):
        for simplified, traditional in cases:
            with self.subTest(simplified):
                self.assertEqual(han.to_hant(simplified, cantonese=True), traditional)
                self.assertEqual(len(traditional), len(simplified))

    def test_tie_is_to_be(self):
        # Where s2tw gives 繫 "tie" for 系, rule 2 makes it 係 (25 times in the experiment's transcripts)
        self.assertEqual(han.to_hant("即系好犀利", cantonese=True), "即係好犀利")  # "that is, really amazing"

    def test_huh_and_a_bit_but_not_scare(self):
        # s2tw makes every 吓 嚇 "scare"; rule 6 makes it 吓 again but where it means "scare"
        self.assert_cantonese([("吓？", "吓？"),                      # "huh?"
                               ("高少少吓。", "高少少吓。"),          # "a bit higher"
                               ("高少少吓啦", "高少少吓啦"),          # "a bit higher, come on"
                               ("吓话？", "吓話？"),                  # "huh, what did you say?"
                               ("吓咩？", "吓咩？"),                  # "huh, what?"
                               ("吓吓都系咁", "吓吓都係噉"),          # "it's like that every time"
                               ("一吓就", "一吓就"),                  # "all at once"
                               ("咁样吓，", "噉樣吓，"),              # "like this, a bit,"
                               ("睇吓我", "睇吓我"),                  # "take a look at me"
                               ("等吓", "等吓"),                      # "wait a moment"
                               ("等吓一齐去", "等吓一齊去"),          # "let's go together in a moment"
                               ("试吓得唔得", "試吓得唔得"),          # "try whether it works"
                               ("帮吓手", "幫吓手"),                  # "lend a hand"
                               ("帮吓我", "幫吓我"),                  # "help me out"
                               ("借吓你支笔", "借吓你支筆"),          # "borrow your pen a moment"
                               ("用吓你部电脑", "用吓你部電腦"),      # "use your computer a moment"
                               ("唞吓先", "唞吓先"),                  # "rest a bit first"
                               ("佢话‘吓’", "佢話‘吓’"),              # "he said 'huh'"
                               ("唔好吓我", "唔好嚇我"),              # "don't scare me"
                               ("吓我一跳", "嚇我一跳"),              # "gave me a start"
                               ("吓一跳", "嚇一跳"),                  # "gave a start"
                               ("自己吓自己", "自己嚇自己"),          # "scaring yourself"
                               ("吓你哋", "嚇你哋"),                  # "scare you all"
                               ("俾佢吓到", "畀佢嚇到"),              # "got scared by him"
                               ("吓亲", "嚇親"),                      # "startled"
                               ("吓死", "嚇死"),                      # "scared to death"
                               ("吓窒", "嚇窒"),                      # "stunned with fright"
                               ("惊吓。", "驚嚇。"),                  # "fright"
                               ("恐吓", "恐嚇")])                     # "threaten"

    def test_scare_before_a_word_that_follows_scare(self):
        # 嚇 "scare" stays before 咗 (done), 走 "away", 醒 "awake", 大 "grown up", as it does before 親 and 到
        self.assert_cantonese([("吓咗一跳", "嚇咗一跳"),              # "got a start"
                               ("吓走", "嚇走"),                      # "scare away"
                               ("吓走晒啲雀", "嚇走晒啲雀"),          # "scared all the birds away"
                               ("吓醒", "嚇醒"),                      # "startled awake"
                               ("我唔系吓大嘅", "我唔係嚇大嘅"),      # "I don't scare easily" (not scared into growing up)
                               ("吓？走啦", "吓？走啦")])             # "huh? let's go": a mark between

    def test_a_bit_before_everyone(self):
        # 大 keeps 嚇 "scare" (嚇大 "scared into growing up") but not in 大家 "everyone" or 大自 (大自然 "nature")
        self.assert_cantonese([("提醒吓大家", "提醒吓大家"),          # "just reminding everyone"
                               ("我唔系吓大嘅", "我唔係嚇大嘅"),      # "I don't scare easily": unchanged
                               ("吓走", "嚇走"),                      # "scare away": unchanged
                               ("亲近吓大自然", "親近吓大自然")])     # "get a bit closer to nature" (Tatoeba)

    def test_move_but_not_gloom(self):
        # s2tw makes every 郁 鬱 "gloomy"; rule 7 makes it 郁 "move" outside these words
        self.assert_cantonese([("唔好郁", "唔好郁"),          # "don't move"
                               ("忧郁", "憂鬱"),              # "melancholy"
                               ("阴郁", "陰鬱"),              # "gloomy"
                               ("郁郁寡欢", "鬱鬱寡歡"),      # "depressed and joyless"
                               ("郁结", "鬱結"),              # "pent-up"
                               ("郁闷", "鬱悶")])             # "stifled"

    def test_the_particle_ne(self):
        self.assert_cantonese([("其实咧，", "其實呢，"),      # "actually..."
                               ("有咩分别咧？", "有咩分別呢？"),  # "what's the difference?"
                               ("大大咧咧", "大大咧咧"),      # "happy-go-lucky"
                               ("咧嘴笑", "咧嘴笑"),          # "grin"
                               ("咧开嘴", "咧開嘴")])         # "grin"

    def test_the_measure_word_but_not_only(self):
        # s2tw already writes 隻 in 呢只手, 一只狗, and in 半只鹅 "half a goose", 几只 "a few", 两只 "two"; it leaves 只
        # after 嗰, 同一 and 萬一
        self.assert_cantonese([("呢只手", "呢隻手"),          # "this hand"
                               ("嗰只系", "嗰隻係"),          # "that one is"
                               ("一只狗", "一隻狗"),          # "a dog"
                               ("同一只", "同一隻"),          # "the same one"
                               ("万一只系", "萬一只係"),       # "what if it's only"
                               # s2tw itself writes 隻 here, and no rule turns it back: "can only" keeps 隻
                               ("唯一只能", "唯一隻能")])

    def test_the_measure_word_after_the_characters_measured_to_take_it(self):
        # HKCanCor's own lines, sent round through to_hans: 隻 after 哩 (its 1990s spelling of 呢 "this"), 咗 (a verb's
        # "done"), 邊 "which", 成 "whole", 住 (a verb's "-ing")
        self.assert_cantonese([("哩只唔系.", "哩隻唔係."),                         # "this one isn't"
                               ('我"宁愿"屋企人煲咗只龟.', '我"寧願"屋企人煲咗隻龜.'),  # "I'd 'rather' my family stewed the turtle"
                               ("唔记得边只嘞.", "唔記得邊隻嘞."),                 # "I forget which one"
                               ("唔慌唔fit嚹,成只熊猫噉囖.", "唔慌唔fit嚹,成隻熊貓噉囖."),  # "of course it fits, like a whole panda"
                               ("跟住只龟死咗.", "跟住隻龜死咗.")])               # "then the turtle died"

    def test_only_after_those_characters_stays_only(self):
        # From real text outside that corpus (Tatoeba, HKEval, WSYue-eval, rime-cantonese): after 哩 咗 邊 成 住, 只
        # before 有 係 要 不 可 怕 能 starts a word for "only"; 呢 and 嗰 are not guarded
        self.assert_cantonese([("变成只系一种语言", "變成只係一種語言"),  # "became only one language"
                               ("证明咗只有", "證明咗只有"),              # "proved that only"
                               ("谂住只系试", "諗住只係試"),              # "intended only to try"
                               ("成只狗", "成隻狗"),                      # "a whole dog"
                               ("断咗只脚", "斷咗隻腳"),                  # "broke a leg"
                               ("呢只系", "呢隻係")])                     # "this one is"

    def test_back_but_not_turn_over(self):
        # The recogniser writes 翻 for 返 "back" (aw30: 27 times, 26 of them 返 in the human text); 翻 "turn over,
        # translate, overturn" stays in its words
        self.assert_cantonese([("我翻屋企食饭", "我返屋企食飯"),      # "I'm going home to eat"
                               ("搵翻佢", "揾返佢"),                  # "find him again"
                               ("翻嚟啊！", "返嚟啊！"),              # "come back!"
                               ("你翻去先啦", "你返去先啦"),          # "you go back first"
                               ("帮我翻译", "幫我翻譯"),              # "translate it for me"
                               ("我要推翻佢", "我要推翻佢"),          # "I want to overthrow him"
                               ("翻开本书", "翻開本書"),              # "open the book"
                               ("买翻版碟", "買翻版碟"),              # "buy a pirated disc"
                               ("架车翻侧咗", "架車翻側咗"),          # "the car tipped over"
                               ("翻来覆去", "翻來覆去")])             # "tossing and turning"

    def test_no_word_of_turning_is_made_back(self):
        # every word on the list, alone and with "back" beside it: "go back and translate", "overthrew him and came back"
        for word in han._TURN:
            with self.subTest(word):
                self.assertEqual(han.to_hant(word, cantonese=True), word)
                line = f"翻去{word}翻嚟"
                self.assertEqual(han.to_hant(line, cantonese=True), f"返去{word}返嚟")

    def test_like_this_but_not_so(self):
        # The recogniser writes 咁 "so (big)" for 噉 "like this, then" too (aw30: 19 of its 26 咁 are 噉 in the human
        # text). 噉 where HKCanCor writes it: before 樣 or a sentence-final particle, closing a clause, and opening one
        # before a pronoun or a joining word; 咁 kept before an adjective, 多, 耐, and wherever none of those holds
        self.assert_cantonese([("咁你去唔去？", "噉你去唔去？"),      # "then are you going?"
                               ("咁就算啦。", "噉就算啦。"),          # "then forget it"
                               ("佢点解要咁样做？", "佢點解要噉樣做？"),  # "why did he do it like this?"
                               ("我唔系咁嘅意思。", "我唔係噉嘅意思。"),  # "that's not what I meant"
                               ("佢哋唔系天生都系咁㗎，", "佢哋唔係天生都係噉㗎，"),  # "they aren't like that by birth"
                               ("系咁，", "係噉，"),                  # "that's it,"
                               ("咁大个", "咁大個"),                  # "so big"
                               ("咁快？", "咁快？"),                  # "so soon?"
                               ("我等咗你咁耐", "我等咗你咁耐"),      # "I waited for you so long"
                               ("咁多钱", "咁多錢"),                  # "so much money"
                               ("变到咁可怕", "變到咁可怕"),          # "became so frightening"
                               ("你真诚咁相信", "你真誠咁相信"),      # "you sincerely believe": inside a clause, left
                               # opening a clause before 有, 唔, 可, which start adjectives too: "so rich!", "so
                               # careless", "so frightening!"
                               ("咁有钱！", "咁有錢！"), ("咁唔小心", "咁唔小心"), ("咁可怕！", "咁可怕！")])

    def test_like_this_before_a_verb(self):
        # 噉 directly before 做 "do", 講 "say" and nine more verbs HKCanCor writes 噉 before (85 places, none 咁), but
        # after 亂 "recklessly" and 猛 "incessantly" (HKCanCor's 亂咁, 猛咁) and in the adjectives 做作 "affected", 講究
        # and 講求 "fussy", 講義氣 "loyal", 講道理 and 講理 "reasonable", 寫意 "carefree", 寫實 "realistic", 行運 "lucky",
        # 睇得開 "easy-going", 睇得起 "think highly of", 睇唔開 "can't let go", 睇重 "value"; 搞 is not one of them (咁搞笑
        # "so funny")
        self.assert_cantonese([("我哋咁做", "我哋噉做"),              # "us doing it like this"
                               ("你唔好咁讲", "你唔好噉講"),          # "don't say that"
                               ("佢都系咁话", "佢都係噉話"),          # "he says so too"
                               ("我都系咁谂", "我都係噉諗"),          # "I think so too"
                               ("我咁问可能好奇怪", "我噉問可能好奇怪"),  # "if I ask like this, it may be odd"
                               ("你要咁睇", "你要噉睇"),              # "you have to look at it like this"
                               ("你咁去唔得", "你噉去唔得"),          # "you can't go like this"
                               ("佢咁行", "佢噉行"),                  # "he walks like this"
                               ("要咁写", "要噉寫"),                  # "it has to be written like this"
                               ("你可以咁叫佢", "你可以噉叫佢"),      # "you can call him that"
                               ("佢哋咁玩", "佢哋噉玩"),              # "they play like this"
                               ("佢咁做作", "佢咁做作"),              # "he's so affected"
                               ("唔好乱咁讲", "唔好亂咁講"),          # "don't talk recklessly"
                               ("佢猛咁问", "佢猛咁問"),              # "he keeps on asking"
                               ("你咁讲究", "你咁講究"),              # "you're so fussy"
                               ("你咁讲求", "你咁講求"),              # "you're so fussy"
                               ("你咁讲义气", "你咁講義氣"),          # "you're so loyal"
                               ("佢咁讲道理", "佢咁講道理"),          # "he's so reasonable"
                               ("佢咁讲理", "佢咁講理"),              # "he's so reasonable"
                               ("佢咁写意", "佢咁寫意"),              # "he's so carefree"
                               ("咁写实", "咁寫實"),                  # "so realistic"
                               ("佢咁睇得起我", "佢咁睇得起我"),      # "he thinks so highly of me"
                               ("你点解咁睇唔开", "你點解咁睇唔開"),  # "why can't you let it go"
                               ("佢咁睇重钱", "佢咁睇重錢"),          # "he values money so much"
                               ("佢咁行运", "佢咁行運"),              # "he's so lucky"
                               ("你咁睇得开", "你咁睇得開"),          # "you're so easy-going"
                               ("佢咁搞笑", "佢咁搞笑")])             # "he's so funny"

    def test_then_opening_a_clause_before_only_then_need_maybe(self):
        # 噉 opening a clause before 先 "only then", 要 "need", 可能 "maybe", 可以 "can" (HKCanCor 34 places, none 咁),
        # but in 咁先進 "so advanced", 咁要緊 "so important", 咁要好 "so close", 咁要命 "that bad", 咁要強 "so
        # competitive", and 可 alone (咁可怕 "so scary!",
        # 咁可愛 "so cute!"); inside a clause 咁 stays
        self.assert_cantonese([("咁先可以逼佢哋", "噉先可以逼佢哋"),  # "only then can we force them"
                               ("咁要点样先可以？", "噉要點樣先可以？"),  # "then how can we?"
                               ("咁可能唔系佢。", "噉可能唔係佢。"),  # "then maybe it wasn't him"
                               ("好，咁可以走啦", "好，噉可以走啦"),  # "right, then we can go"
                               ("咁先进？", "咁先進？"),              # "that advanced?"
                               ("咁要紧？", "咁要緊？"),              # "that important?"
                               ("咁要好？", "咁要好？"),              # "that close?"
                               ("咁要命？", "咁要命？"),              # "that bad?"
                               ("咁要强？", "咁要強？"),              # "that competitive?"
                               ("咁可怕！", "咁可怕！"),              # "so scary!"
                               ("咁可爱！", "咁可愛！"),              # "so cute!"
                               # inside a clause: "he's so competitive", "he's so far-sighted", "not that likely"
                               ("佢咁要强", "佢咁要強"), ("佢咁先知先觉", "佢咁先知先覺"), ("冇咁可能", "冇咁可能")])

    def test_every_rule_replaces_one_code_point_by_one(self):
        # Each rule on its own, on traditional text. OpenCC 1.4.2's s2tw already writes 嗰, so through to_hant rule 3
        # finds nothing; here 𠮶 (U+20BB6, outside the Basic Multilingual Plane) is replaced as one.
        cases = [("真系", "真係"),      # "really"
                 ("即繫", "即係"),      # "that is"
                 ("𠮶個", "嗰個"),      # "that one"
                 ("搵工", "揾工"),      # "look for work": s2tw writes 搵, CantoCaptions 揾
                 ("做曬", "做晒"),      # "all done"
                 ("幫嚇我", "幫吓我"),  # "help me out": the verb before it outweighs 我 after
                 ("唔好鬱", "唔好郁"),  # "don't move"
                 ("譁", "嘩"),          # "wow"
                 ("噶喇", "㗎喇"),      # a particle
                 ("其實咧，佢咧開嘴", "其實呢，佢咧開嘴"),  # "actually, he grinned"
                 ("箇", "個"),          # the measure word
                 ("同一只", "同一隻"),  # "the same one"
                 ("揾翻佢，推翻佢", "揾返佢，推翻佢"),  # "find him again, overthrow him"
                 ("咁你點睇？咁大", "噉你點睇？咁大")]  # "then what do you think? so big"
        self.assertEqual(len(han.CANTONESE), len(cases))
        for (pattern, replacement), (before, after) in zip(han.CANTONESE, cases):
            with self.subTest(pattern.pattern):
                self.assertEqual(pattern.sub(replacement, before), after)
                self.assertEqual(len(after), len(before))


class CantoCaptionsSpellingsTest(unittest.TestCase):
    """Written Cantonese as the CantoCaptions conventions spell it (han.SPELLINGS, after CANTONESE in to_hant, and with
    rule 4 the whole of han.cantonese_spellings, for a gloss): each a word's one form for another, measured
    2026-11-24 (work/cantonese-followups/conventions)."""

    CASES = [("唔驶客气", "唔使客氣"),          # "you're welcome": 唔駛 "no need"
             ("你俾我啦", "你畀我啦"),          # "give it to me"
             ("俾人闹", "畀人鬧"),              # "get told off": 畀 "by" too
             ("俾斯麦", "俾斯麥"), ("俾格米人", "俾格米人"),  # "Bismarck", "pygmies": 俾 kept in names
             ("俾利喇街", "俾利喇街"),          # a street in Macau
             ("剩系我讲", "淨係我講"),          # "only I speak"
             ("同你倾计", "同你傾偈"),          # "chat with you"
             ("倾计划", "傾計劃"),              # "discuss the plan": 計劃 kept
             ("好癐", "好攰"),                  # "very tired"
             ("唔好喐", "唔好郁"),              # "don't move"
             ("㩒掣", "撳掣"),                  # "press the button"
             ("爹地", "爹哋"), ("爹啲", "爹哋"),  # "daddy"
             ("唔只十蚊", "唔止十蚊"),          # "not only ten dollars"
             ("唔单只系钱", "唔單止係錢"),      # "not only money": s2tw writes 唔單隻
             ("衹系", "只係"), ("祇系咁", "只係噉"),  # "only", "just like that" (噉: rule 14)
             ("神祇系", "神祇係"),              # "a deity is": 神祇 kept
             ("火车証", "火車證"),              # "rail pass"
             ("惟有", "唯有"),                  # "can only"
             ("打搞晒", "打攪晒")]              # "sorry to bother you"

    def test_each_spelling_through_to_hant(self):
        for simplified, traditional in self.CASES:
            with self.subTest(simplified):
                self.assertEqual(han.to_hant(simplified, cantonese=True), traditional)
                self.assertEqual(len(traditional), len(simplified))

    def test_mandarin_keeps_its_own(self):
        for line in ("惟有", "傾計", "証明", "爹地"):
            self.assertEqual(han.to_hant(line), OpenCC("s2tw").convert(line))

    def test_the_words_left_as_they_are(self):
        # Measured and left out: 依家 "now" (read ji1, which 而家 is not), 她 and 妳 (in shop names: 宜妳內衣), 渠
        # (渠道 "channel")
        for line in ("依家", "她", "妳", "渠道"):
            self.assertEqual(han.to_hant(line, cantonese=True), line)

    def test_each_spelling_only_in_its_word(self):
        # what each lookaround keeps (CantoCaptions' rows are words, not characters): "drive", "left over", "earth
        # god", "only have", "thinking", "lifelike", "sorted"; and the collisions a review made up: "surplus is",
        # "thinking has", "play the comedy card", "discuss a stratagem"
        for line in ("驾驶", "剩低", "地祇", "衹有", "思惟", "惟妙惟肖", "搞掂", "过剩系", "思惟有", "打搞笑牌", "倾计策"):
            with self.subTest(line):
                self.assertEqual(han.to_hant(line, cantonese=True), OpenCC("s2tw").convert(line).replace("系", "係"))

    def test_a_gloss_gets_the_spellings_alone(self):
        # Rule 4 and SPELLINGS, nothing of s2tw or the other rules: a simplified character, 系 "system" stay
        self.assertEqual(han.cantonese_spellings("佢搵我傾計"), "佢揾我傾偈")  # "he came to me for a chat"
        self.assertEqual(han.cantonese_spellings("体系，唔只"), "体系，唔止")
        self.assertEqual(han.cantonese_spellings("傾計劃"), "傾計劃")
        self.assertEqual(han.cantonese_spellings("佢俾錢我"), "佢畀錢我")  # "he gave me money"
        line = "我哋去飲茶"
        self.assertIs(han.cantonese_spellings(line), line)

    def test_every_spelling_replaces_one_code_point_by_one(self):
        cases = [("俾佢", "畀佢"), ("唔駛", "唔使"), ("剩係", "淨係"), ("傾計", "傾偈"), ("癐", "攰"), ("喐", "郁"), ("㩒", "撳"),
                 ("爹地", "爹哋"), ("唔只", "唔止"), ("衹係", "只係"), ("証", "證"), ("惟有", "唯有"), ("打搞", "打攪")]
        self.assertEqual(len(han.SPELLINGS), len(cases))
        for (pattern, replacement), (before, after) in zip(han.SPELLINGS, cases):
            with self.subTest(pattern.pattern):
                self.assertEqual(pattern.sub(replacement, before), after)
                self.assertEqual(len(after), len(before))


class KnownLimits(unittest.TestCase):
    def test_the_sixteen_places_s2tw_picks_the_wrong_form(self):
        # s2tw alone is wrong at 0.88 characters per 1,000 against the official traditional tracks; these are the 16
        # found (e4-conversion). A model's choice among the forms fixed most of them and broke more elsewhere on a
        # whole film (Link Click S01E01: 2 fixed, 7 broken), so the rendering is s2tw's. If OpenCC comes to get one
        # right this fails, and the row can go.
        self.assertEqual(len(FIXTURE["to_hant_wrong"]), 16)
        for line, pos, got, want in FIXTURE["to_hant_wrong"]:
            with self.subTest(line=line):
                self.assertEqual(han.to_hant(line)[pos], got)
                self.assertNotEqual(got, want)


class MendSimplified(unittest.TestCase):
    """A traditional line's stray simplified characters, from real Taiwan glosses (work/chinese-varieties-5/tw-names)."""

    def test_the_stray_simplified_characters_of_real_taiwan_glosses_are_made_traditional(self):
        self.assertEqual(han.mend_simplified("史蒂夫… 他，好像，真的很难過。"), "史蒂夫… 他，好像，真的很難過。")  # "really upset"
        self.assertEqual(han.mend_simplified("即使你看不见它們，你也知道它們仍在那裡。"),  # "even when you can't see them"
                         "即使你看不見它們，你也知道它們仍在那裡。")

    def test_no_traditional_character_changes_where_to_hant_would_change_it(self):
        # Each line of these with to_hant: 發明瞭 for 發明了 "invented", 傢夥 for 傢伙 "guy", 臺 for 台 "stage"; here,
        # with a simplified character beside them, only that one changes.
        for line, mended in (("他發明了鮑伯頭，难", "他發明了鮑伯頭，難"), ("最酷的傢伙，见", "最酷的傢伙，見"),
                             ("她當時在台上。难", "她當時在台上。難")):
            with self.subTest(line=line):
                self.assertNotEqual(han.to_hant(line), mended)
                self.assertEqual(han.mend_simplified(line), mended)

    def test_a_stray_beside_traditional_neighbours_takes_the_form_its_phrase_has(self):
        # One stray in a traditional line, as a Taiwan batch lets through. to_hant of the line as written gives the
        # first three their default form (頭發, 頭發, 鬍須: 發 "emit", 須 "must"); made simplified first, the phrase
        # decides.
        for line, mended in (("她的頭发", "她的頭髮"),  # "her hair"
                             ("麥克的頭发", "麥克的頭髮"),  # "Mike's hair"
                             ("他的鬍须", "他的鬍鬚"),  # "his beard"
                             ("時钟停了", "時鐘停了"),  # "the clock stopped"
                             ("我去理发了", "我去理髮了"),  # "I went for a haircut"
                             ("发生了什麼事", "發生了什麼事"),  # "what happened"
                             ("他會恢复的", "他會恢復的"),  # "he will recover"
                             ("牆上的日历", "牆上的日曆"),  # "the calendar on the wall"
                             ("我的經历", "我的經歷"),  # "my experience"
                             ("他們一見钟情", "他們一見鍾情"),  # "they fell in love at first sight"
                             ("這是一場冲突", "這是一場衝突"),  # "this is a conflict"
                             ("這裡好脏", "這裡好髒"),  # "it's so dirty here"
                             ("他的心脏", "他的心臟"),  # "his heart"
                             ("尽管如此", "儘管如此")):  # "even so"
            with self.subTest(line=line):
                self.assertEqual(han.mend_simplified(line), mended)

    def test_a_character_outside_the_basic_multilingual_plane_keeps_the_positions(self):
        # 𠹺 (U+20E7A) is one code point, as each character is; 𠮶 "that", simplified-only, is mended to 嗰
        self.assertEqual(han.mend_simplified("𠹺真的很难過"), "𠹺真的很難過")  # "... really upset"
        self.assertEqual(han.mend_simplified("𠮶個人難過"), "嗰個人難過")  # "that person is upset"

    def test_a_character_both_scripts_write_is_never_changed(self):
        for line in ("然后我們走了，难", "在房間里，难"):  # "then we left", "in the room": 后 and 里 stay
            with self.subTest(line=line):
                self.assertEqual(han.mend_simplified(line), line[:-1] + "難")

    def test_a_line_without_one_is_returned_as_it_is(self):
        line = "「永遠是房間裡最酷的傢伙，」"  # "always the coolest guy in the room", with corner brackets
        self.assertIs(han.mend_simplified(line), line)
        quoted = "他說“好”"  # curly quotation marks, which to_hant makes 「」: kept
        self.assertIs(han.mend_simplified(quoted), quoted)
        self.assertEqual(han.mend_simplified("他說“难”"), "他說“難”")

    def test_a_changed_length_keeps_the_line(self):
        with patch.object(han, "to_hant", lambda line, cantonese=False: line + "。"):
            self.assertEqual(han.mend_simplified("真的很难過"), "真的很难過")

    def test_a_simplified_copy_of_another_length_keeps_the_line(self):
        # to_hans one code point longer, and a to_hant that would hand back a line of the original length: without
        # the guard on to_hans every character after the first would be taken from the wrong position.
        with patch.object(han, "to_hans", lambda line: "「" + line), \
                patch.object(han, "to_hant", lambda line, cantonese=False: line[:-1]):
            self.assertEqual(han.mend_simplified("真的很难過"), "真的很难過")


class Rendering(unittest.TestCase):
    def test_each_way(self):
        self.assertEqual(han.rendering(["跟著我", "OK"], "Hant"), ("Hans", ["跟着我", "OK"]))
        self.assertEqual(han.rendering(["头发", "OK"], "Hans"), ("Hant", ["頭髮", "OK"]))

    def test_nothing_changes(self):
        self.assertIsNone(han.rendering(["OK", "你好"], "Hans"))

    def test_simplified_cantonese_is_rendered_with_the_cantonese_rules(self):
        lines = ["佢系学生", "你咧？", "呢只狗"]  # "he is a student", "and you?", "this dog"
        self.assertEqual(han.rendering(lines, "Hans", cantonese=True), ("Hant", ["佢係學生", "你呢？", "呢隻狗"]))
        self.assertEqual(han.rendering(lines, "Hans"), ("Hant", ["佢系學生", "你咧？", "呢只狗"]))  # Mandarin: s2tw alone
        self.assertEqual(han.rendering(["佢係學生"], "Hant", cantonese=True), han.rendering(["佢係學生"], "Hant"))

    def test_the_cantonese_rules_keep_every_line_s_length(self):
        # Each rule replaces one code point by one. 𠮶 "that", outside the Basic Multilingual Plane, is one code point
        # as 嗰 is (s2tw itself writes 嗰 for it).
        lines = ["\U00020BB6个人系边个？", "佢系学生", "你咧？"]  # "who is that person?", "he is a student", "and you?"
        other, out = han.rendering(lines, "Hans", cantonese=True)
        self.assertEqual((other, out[0]), ("Hant", "嗰個人係邊個？"))
        self.assertEqual([len(line) for line in out], [len(line) for line in lines])

    def test_a_changed_length_is_no_rendering(self):
        # Neither conversion has changed a line's length on the lines measured, so a converter that does is stood in
        with patch.object(han, "to_hant", lambda line, cantonese=False: "麵"):
            self.assertIsNone(han.rendering(["面条"], "Hans"))  # "noodles"
            self.assertIsNone(han.rendering(["面条"], "Hans", cantonese=True))


if __name__ == "__main__":
    unittest.main()
