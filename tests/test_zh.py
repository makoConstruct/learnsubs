"""Mandarin (learnsubs/langs/zh.py): the pinyin learners see over a word, from real lines of Link Click S01E01 and
S01E02 (Bilibili's simplified track and the transcript of the same audio), with the English shown with them."""
import unittest

from learnsubs import langs
from learnsubs.langs import zh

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


class WrittenPolyphonesTest(unittest.TestCase):
    """More polyphones read from their neighbours, from sentences written to try the rules (not lines of a film),
    after the rules of hanzi-tools' pinyinify: 得 at a line's start and after a time or a noun, 地 after a verb, 还 a
    person, 长 a length, and 行 只 重 弹 系 觉. Each with the sentences that must stay as they were."""

    def check(self, cases):
        for text, core, above in cases:
            with self.subTest(text=text, core=core):
                self.assertIn(above, read(text)[core])

    def test_dei_at_the_start_and_after_a_time_or_a_noun(self):
        self.check([
            ("得走了", "得", "děi"),  # Have to go.
            ("嗯，得快点", "得", "děi"),  # Mm, have to hurry.
            ("你现在得把门打开", "得", "děi"),  # You have to open the door now.
            ("明天得早起", "得", "děi"),  # Have to get up early tomorrow.
            ("以后得小心点", "得", "děi"),  # Have to be more careful from now on.
            ("老师得去开会", "得", "děi"),  # The teacher has to go to a meeting.
            ("钱得省着花", "得", "děi"),  # Money has to be spent sparingly.
            ("真的得走了", "得", "děi"),  # I really have to go.
        ])

    def test_de_got_a_name_and_the_complement_mark_stay(self):
        self.check([
            ("他得奖了", "得奖", "déjiǎng"),  # He won a prize.
            ("我得分了", "得分", "défēn"),  # I scored.
            ("得冠军了", "得", "dé"),  # Won the title.
            ("彼得来了", "彼得", "bǐdé"),  # Peter's here.
            ("你得 去", "得", "dé"),  # a space may end a sentence: nothing after it tells
            ("安静得可怕", "得", "de"),  # frighteningly quiet (jieba calls 安静 a name)
            ("高兴得跳起来", "得", "de"),  # so happy he jumped
            ("慢慢得走", "得", "de"),  # walk slowly, 得 written for 地
        ])

    def test_de_the_adverb_mark_after_a_verb_or_a_mistagged_adjective(self):
        self.check([
            ("拼命地跑", "地", "de"),  # run for your life
            ("小心地走", "地", "de"),  # walk carefully
            ("安静地坐着", "地", "de"),  # sitting quietly
            ("高兴地说", "地说", "deshuō"),  # said happily
            ("这块地是我的", "地", "dì"),  # This land is mine.
            ("我不会卖那块地的", "地", "dì"),  # I won't sell that land.
        ])

    def test_huan_back_to_a_person(self):
        self.check([
            ("我明天还你钱", "还", "huán"),  # I'll pay you back tomorrow.
            ("你得还我的东西", "还", "huán"),  # You have to give my things back.
            ("把我小孩还来", "还来", "huánlái"),  # Give me back my child.
            ("把钱还了", "还", "huán"),  # Pay the money back.
            ("他还他妈的不信", "还", "hái"),  # He still doesn't damn well believe it.
            ("把门关上还不行吗", "还", "hái"),  # Isn't closing the door enough?
            ("把他叫来还来得及", "还", "hái"),  # There's still time to call him over.
            ("你怎么还这么说", "还", "hái"),  # How can you still say that?
        ])
        # Will he still give the money back to the lawyer?
        self.assertEqual(read("他还会把钱还律师吗")["还"], ["hái", "huán"])

    def test_chang_lasting_and_measured(self):
        self.check([
            ("时间长了就好了", "长", "cháng"),  # It'll be fine after a while.
            ("这根绳子有三米长", "三米长", "sānmǐcháng"),  # This rope is three metres long.
            ("这条河有两公里长", "长", "cháng"),  # This river is two kilometres long.
            ("玉米长得很好", "长得", "zhǎngde"),  # The corn is growing well.
            ("她长着一张圆脸", "长", "zhǎng"),  # She has a round face.
        ])

    def test_hang_counted_lines(self):
        self.check([
            ("几行代码？两行代码。", "几行", "jǐháng"),  # How many lines of code? Two lines of code.
            ("几行代码？两行代码。", "两行", "liǎngháng"),
            ("他写了三行字", "三行", "sānháng"),  # He wrote three lines.
            ("第三行写错了", "第三行", "dìsānháng"),  # The third line is wrong.
            ("星期三行吗", "行", "xíng"),  # Is Wednesday all right?
            ("五十行不行", "行不行", "xíngbùxíng"),  # Will fifty do?
            ("五行缺水", "五行", "wǔxíng"),  # lacking water among the five elements
            ("一行人", "一行", "yīxíng"),  # the party of them
        ])

    def test_zhi_the_measure_word(self):
        self.check([
            ("两只老虎", "两只", "liǎngzhī"),  # two tigers
            ("这只猫是我的", "只", "zhī"),  # This cat is mine.
            ("3只猫", "只", "zhī"),  # 3 cats
            ("那只手", "只手", "zhīshǒu"),  # that hand
            ("这只是开始", "只是", "zhǐshì"),  # This is only the beginning.
            ("这只会让他更生气", "只会", "zhǐhuì"),  # This will only make him angrier.
            ("星期三只上半天", "只", "zhǐ"),  # Only a half day on Wednesday.
        ])

    def test_chong_again_tan_played_ji_tied_jiao_slept(self):
        self.check([
            ("重做一次", "重做", "chóngzuò"),  # Do it again.
            ("你再重说一遍", "重说", "chóngshuō"),  # Say it again.
            ("这个太重了", "太重", "tàizhòng"),  # This is too heavy.
            ("这个箱子很重", "重", "zhòng"),  # This case is heavy.
            ("重打五十大板", "重打", "zhòngdǎ"),  # fifty heavy strokes
            ("弹着吉他的男人", "弹着", "tánzhe"),  # the man playing the guitar
            ("弹得真好", "弹得", "tánde"),  # played really well
            ("我不会弹", "弹", "tán"),  # I can't play.
            ("子弹打中了他", "子弹", "zǐdàn"),  # The bullet hit him.
            ("弹药用完了", "弹药", "dànyào"),  # Out of ammunition.
            ("系着领带的男人", "系着", "jìzhe"),  # the man wearing a tie
            ("系上安全带", "系", "jì"),  # Fasten your seat belt.
            ("把衣服从后面系上", "系", "jì"),  # Tie it at the back.
            ("他是中文系的", "中文系", "zhōngwénxì"),  # He's in the Chinese department.
            ("我们系好多人", "系", "xì"),  # lots of people in our department
            ("系主任带我们去", "系主任", "xìzhǔrèn"),  # The head of department is taking us.
            ("我睡了一个好觉", "好觉", "hǎojiào"),  # I slept well.
            ("补个觉", "觉", "jiào"),  # catch up on sleep
            ("有很好的感觉", "感觉", "gǎnjué"),  # have a good feeling
            ("睡醒了才发觉", "发觉", "fājué"),  # only noticed after waking
        ])

    def test_the_aligner_keeps_its_letters(self):
        for text, roman in (("你现在得把门打开", "nixianzaidebamendakai"), ("我明天还你钱", "womingtianhainiqian"),
                            ("几行代码", "jixingdaima"), ("两只老虎", "liangzhilaohu"), ("重做一次", "zhongzuoyici"),
                            ("弹着吉他的男人", "danzhejitadenanren"), ("补个觉", "bugejue")):
            with self.subTest(text):
                self.assertEqual("".join(w.roman for w in ZH.tokenize(text)), roman)


class NeutralToneTest(unittest.TestCase):
    """A syllable the dictionary says is neutral is shown without a tone (CC-CEDICT, learnsubs/langs/zh_neutral.json),
    as are 东西 "thing" and 个 after a number; its letters (Word.roman) stay as they were."""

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

    def test_the_turns_speaker_dashes_mark(self):
        # each turn as shown shows it, for the gloss (gloss.turns): the dashes are taken out of the line shown
        for text, turns in (
                ("- 接下來是社會時事 - 就你廢話多", ["接下來是社會時事", "就你廢話多"]),  # Next, society news / You talk too much
                ("-我 -聽我的", ["我", "聽我的"]),  # I— / Listen to me
                ("接下来是社会时事 -就你废话多", ["接下来是社会时事", "就你废话多"]),  # zh-Hans
                ("我... -听我的", ["我...", "听我的"]),  # zh-Hans
                # Cantonese, a dash on each row: "Where did you go?" / "I've been here all along"
                ("-你去咗邊啊？\n-我一直喺度", ["你去咗邊啊？", "我一直喺度"]),
                # a turn of two rows, then another speaker's: "Kenji, wait / for me" / "Hurry up"
                ("-健次，等埋\n我呀\n-快啲啦", ["健次，等埋\n我呀", "快啲啦"]),
                # rows before the first dash are a turn: "Let's go" / "OK" / "OK"
                ("我哋走啦\n-好\n-好", ["我哋走啦", "好", "好"])):
            with self.subTest(text):
                self.assertEqual(zh.turns(text), turns)
                self.assertEqual(" ".join(map(ZH.clean, turns)), ZH.clean(text))  # the line shown, cut into turns

    def test_a_line_of_one_speaker_has_no_turns(self):
        for text in ("-你好", "你只有12小時", "林貞 你別動", "连上Wi-Fi就好", "相差 2 - 3 天", "气温 -5度", "他說 ——我不去",
                     "陸光\n你說句話呀", "-陸光\n你說句話呀", "- ♪why ya mind overclouded♪\n林貞 你別動", "(夏林麵館)"):
            with self.subTest(text):
                self.assertEqual(zh.turns(text), [])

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


def cut(tokenize, text: str) -> str:
    return "|".join(w.surface for w in tokenize(text))


class FilmWordsTest(unittest.TestCase):
    """A film's own words (vocab.py): its names as words, and the words jieba guessed judged, on lines of Link Click
    S01E01 and S01E02. jieba's own dictionary is never written to."""

    def test_a_name_made_of_a_dictionary_word_is_one_word_and_the_word_stays_one_elsewhere(self):
        film = ZH.knowing({"程小时": "chengxiaoshi"}, {})
        self.assertEqual(cut(ZH.tokenize, "程小时"), "程|小时")  # Cheng Xiaoshi: "Cheng" and "hours"
        self.assertEqual(cut(film, "程小时"), "程小时")
        self.assertEqual(cut(film, "你只有12个小时"), "你|只有|12|个|小时")  # You only have 12 hours
        self.assertEqual([w.above for w in film("程小时")], ["chéngxiǎoshí"])

    def test_a_film_that_knows_its_names_reads_the_other_words_as_the_plain_tokenizer_does(self):
        # The film's names and the dictionary's neutral tones were made apart: a film's tokenizer gives both. Everyone,
        # be careful in the kitchen (E02), with 朋友 péngyou; and "When Lin Zhen was here" with the name whole, read as
        # its translation spells it, and 时候 shíhou after it.
        film = ZH.knowing({"林贞": "linzhen", "单田芳": "shantianfang"}, {})
        line = "哎 记者朋友们 厨房重地 都小心点"
        self.assertEqual([(w.surface, w.above) for w in film(line)], [(w.surface, w.above) for w in ZH.tokenize(line)])
        self.assertIn("péngyou", [w.above for w in film(line)])
        self.assertEqual([(w.core, w.above) for w in film("林贞在的时候")],
                         [("林贞", "línzhēn"), ("在", "zài"), ("的", "de"), ("时候", "shíhou")])
        # a name its translation spells another way than the dictionary reads it keeps that reading: no rule over it
        self.assertEqual([w.above for w in film("单田芳")], ["shàntiánfāng"])

    def test_a_name_is_cut_off_the_word_it_was_glued_to(self):
        # remind me to ask Qiao (Ling) to pay us overtime: 问 "ask" and the name
        self.assertEqual(cut(ZH.tokenize, "一定得问乔苓要加班费"), "一定|得|问乔苓|要|加班费")
        self.assertEqual(cut(ZH.knowing({"乔苓": "qiaoling"}, {}), "一定得问乔苓要加班费"), "一定|得|问|乔苓|要|加班费")
        # Quede Games ... before their third quarterly report: 雀|德 without the name
        self.assertEqual(cut(ZH.knowing({"雀德": "quede"}, {}), "希望我们能在雀德游戏后天公布第三季度财报之前"),
                         "希望|我们|能|在|雀德|游戏|后天|公布|第三季度|财报|之前")

    def test_a_line_with_no_name_or_guess_in_it_is_cut_as_it_was(self):
        """Take-out's very good now: with S01E01's six names known, 可好|了 had become 可好了."""
        film = ZH.knowing(dict.fromkeys(["程小时", "乔苓", "陆光", "雀德", "朱总", "胡某"], ""), {})
        for line in ("现在的外卖做得可好了", "你只有12个小时", "希望我们能在后天公布第三季度之前",
                     "据警方调查 死者生前担任财务相关工作"):
            with self.subTest(line=line):
                self.assertEqual(cut(film, line), cut(ZH.tokenize, line))
        self.assertEqual(cut(film, "现在的外卖做得可好了"), "现在|的|外卖|做|得|可好|了")

    def test_the_guessed_words_are_those_in_no_dictionary_once_the_names_are_words(self):
        self.assertEqual(ZH.guessed("一定得问乔苓要加班费"), ["问乔苓"])
        self.assertEqual(ZH.guessed("一定得问乔苓要加班费", {"乔苓"}), [])
        self.assertEqual(ZH.guessed("你说的有戏不会指的是床戏吧"), ["床戏"])  # You don't mean a bed scene, do you
        self.assertEqual(ZH.guessed("你只有12个小时"), [])
        self.assertEqual(ZH.guessed("陸光這什麼情況啊", {"陸光"}), [])  # as its traditional file writes Lu Guang

    def test_a_guessed_word_is_kept_or_cut_into_the_parts_it_was_given(self):
        film = ZH.knowing({}, {"床戏": ["床戏"], "这张": ["这", "张"], "有娘生": ["有", "娘生"], "货没到": ["货", "没到"]})
        self.assertEqual(cut(film, "你说的有戏不会指的是床戏吧"), "你|说|的|有戏|不会|指|的|是|床戏|吧")
        self.assertEqual(cut(film, "这张是EMMA前天晚上十点"), "这|张|是|EMMA|前天|晚上|十点")  # This one is Emma, 10 pm
        # a part that is no dictionary word is kept as given: 娘生 "born of a mother", 没到 "hasn't arrived"
        self.assertEqual(cut(film, "有娘生"), "有|娘生")
        self.assertEqual(cut(film, "货没到"), "货|没到")

    def test_parts_that_dont_spell_the_word_are_not_used(self):
        film = ZH.knowing({}, {"床戏": ["床", "戏剧"], "这张": []})
        self.assertEqual(cut(film, "你说的有戏不会指的是床戏吧"), "你|说|的|有戏|不会|指|的|是|床戏|吧")
        self.assertEqual(cut(film, "这张是EMMA前天晚上十点"), "这|张|是|EMMA|前天|晚上|十点")  # by the free rule

    def test_a_guess_nobody_judged_is_cut_when_a_very_common_character_is_at_its_edge(self):
        for word, parts in (("这新", ["这", "新"]), ("我土", ["我", "土"]), ("找个", ["找", "个"]),
                            ("床戏", ["床戏"]), ("剧透", ["剧透"]), ("林真", ["林真"]), ("女寝", ["女寝"]),
                            ("粉洒", ["粉洒"]),  # glued and kept: 粉 "powder" and 洒 "sprinkled" are both rare
                            ("等会", ["等", "会"]), ("两人", ["两", "人"])):  # real words, wrongly cut
            with self.subTest(word=word):
                self.assertEqual(ZH.unglued(word)[0], parts)
        self.assertEqual(ZH.unglued("林真")[1], 19988)
        self.assertEqual(ZH.unglued("女寝")[1], 27951)
        self.assertLess(ZH.unglued("女寝")[1], zh.GLUED)
        self.assertEqual(ZH.unglued("林真", sure=True)[0], ["林", "真"])  # known not to be one word
        film = ZH.knowing({}, {})
        self.assertEqual(cut(film, "这新来的"), "这|新|来|的")
        self.assertEqual(cut(film, "坑爹啊"), "坑爹|啊")  # what a rip-off

    def test_a_name_can_be_told_only_when_no_dictionary_has_it(self):
        self.assertTrue(ZH.nameable("朱总"))  # Boss Zhu
        self.assertTrue(ZH.nameable("香花草"))
        self.assertFalse(ZH.nameable("缺德"))  # "wicked", which the transcriber wrote for Quede
        self.assertFalse(ZH.nameable("小时"))
        self.assertFalse(ZH.nameable("女寝那一碗"))  # the dish "the girls' dorm bowl": five characters
        self.assertFalse(ZH.nameable("EMMA"))

    def test_the_translations_spelling_finds_the_characters_it_spells_by_any_reading(self):
        keys = {"chengxiaoshi", "xiaoshi", "luguang", "shantianfang", "han"}
        self.assertEqual(ZH.spelt(["程小时", "你只有12个小时"], keys),
                         [(0, 0, 3, "chengxiaoshi"), (0, 1, 3, "xiaoshi"), (1, 6, 8, "xiaoshi")])
        self.assertEqual(ZH.spelt(["陸光 你有什麼要問的嗎"], keys), [(0, 0, 2, "luguang")])  # the places are the line's
        self.assertEqual(ZH.spelt(["单田芳先生"], keys), [(0, 0, 3, "shantianfang")])  # 单 is dān, and Shàn as a surname
        self.assertEqual(ZH.spelt(["陆 光", "哈嗯"], keys), [])  # not across a space; 嗯 "mm" is no syllable of a name
        for name, key in (("曾黎", "zengli"), ("解晓东", "xiexiaodong"), ("仇英", "qiuying"), ("朴树", "piaoshu"),
                          ("乐进", "yuejin")):
            with self.subTest(name=name):
                self.assertEqual(ZH.spelt([name], {key}), [(0, 0, len(name), key)])

    def test_a_names_reading_follows_its_translations_spelling(self):
        """A character read otherwise in a name than pypinyin reads it, with real people's surnames (no line of the
        two films has one). The spelling has no tones: it picks the reading, and the tone is pypinyin's for it."""
        for name, spelt, usual, read in (
                ("单田芳", "shantianfang", "dāntiánfāng", "shàntiánfāng"),  # Shan Tianfang, the storyteller
                ("曾国藩", "zengguofan", "céngguófān", "zēngguófān"),  # Zeng Guofan
                ("解晓东", "xiexiaodong", "jiěxiǎodōng", "xièxiǎodōng"),  # Xie Xiaodong, the singer
                ("仇英", "qiuying", "chóuyīng", "qiúyīng"),  # Qiu Ying, the painter
                ("朴树", "piaoshu", "pǔshù", "piáoshù"),  # Pu Shu the singer, were his name read as the surname Piao
                ("乐进", "yuejin", "lèjìn", "yuèjìn")):  # Yue Jin, the general
            with self.subTest(name=name):
                line = f"{name}来了"  # ... has come
                self.assertEqual("".join(w.above for w in ZH.tokenize(name)), usual)
                word = ZH.knowing({name: spelt}, {})(line)[0]
                self.assertEqual((word.core, word.above, word.roman), (name, read, spelt))
                self.assertEqual(ZH.knowing({name: ""}, {})(line)[0].above, usual)  # a name nobody spelt

    def test_a_name_read_as_usual_keeps_pypinyins_reading(self):
        film = ZH.knowing({"程小时": "chengxiaoshi", "乔苓": "qiaoling", "乐毅": "yueyi", "华罗庚": "hualuogeng"}, {})
        self.assertEqual([w.above for w in film("程小时 乔苓 乐毅 华罗庚")],
                         ["chéngxiǎoshí", "qiáolíng", "yuèyì", "huáluógēng"])
        self.assertEqual(film("一定得问乔苓要加班费")[1].above, "děi")  # the line's other readings as they were
        # a spelling that isn't the name's by any reading changes nothing
        self.assertEqual(ZH.knowing({"乔苓": "luguang"}, {})("乔苓")[0].above, "qiáolíng")

    def test_a_reading_by_the_spelling_keeps_the_apostrophe_between_syllables(self):
        self.assertEqual(ZH.knowing({"单安": "shanan"}, {})("单安")[0].above, "shàn'ān")  # (made up)

    def test_the_plain_tokenizer_and_jiebas_dictionary_are_as_they_were(self):
        import jieba
        before = cut(ZH.tokenize, "程小时 一定得问乔苓要加班费")
        ZH.knowing({"程小时": "chengxiaoshi", "乔苓": "qiaoling"}, {"床戏": ["床", "戏"]})("程小时")
        self.assertEqual(cut(ZH.tokenize, "程小时 一定得问乔苓要加班费"), before)
        self.assertEqual(before, "程|小时|一定|得|问乔苓|要|加班费")
        self.assertFalse(jieba.dt.FREQ.get("程小时"))
        self.assertFalse(jieba.dt.FREQ.get("乔苓"))

    def test_a_language_without_these_rules_has_none(self):
        for code in ("ja", "en", "fr", "ko"):
            lang = langs.get(code)
            self.assertEqual([getattr(lang, rule) for rule in ("spelt", "nameable", "guessed", "unglued", "knowing")],
                             [None] * 5)


class ByLayerScript(unittest.TestCase):
    """A layer's text is read by the script it is recorded in (Lang.script, langs.in_script), not cue by cue: 默念著
    "reciting silently" has no character t2s changes, so read cue by cue its 著 is zhù."""

    def test_no_script_is_as_before(self):
        self.assertEqual(zh._analysis("默念著"), "默念著")           # read zhù: the known per-cue limit, kept for old layers
        self.assertEqual(zh._analysis("以後著急"), "以后着急")

    def test_a_traditional_layer(self):
        self.assertEqual(zh._analysis("默念著", "Hant"), "默念着")
        self.assertEqual(zh._analysis("他很著名", "Hant"), "他很著名")
        lang = langs.in_script(langs.get("zh"), "Hant")
        self.assertEqual([(w.surface, w.above) for w in lang.tokenize("默念著")], [("默念", "mòniàn"), ("著", "zhe")])
        self.assertEqual(lang.script, "Hant")

    def test_a_simplified_layer(self):
        self.assertEqual(zh._analysis("以後著名", "Hans"), "以后著名")   # 後 is simplified by t2s; 著 is left alone
        self.assertEqual(langs.in_script(langs.get("zh"), "Hans").script, "Hans")

    def test_words_keep_the_characters_as_written(self):
        lang = langs.in_script(langs.get("zh"), "Hant")
        self.assertEqual("".join(w.surface for w in lang.tokenize("跟著我")), "跟著我")

    def test_a_language_with_one_script_is_itself(self):
        ja = langs.get("ja")
        self.assertIs(langs.in_script(ja, "Hant"), ja)
        zh_lang = langs.get("zh")
        self.assertIs(langs.in_script(zh_lang, None), zh_lang)

    def test_every_rule_that_reads_the_text_reads_it_by_the_script(self):
        hant = langs.in_script(ZH, "Hant")
        # 跟著 "following": 着 serves the word before it; read cue by cue, 著 is zhù and left to a question
        self.assertEqual((ZH.host(["跟", "著"], 1), hant.host(["跟", "著"], 1)), (langs.ASK, 0))
        self.assertEqual(ZH.compare_key("默念著"), "monianzhu")
        self.assertEqual(hant.compare_key("默念著"), "monianzhe")
        # A film's own tokenizer (vocab.film's) reads by the script after knowing has returned it
        film = hant.knowing({}, {})
        self.assertEqual([w.above for w in film("默念著")], ["mòniàn", "zhe"])
        self.assertEqual([w.above for w in ZH.knowing({}, {})("默念著")], ["mòniàn", "zhù"])
        self.assertEqual(ZH.tokenize("默念著")[1].above, "zhù")  # the language's own Lang is as it was

    def test_a_layer_in_a_script_the_language_isnt_written_in_is_refused(self):
        with self.assertRaisesRegex(ValueError, "Latn"):
            langs.in_script(ZH, "Latn")

    def test_a_lang_in_one_script_is_not_put_in_the_other(self):
        # in_script is given the language's own Lang (langs.get): one already reading traditional, asked for
        # simplified, would keep its traditional rules under a simplified name
        hant = langs.in_script(ZH, "Hant")
        with self.assertRaisesRegex(ValueError, "reads Hant already, not Hans"):
            langs.in_script(hant, "Hans")
        self.assertIs(langs.in_script(hant, "Hant"), hant)


if __name__ == "__main__":
    unittest.main()
