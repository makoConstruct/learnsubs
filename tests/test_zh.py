"""Mandarin (learnsubs/langs/zh.py): the pinyin learners see over a word, from real lines of Link Click S01E01 and
S01E02 (Bilibili's simplified track and the transcript of the same audio), with the English shown with them."""
import unittest

from learnsubs import langs

ZH = langs.get("zh")


def read(text: str) -> dict[str, list[str]]:
    """Each word's core -> its readings over the line, in order."""
    out: dict[str, list[str]] = {}
    for w in ZH.tokenize(text):
        out.setdefault(w.core, []).append(w.above)
    return out


class PolyphonesTest(unittest.TestCase):
    """A polyphone pypinyin reads on its own, with no phrase around it to tell its sense, is read from its neighbours
    in the line. Only what the learner sees changes: the aligner's toneless letters (roman) stay as they were."""

    def check(self, cases):
        for text, core, above in cases:
            with self.subTest(text=text, core=core):
                self.assertIn(above, read(text)[core])

    def test_de_after_a_verb_is_the_complement_mark(self):
        self.check([
            ("现在的外卖做得可好了", "得", "de"),  # Take-out's very good now.
            ("嗯，干得不错。", "干得", "gànde"),  # Not bad.
            ("她现在过得好不好", "过得", "guòde"),  # how she's doing
            ("你不想干有得是人想", "得", "de"),  # Plenty of people would love to be in your position.
            ("没了 解释得很到位", "得", "de"),  # No, I got all of it.
            ("这哪是我能控制得住的", "得", "de"),  # Not like I did this on purpose!
            ("没想到现在还变得阴阳怪气", "变得", "biànde"),  # You're saying some pretty weird things!
        ])

    def test_dei_after_an_adverb_or_a_subject_is_must(self):
        self.check([
            ("有时候就得等一等", "得", "děi"),  # You need to wait at times
            ("一定得问乔苓要加班费", "得", "děi"),  # remind me to ask Qiao to pay us overtime!
        ])

    def test_de_that_was_right_stays(self):
        self.check([
            ("小姑娘就找个好人嫁了得了", "得", "dé"),  # You're better off finding a decent guy to marry instead.
            ("小姑娘就找个好人嫁了得了", "了", "le"),
            ("我才懒得管他", "懒得", "lǎnde"),  # I wouldn't give that guy so much as a glance
            ("记得把会议室整理一下", "记得", "jìde"),  # remember to tidy up the meeting room
            ("来得真不是时候", "来得", "láide"),  # Her mother just had to call now.
            ("觉得太土呢，就放家里穿，", "觉得", "juéde"),  # Wear them indoors if they're too rustic.
            ("怪不得他天天说加班", "怪不得", "guàibùde"),  # No wonder he's always going overtime! (得 neutral: CC-CEDICT)
            ("还好罪有应得", "罪有应得", "zuìyǒuyīngdé"),  # They got what they deserved
        ])

    def test_ai_is_suffering_and_ai_beside_stays(self):
        self.check([
            ("挨你们领导批评了吧", "挨", "ái"),  # I just heard your boss.
            ("让你挨领导批评了", "挨", "ái"),  # you got into some kind of trouble with your boss
            ("我们从全国挑了不同地域的风味 挨个试了一遍", "挨个", "āigè"),  # We tried regional flavors
            ("学校紧挨公园", "紧挨", "jǐn'āi"),  # The school is right next to the park.
        ])

    def test_de_after_an_adverb_is_the_adverb_mark(self):
        self.check([
            ("偏要炸个春卷偷偷地给你送过来", "偷偷地", "tōutōude"),  # she wanted to make you some spring rolls
            ("所以她这才着急忙慌地想要夺回秘方", "慌地", "huāngde"),  # That's why she's so anxious
            ("啊，爸，我-黑灯瞎火地作妖呢。", "地作", "dezuò"),  # Um, Pa, I— (what mischief, in the dark)
        ])

    def test_di_the_place_stays(self):
        self.check([
            ("我就原地上吊", "原地", "yuándì"),  # I'll just let myself rot here
            ("地沟油黑心肉哇", "地沟油", "dìgōuyóu"),  # All hogwash oil and stale meat!
            ("你这种外地来的我见多了", "外地", "wàidì"),  # People like you
            ("当地人会把它们晒干磨成粉", "当地人", "dāngdìrén"),  # The locals dry it and grind it
            ("哎 记者朋友们 厨房重地 都小心点", "重地", "zhòngdì"),  # Everyone, be careful in the kitchen.
            ("以后每年都要在此时此地留个影", "此时此地", "cǐshícǐdì"),  # We should do this every year.
        ])

    def test_huan_is_paying_back(self):
        self.check([
            ("不是为了还清欠包租婆的债", "还", "huán"),  # If it weren't for my debt with the landlady
            ("我可是在帮你还债", "还债", "huánzhài"),  # I'm helping so you can pay me back
            ("那你还给我", "还给", "huángěi"),  # Give it back, then!
            ("你还在生我的气么", "还", "hái"),  # You're still mad at me?
            ("我还差锅汤没熬完呢", "还", "hái"),  # I'm still busy with the stew.
            ("我去还书", "还", "huán"),  # I'm going to return the book.
            ("他还钱了", "还", "huán"),  # He paid the money back.
            ("这笔还款下个月到期", "还款", "huánkuǎn"),  # This repayment is due next month.
            ("让她赶紧还回去", "还", "huán"),  # When Qiao Ling comes back, tell her to give it...
            ("他还回来吗", "还", "hái"),  # Is he still coming back?
        ])
        # Oh, nobody gets to leave before their debt's settled: still (hái) not paid off (huán)
        self.assertEqual(read("债还没还完呢 谁都不许走人")["还"], ["hái", "huán"])

    def test_chang_long_after_a_degree_word(self):
        self.check([
            ("这个故事很长", "很长", "hěncháng"),  # This story is very long.
            ("路还很长", "很长", "hěncháng"),  # There's still a long way to go.
            ("你要等多长时间", "多长时间", "duōchángshíjiān"),  # How long do you have to wait?
            ("我从小跟爸妈在这店里长大", "长大", "zhǎngdà"),  # I grew up in this studio with my parents,
            ("长辈们就爱拿香花草磨成的粉洒在饭菜里", "长辈", "zhǎngbèi"),  # the older folks liked to sprinkle
        ])

    def test_dei_after_this_or_that(self):
        self.check([
            ("这得看情况", "这得", "zhèděi"),  # That depends.
            ("那得多少钱", "那得", "nàděi"),  # How much would that cost?
        ])

    def test_gan_dry_and_gan_do(self):
        self.check([
            ("当地人会把它们晒干磨成粉", "晒干", "shàigān"),  # The locals dry it and grind it into powder
            ("擦干眼泪", "擦干", "cāgān"),  # Dry your tears.
            ("你干什么", "干什么", "gànshénme"),  # What are you doing?
            ("谁愿意干这倒楣活", "干", "gàn"),  # I wouldn't be in this mess. (who'd want this rotten job)
            ("谁愿意干这倒楣活", "倒楣", "dǎoméi"),
        ])

    def test_hang_a_line_of_work(self):
        self.check([
            ("你干这行多久了", "这行", "zhèháng"),  # How long have you been in this line of work?
            ("这行吗", "这行", "zhèxíng"),  # Will this do?
            ("这行", "行", "xíng"),  # This works. (a 这行 alone can be either; xíng is the commoner)
        ])

    def test_zhao_in_zhaoji_and_zhengzhao(self):
        self.check([
            ("所以她这才着急忙慌地想要夺回秘方", "着", "zháo"),  # That's why she's so anxious
            ("被我抓个正着", "着", "zháo"),  # Well, look what we have here! (caught red-handed)
            ("刚听你说着急去火车站，", "着急", "zháojí"),  # you're in a hurry to get to the train station
            ("我会一直陪着你", "着", "zhe"),  # I'll be here to guide you through it.
            ("还愣着干什么", "着", "zhe"),  # What're you waiting for?
            ("跟着我说", "跟着", "gēnzhe"),  # Calm down and repeat after me.
            ("觉着太土呢就放家里穿", "觉着", "juézhe"),  # Wear them indoors if they're too rustic.
        ])

    def test_feng_sewing_lou_wei_chong_xian(self):
        self.check([
            ("她偏说自己缝的最暖和", "缝", "féng"),  # she insisted that these things were warmer from home
            ("包租婆又来吸血喽", "喽", "lou"),  # And the landlady's here again.
            ("那我们就干脆就把这碗面列为镇馆之宝 怎么样", "列为", "lièwéi"),  # how about we make this our signature dish?
            ("那我们干脆就把这碗面立为镇馆之宝，怎么样？", "立为", "lìwéi"),
            ("这是我们的共有财产 谁都没资格占为己有", "占为己有", "zhànwéijǐyǒu"),  # you've got no right to keep it!
            ("为达目的", "为", "wèi"),  # for the sake of this mission
            ("当你成为她", "成为", "chéngwéi"),  # When you become her,
            ("他们都是冲着你来的", "冲着", "chòngzhe"),  # It's because of you!
            ("俗话说 书读百遍 其义自见", "自见", "zìxiàn"),  # it takes a hundred tries for a book to reveal its meaning
            ("你这种外地来的我见多了", "见", "jiàn"),
        ])

    def test_erhua_joins_the_syllable_before(self):
        self.check([
            ("快说突破口在哪儿吧", "哪儿", "nǎr"),  # Get to the point...
            ("店里还一堆事儿没收拾呢", "事儿", "shìr"),  # We still have a lot of work to do.
            ("原来在那儿", "那儿", "nàr"),  # There it is!
            ("这儿不能停车啊 快开门", "这儿", "zhèr"),  # I can't park here, so hurry up!
            ("还记得大学那会儿物资匮乏", "那会儿", "nàhuìr"),  # Remember back in college?
            ("等会儿乔苓那丫头来了", "等会儿", "děnghuìr"),  # When Qiao Ling comes back
            ("地儿不大 可却是好山好水 风景秀丽", "地儿", "dìr"),  # It isn't big
            ("是您女儿", "女儿", "nǚ'ér"),  # it's your daughter!
            ("是您儿子", "儿子", "érzi"),  # It's your son
            ("成天吊儿郎当的", "吊儿郎当", "diào'erlángdāng"),  # You're just playing around every day!
        ])

    def test_an_apostrophe_before_a_syllable_starting_with_a_o_or_e(self):
        self.check([
            ("你只有12个小时", "12", "shí'èr"),  # you only get twelve hours.
            ("第二", "第二", "dì'èr"),  # Second,
            ("方案", "方案", "fāng'àn"),
        ])

    def test_the_aligner_keeps_its_letters(self):
        for text, roman in (("有时候就得等一等", "youshihoujiudedengyideng"), ("不是为了还清欠包租婆的债", "bushiweilehaiqingqianbaozupodezhai"),
                            ("快说突破口在哪儿吧", "kuaishuotupokouzainaerba"), ("俗话说 书读百遍 其义自见", "suhuashuoshudubaibianqiyizijian"),
                            ("被我抓个正着", "beiwozhuagezhengzhe"),
                            ("我去还书", "woquhaishu"), ("这个故事很长", "zhegegushihenzhang"), ("当地人会把它们晒干磨成粉", "dangdirenhuibatamenshaiganmochengfen")):
            with self.subTest(text):
                self.assertEqual("".join(w.roman for w in ZH.tokenize(text)), roman)


class NeutralToneTest(unittest.TestCase):
    """A syllable the dictionary says is neutral is shown without a tone (CC-CEDICT, learnsubs/langs/zh_neutral.json),
    as are 东西 "thing" and 个 after a number; the aligner's letters stay as they were."""

    def check(self, cases):
        for text, core, above in cases:
            with self.subTest(text=text, core=core):
                self.assertIn(above, read(text)[core])

    def test_words_the_dictionary_reads_with_a_neutral_tone(self):
        self.check([
            ("哎 记者朋友们 厨房重地 都小心点", "朋友", "péngyou"),  # Everyone, be careful in the kitchen.
            ("和她相关的照片是什么时候拍的", "时候", "shíhou"),  # When was the last photo she took?
            ("老板 你要拍照麻烦也别打闪光行不行", "麻烦", "máfan"),  # Ma'am, turn off the flash
            ("实在不喜欢", "喜欢", "xǐhuan"),  # If you don't like them, just leave 'em.
            ("整个晚上", "晚上", "wǎnshang"),  # The whole evening.
        ])

    def test_words_read_two_ways_keep_their_tones(self):
        self.check([
            ("这不是你的错", "不是", "búshì"),  # It's not your fault. (búshi is the noun "fault")
            ("巴彦淖尔市乌拉特前旗", "乌拉特前旗", "wūlātèqiánqí"),  # Urat Front Banner, Bayannur (a place)
        ])

    def test_dongxi_a_thing_and_dongxi_east_and_west(self):
        self.check([
            ("这些清单上出现的东西", "东西", "dōngxi"),  # These lists have no ingredients that stand out.
            ("這些清單上出現的東西", "東西", "dōngxi"),
            ("东西走向", "东西", "dōngxī"),  # running east to west
            ("东西南北", "东西南北", "dōngxīnánběi"),  # north, south, east and west
        ])

    def test_ge_after_a_number(self):
        self.check([
            ("你一个人打拼也不容易", "一个", "yíge"),  # It must be so hard for you, fighting alone.
            ("照片里的两个人", "两个", "liǎngge"),  # The two people in the picture
            ("你只有12个小时", "个", "ge"),  # you only get twelve hours.
            ("烹饪本来就是我个人兴趣", "个人兴趣", "gèrénxìngqù"),  # I just love to cook, that's all.
            ("整个晚上", "整个", "zhěnggè"),  # The whole evening.
        ])

    def test_the_aligner_keeps_its_letters(self):
        for text, roman in (("和她相关的照片是什么时候拍的", "hetaxiangguandezhaopianshishenmeshihoupaide"),
                            ("照片里的两个人", "zhaopianlidelianggeren"), ("这些清单上出现的东西", "zhexieqingdanshangchuxiandedongxi")):
            with self.subTest(text):
                self.assertEqual("".join(w.roman for w in ZH.tokenize(text)), roman)


class ShownTest(unittest.TestCase):
    """What a supplied line shows a learner: what isn't said is taken out and named, as clean takes it out for the
    aligner. Lines of Bilibili's Link Click files (zh-Hant unless said)."""

    def test_a_signs_translation_in_brackets_above_the_line(self):
        for text, said in (
                # (No. 1 in online players 3 quarters running) / get their core financial data early
                ("(連續3季全球遊戲線上人數第一)\n提早拿到他們的核心財務數據", "提早拿到他們的核心財務數據"),
                ("(媽媽)\n媽媽跟你說聲對不起", "媽媽跟你說聲對不起"),  # (Mom) / Mom wants to say sorry
                ("(夏林麵館)\n林貞 你別動", "林貞 你別動"),  # (Xia Lin Noodles) / Lin Zhen, don't move
                ("(硬臥票 百頓至襄莊)\n你儘管鬧啊", "你儘管鬧啊")):  # (sleeper ticket, Baidun to Xiang Zhuang) / go on, make a scene
            with self.subTest(text):
                self.assertEqual(ZH.shown(text), (said, ["bracket"]))
                self.assertEqual(ZH.clean(text), said)

    def test_speaker_dashes(self):
        for text, said, dashes in (
                ("- 接下來是社會時事 - 就你廢話多", "接下來是社會時事 就你廢話多", 2),  # Next, society news / You talk too much
                ("-我 -聽我的", "我 聽我的", 2),  # I— / Listen to me
                ("- 陸光 - 死者生前在雀德遊戲擔任財務相關工作", "陸光 死者生前在雀德遊戲擔任財務相關工作", 2),
                ("接下来是社会时事 -就你废话多", "接下来是社会时事 就你废话多", 1),  # zh-Hans
                ("我... -听我的", "我... 听我的", 1)):  # zh-Hans
            with self.subTest(text):
                self.assertEqual(ZH.shown(text), (said, ["label"] * dashes))
                self.assertEqual(ZH.clean(text), said)

    def test_lyric_rows_and_notes(self):
        # a row of a song under a line said (each row is Link Click's), and a note left in a row
        self.assertEqual(ZH.shown("♪潛越時間的深海♪\n林貞 你別動"), ("林貞 你別動", ["lyric"]))
        self.assertEqual(ZH.shown("- ♪why ya mind overclouded♪\n林貞 你別動"), ("林貞 你別動", ["lyric"]))
        self.assertEqual(ZH.shown("林貞 你別動 ♪"), ("林貞 你別動", ["note"]))

    def test_a_line_of_nothing_said_is_left_for_load_cues(self):
        for text in ("(夏林麵館)", "♪潛越時間的深海♪", "(#02 祕方)"):
            with self.subTest(text):
                self.assertEqual(ZH.shown(text), (text, []))
                self.assertEqual(ZH.clean(text), "")

    def test_what_is_said_stays(self):
        for text in ("你只有12小時", "林貞 你別動", "连上Wi-Fi就好", "相差 2 - 3 天", "气温 -5度", "他說 ——我不去", "陸光\n你說句話呀"):
            with self.subTest(text):
                self.assertEqual(ZH.shown(text), (text, []))


def aligned(lines) -> dict:
    """A src_aligned.json value of (start, text) lines, a second each, its words spread evenly over it."""
    cues = []
    for start, text in lines:
        words = ZH.tokenize(ZH.clean(text))
        step = 1 / max(1, len(words))
        cues.append({"start": start, "end": start + 1, "offset": 0, "text": ZH.clean(text), "words": [
            {**vars(w), "start": start + k * step, "end": start + (k + 1) * step, "score": 1.0}
            for k, w in enumerate(words)]})
    return {"lang": "zh", "cues": cues}


class SourceBenchTest(unittest.TestCase):
    """The debugger's comparison of the subtitles (first) with the transcript, on lines of Link Click S01E01 and E02:
    their characters tell words apart, not their toneless pinyin alone."""

    def kinds(self, sub: str, heard: str) -> list[tuple]:
        from learnsubs.debug.compare import compare, flat
        a, b = aligned([(10, sub)]), aligned([(10, heard)])
        w, h = flat(a), flat(b)
        return [(w[p["sub"]][1]["core"] if p["sub"] is not None else None,
                 h[p["heard"]][1]["core"] if p["heard"] is not None else None, p["kind"], *p.get("notes", ()))
                for p in compare(a, b, ZH)["pairs"] if p["kind"] != "equal" or p.get("notes")]

    def test_she_and_he_are_a_homophone(self):
        # She's been harassing me! (the transcript wrote he)
        self.assertEqual(self.kinds("是她老缠着我", "是他老缠着我。"), [("她", "他", "different", "homophone")])

    def test_particle_spellings_and_erhua_are_one_word(self):
        # Do we have any more chances left?
        self.assertEqual(self.kinds("之后 还有机会么", "之后还有机会吗？"), [("么", "吗", "spelling")])
        # Get to the point...
        self.assertEqual(self.kinds("快说突破口在哪儿吧", "快说突破口在哪吧。"), [("哪儿", "哪", "spelling")])

    def test_a_filler_the_subtitles_leave_out_is_a_sound(self):
        # Now, push her away (the transcript hears 嗯 "mm" first); 啊 "ah" at a clause's start is a sound, at a
        # clause's end a particle the subtitles left out
        self.assertEqual(self.kinds("就是现在推开她", "嗯就是现在推开她。"), [(None, "嗯", "sound")])
        self.assertEqual(self.kinds("爸", "啊，爸"), [(None, "啊", "sound")])
        self.assertEqual(self.kinds("还有", "还有啊，"), [(None, "啊", "only-heard")])
        # 欸 and 哎 are two sounds (Oh, right), not one sound written two ways
        self.assertEqual(self.kinds("欸 对了", "哎，对了"), [("欸", "哎", "sound")])

    def test_scripts_widths_and_numerals_are_one_written_form(self):
        self.assertEqual(self.kinds("這裡是公司", "这里是公司"), [])  # This is the office
        # First, you only get twelve hours (12|个 written, 十二个 heard: one run cut differently)
        self.assertEqual(self.kinds("你只有12个小时", "第一，你只有十二个小时。"), [
            (None, "第一", "only-heard"), ("12", "十二个", "equal", "split"), ("个", None, "equal", "split")])
        self.assertEqual(self.kinds("你只有１２个小时", "你只有12个小时"), [])


if __name__ == "__main__":
    unittest.main()
