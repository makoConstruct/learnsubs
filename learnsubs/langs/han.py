"""Chinese's two scripts: which one a text is written in, and the text in the other, keeping every line's length in
code points so that words' positions, runs and readings apply to both (docs/superpowers/specs/
2026-11-23-chinese-varieties-design.md, "Converting").

The converter is OpenCC 1.4.2 (PyPI `OpenCC`). Measured on all 23,375 film and corpus lines, traditional and
simplified (20,749 and 2,626; work/chinese-support, e4), each converted by every configuration: `t2s` and `s2tw`
changed no line's length in code points, though `t2s` changed 1,790 lines' length in UTF-16 (嗰 to 𠮶, outside the
Basic Multilingual Plane). `t2s` is right on Mandarin but for 著, which it leaves: 27 of its 29 differences from Link
Click's official simplified track in 7,041 characters. `s2tw` writes a wrong character 0.88 times per 1,000 characters
of Mandarin subtitles, all at a simplified character with more than one traditional form: 面 "face" for 麵 "noodles",
惡心 for 噁心 "nauseous". The traditional rendering is `s2tw`'s all the same: letting the gloss model choose among the
forms at each such character was tried, and on a whole film (Link Click S01E01) it fixed 2 and broke 7.

Written Cantonese made traditional (`to_hant(..., cantonese=True)`) then takes CANTONESE's rules after `s2tw`: 係 "to
be" where `s2tw` keeps 系 or writes 繫 "tie", Hong Kong's spelling of its particles and words, and 返 and 噉 where a
transcript writes 翻 and 咁 for them. Rules 1 to 10 are
the experiment's on Qwen's Cantonese transcripts (work/chinese-support, e1b-merge, qwen_usable.py); rules 11 and 12 it
proposed and did not apply. Where they differ from its code:
- Rule 1's lookbehind is moved before 系: the experiment put it after, where it looks at 系 itself and never matches,
  so 體系 "system" became 體係.
- Rules 6, 10 and 12 were revised on 2026-11-24 from counts in the experiment's own 379 Qwen texts and from words they
  wrongly changed; rule 7's guards were added for the second reason alone (no 鬱 occurs in those texts). 嚇 becomes
  吓 "huh?, a bit" but where it means "scare": after 驚, 恐, 威, and before 我 "me", 一 (嚇一跳 "gave a start"), 走
  (嚇走 "scare away"), 大 (嚇大 "scared into growing up", but not 大家 "everyone": 提醒吓大家 "just reminding everyone")
  and the like, unless a verb that takes "a bit" stands before it (幫吓我 "help me out"); the experiment's rule made 嚇我
  "scare me" and 嚇一跳 吓. 鬱 keeps 陰鬱 "gloomy", 鬱鬱 "depressed", 鬱結 "pent-up". 咧
  keeps 大大咧咧 "happy-go-lucky", 咧嘴 and 咧開嘴 "grin". 只 "only" stays after 萬一 "what if", 唯一 "the only", 之一
  "one of" — but `s2tw` itself writes 隻 there in 唯一只能 "can only" and 之一只系, and no rule turns 隻 back, so
  through `to_hant` those keep 隻; rule 12's guard only stops it adding more. Rule 6's 大 and rule 12's 哩, 咗, 邊, 成
  and 住 were revised on 2026-11-24 from a round trip (to_hans, then to_hant) of two corpora of transcribed Cantonese
  speech, UD Cantonese-HK and HKCanCor (176,566 Han characters): with the rules as they were, they made 10,261
  characters right and 14 wrong; narrowing 大 changed neither count (no 嚇大 or 吓大 occurs in them), and rule 12's
  five characters, guarded after wider text (see the rule), made 35 more right and none wrong.
With rules 1 to 10 as the experiment had them, 1.5 characters per 1,000 were wrong on the 12,805 positions checked.
Rules 13 and 14 (2026-11-24, work/another-world-cc/p3/c1 of the Another World audit) write 返 "back" and 噉 "like this, then", which
Qwen never writes (翻 and 咁 for them), without the reader's tone (ToJyutping reads 翻 faan1 in 翻譯 "translate" too,
and on HKCanCor 咁 read gam3 is 咁 at only 14% of places): 返 but in the words of 翻 "turn over" (_TURN), and 噉 by
what stands round it (_GAM_FOLLOWED). On text that writes the pairs apart, merged first as Qwen writes them, the
character they give is the text's at: 返 56 of 56 places they fire in CantoCaptions' human Another World, 500 of 502 in
HKCanCor, 56 of 56 in UD Cantonese-HK; 噉 44 of 44, 2,426 of 2,432, 137 of 138 (噉's rule was found on HKCanCor; the
human text, not used to choose it, is the test). They left 1 of 57 返 and 14 of 58 噉 of the human text as 翻 and
咁; since rule 14's extension (below), 7 of the 58 噉.
Where aw30's transcript and the human text have the same word: 26 of 26 翻 made 返, 15 of 19 咁 made 噉, none of its 6
咁 "so" changed; 9 of the 13 咁 read gam3 where gam2 is said are read gam2 now. No line changed length, no other
reading changed, and word splitting on the film-like lines is as before (38 and 33 lines wrong in two askings, written
as people write them; 39 and 34 with 返 and 噉 written as Qwen writes them, 38 and 33 again with these rules).
Rule 14 was extended the same day (work/another-world-cc/fix2/t6, the full film's audit) to 咁 before a verb and to
咁 opening a clause before 先, 要, 可能, 可以 (see _GAM_VERB): right at 51 of 51 places in the human text, 2,545 of
2,551 in HKCanCor, 139 of 141 in UD Cantonese-HK; on the full film's transcript it mends 8 of the 16 咁 the human text
has as 噉 and changes none of its 14 咁 "so".
Rule 4 is the experiment's turned round (搵 to 揾 "look for", as CantoCaptions writes it), and SPELLINGS follow the
twelve: the conventions' spellings of other words (唔使 "no need", 傾偈 "chat"; see the list). A Cantonese gloss gets
rule 4 and SPELLINGS alone (cantonese_spellings).
Every rule replaces one code point by one (𠮶, outside the Basic Multilingual Plane, by 嗰), so a line keeps its
length."""
import re
import unicodedata
from typing import Iterable

from opencc import OpenCC

from . import HAN_ONLY
from ..han_scripts import NEITHER

# Not tw2s: it turns simplified 么 into 幺.
_T2S = OpenCC("t2s")
# Taiwan's forms of characters (裡, 為, 臺), not its words (s2twp would make 软件 軟體).
_S2TW = OpenCC("s2tw")
JUDGED_ONLY = 20  # characters only one script writes: with fewer, a text's script is its language's default

# t2s leaves 著, which simplified writes for zhù; in traditional text it is also 着 (跟著 gēnzhe) outside these words.
# Not 著有 著書 著文 著譯 著作 合著 新著 知著 大著 論著 雜著 編著 譯著 著錄, which dialogue means as 聽著有道理, 看著書,
# 寫著作業, 合著眼睛, 重新著手, 討論著, 夾雜著, 聽著錄音: so the formal 他著有三本書, 他的著作, 三人合著 read zhe. 著名
# and 顯著 still catch the odd 叫著名字, 明顯著急.
_ZHU = ("著作权 著作權 著名 著称 著稱 著述 著者 显著 顯著 名著 原著 巨著 专著 專著 遗著 遺著 土著 卓著 昭著 拙著 撰著 "
        "见微知著 見微知著 著书立说 著書立說").split()
# Simplified text quotes with curly marks, traditional with corner brackets. Converting to traditional changes the
# double marks only, and only in a line with a Han character: ’ is also the apostrophe of English words in these
# subtitles (Link Click's songs, ♪stop thinkin’ bout it♪), and a line all in English keeps its own quotation marks.
_CURLY = str.maketrans("「」『』", "“”‘’")
_CORNER = str.maketrans("“”", "「」")
# Rule 13: the words where 翻 is "turn over, translate, overturn" and not 返 "back": HKCanCor's (翻版 "pirated", 翻譯,
# 翻本 "win back losses"), and the lexicon's words where it means turning, chosen by meaning; then 翻白眼 "roll one's
# eyes", 翻動, 翻側 "tip over", 翻倒, 內翻 and 外翻, 翻肚, which Tatoeba and HKEval have and the rule turned to 返 before
_TURN = ("翻譯 推翻 翻身 翻閱 翻版 翻新 翻查 翻案 翻臉 翻滾 翻本 翻開 翻頁 翻轉 翻騰 翻覆 空翻 翻印 翻唱 翻拍 翻盤 翻車 翻船 "
         "翻牆 翻蓋 翻領 翻白眼 翻動 翻側 翻倒 內翻 外翻 翻肚 翻筋斗 翻跟斗 翻跟頭 翻天覆地 天翻地覆 翻來覆去 人仰馬翻 "
         "馬仰人翻 翻箱倒籠 翻山越嶺 翻雲覆雨 翻江倒海 倒海翻江 翻舊帳 翻舊賬 翻老賬 鬧翻 老翻 翻煲 翻湧 翻悔 翻耕").split()
_FAAN = "(?!" + "|".join(f"(?<={w[:w.index('翻')]})翻{w[w.index('翻') + 1:]}" if w.index("翻") else w
                         for w in _TURN) + ")翻"
# Rule 14: what stands round 咁 where HKCanCor writes 噉 "like this, then" (gam2) and not 咁 "so" (gam3): a clause's
# edges (a mark, a space, the text's ends), the sentence-final particles, and the characters after a clause-opening
# 噉 that HKCanCor writes 10 times or more after it and never after 咁 (but 有, 唔, 可: 咁有錢 "so rich", 咁唔小心 "so
# careless", 咁可怕 "so frightening")
_EDGE = " ,.?!…~，。？！、～；;：:「」『』\"“”()（）"
_GAM_PARTICLES = "呢嘅啊呀吖喇啦囖咯囉喎噃㗎嘛咩吓"
_GAM_FOLLOWED = "你我佢但咪就跟所即又都嗰如其點係而另然同個"
# Extended on 2026-11-24 from the 16 places of Another World's full transcript where the human text has 噉 and the
# rule left 咁 (scratch in work/another-world-cc/fix2/t6/, which may not last). Counted at the places HKCanCor writes
# either and the rule did not reach (with its 𠻺 𡃉 𠸏 taken as particles, which Qwen writes 嘅 or 啊), merged as Qwen
# writes them; a part was built if right at 97% of 30 such places or more, wrong at none of the film's 14 咁 "so", and
# mending one of the 16. Built:
# - 咁 directly before a verb (_GAM_VERB): HKCanCor 85 噉 to none (講 "say" 39, 睇 "look" 9, 問 "ask" 8, 做 "do" 7,
#   話 6, 諗 "think" 4, 去 "go" 4, 行 "walk" 3, 寫 "write" 2, 叫 "call" 2, 玩 "play" 1); 85 to 3 without the guard
#   after 亂 "recklessly" and 猛 "incessantly", which HKCanCor writes 咁 after (亂咁講 "talk recklessly", 猛咁問 "keep on
#   asking", 5 and 5; the film's human text too: 亂咁殺人 "kill recklessly"). Not 搞 (咁搞笑 "so funny", 7 to 2).
# - 咁 opening a clause before 先 "only then", 要 "need", 可能 "maybe", 可以 "can": 34 to none (9 of them 先 and 要).
#   Not 可 alone, though HKCanCor has 28 to none, for 咁可怕 "so scary!", 咁可愛 "so cute!".
# Eighteen guards come from meaning alone, adjectives and set phrases that start with the verb, none of them after
# 噉 or 咁 in HKCanCor or UD where the rule would reach (only 咁先進 once, inside a clause): 咁做作 "so affected", 咁講究
# and 咁講求 "so fussy", 咁講義氣 "so loyal", 咁講道理 and 咁講理 "so reasonable", 咁寫意 "so carefree", 咁寫實 "so
# realistic", 咁睇得開 "so easy-going", 咁睇得起 "think so highly of", 咁睇唔開 "can't let it go so", 咁睇重 "value so",
# 咁行運 "so lucky"; and in the opening part 咁先進 "so advanced", 咁要緊 "so important", 咁要好 "so close", 咁要命 "that
# bad", 咁要強 "so competitive". Ten were added on review on 2026-11-25, changing no count: 講義氣, 講道理, 講理, 寫意,
# 寫實, 睇得起, 睇唔開, 睇重, 要命, 要強. The whole rule: HKCanCor 2,545 of 2,551 places right (2,426 of 2,432 before),
# UD Cantonese-HK 139 of 141 (137 of 138; the new wrong one 做賊咁做 "act like a thief", 噉 by meaning); of the film's
# 16, 8 mended (咁做 "do it like this" thrice, 咁講, 咁問, 咁先可以, 咁要點樣, 咁可能), none of its 14 咁 "so" changed.
# Measured and not built: after a doubled or manner word (好好咁照顧 "look after properly"): 7 to none, too few; after
# a particle with no mark between: 19 to 2, and it broke 2 of the film's 咁 "so" (睇到嘅咁唔同 "so different from
# what I see"); after 因為 "because" or 原來 "it turns out": 1 to 1; opening a clause before anything: 447 to 90 (83%).
_GAM_VERB = r"(?<![亂猛])咁(?=做(?!作)|講(?![究求義道理])|寫(?![意實])|[話諗問去叫玩]|睇(?!得[開起]|唔開|重)|行(?!運))"
_GAM_OPENS = r"先(?!進)|要(?![緊好命強])|可[能以]"
# In this order, on s2tw's output. OpenCC 1.4.2's s2tw already writes 嗰 (rule 3).
CANTONESE = tuple((re.compile(pattern), replacement) for pattern, replacement in (
    (r"(?<![體派星科直院母父旁嫡世水])系(?![統列數譜])", "係"),  # "to be"; 系統 體系 "system", 系列 "series" kept
    (r"(?<![聯維牽])繫(?![鞋帶])", "係"),  # "to be"; 聯繫 "contact", 繫鞋帶 "tie shoelaces" kept
    ("\U00020BB6", "嗰"),  # 𠮶 "that"
    # "look for": s2tw writes 搵, CantoCaptions 揾, as HKCanCor does (260 to none; UD, Tatoeba and HKEval write 搵): the
    # one Hong Kong form of the conventions' "Character Variants" table taken (the rest is the owner's to decide). The
    # rule was 揾 to 搵 until 2026-11-24. On the film-like lines word splitting is measured on (the film's words asked
    # about the lines before respelling), 揾 changed no count, though PyCantonese cut 揾|到 "found", 揾|人, 揾|吓 on 3
    # of them, where it keeps 搵到, 搵人, 搵吓 whole; the reference allows either
    ("搵", "揾"),
    (r"曬(?![太乾衫黑傷])", "晒"),  # "all, completely"; 曬太陽 "sunbathe" kept
    # "huh?" and "a bit"; "scare" kept after 驚 恐 威 and before what follows "scare" (我 "me", 一 in 嚇一跳 "gave a
    # start", 死 in 嚇死 "scared to death", 走 in 嚇走 "scare away", 大 in 嚇大 "scared into growing up" but not in 大家
    # "everyone", as 提醒吓大家 "just reminding everyone", or 大自, as 大自然 "nature"), unless a verb that takes "a bit"
    # stands before it (幫吓我 "help me out")
    (r"(?<![驚恐威])嚇(?![親到死倒人壞我你佢自一唬窒怕咗走醒]|大(?![家自]))"
     r"|(?<=[睇試諗搵唱等傾行坐問食玩聽講飲息瞓洗執學望幫借用做攞整計叫帶拎搞估打推拉開關查教陪抱摸揀數寫讀畫影拍換改煮買賣答勸氹理])嚇", "吓"),
    (r"(?<![憂抑沉陰蔥鬱])鬱(?![悶金結積鬱])", "郁"),  # "move"; 憂鬱 "melancholy", 陰鬱 "gloomy", 鬱結 "pent-up" kept
    (r"(?<!喧)譁", "嘩"),  # "wow"
    ("噶", "㗎"),  # a particle
    (r"(?<!咧)咧(?![咧嘴開])", "呢"),  # a particle; 大大咧咧 "happy-go-lucky", 咧嘴 咧開嘴 "grin" kept
    ("箇", "個"),  # the measure word
    # the measure word after "this", "that", "one"; not "only" after 萬一 "what if", 唯一 "the only", 之一 "one of".
    # Also after 哩 (HKCanCor's 1990s spelling of 呢 "this", 13), 咗 (a verb's "done", 8), 邊 "which" (7), 成 "whole"
    # (4), 住 (a verb's "-ing", 4): the five commonest characters before a 隻 the rule left as 只 on a round trip of UD
    # Cantonese-HK and HKCanCor, and no 只 "only" after any of them there; not 我 "my" (6, against 3 "only": 我只係 "I
    # only") or 你 "your" (5, against 1). But only where 只 does not start a word for "only" (只有, 只係, 只要, 只不過,
    # 只可以, 只怕, 只能): in other real Cantonese text (WSYue-eval, Tatoeba, HKEval, rime-cantonese's phrases and the
    # site's own catalogue, 5.8 million Han characters, round-tripped as above) the five, unguarded, made 173 right and
    # 12 wrong, every wrong one 只 "only" before one of those (證明咗只有 "proved that only", 變成只係 "became only",
    # 諗住只係 "intended only to"); these guard words were chosen after reading those lines, and with them it is 172
    # right and none wrong (the one lost: 邊隻係 "which one is"). On UD Cantonese-HK and HKCanCor, 35 right and none
    # wrong (57 still left). 呢 and 嗰 keep the rule unguarded: 呢隻係 "this one is" is real.
    (r"(?<=[呢嗰])只|(?<=[哩咗邊成住])只(?![有係要不可怕能])|(?<![萬唯之]一)(?<=一)只", "隻"),
    # 返 "back", which the recogniser never writes (翻 for it, 27 times in aw30), but in the words of 翻 (_TURN)
    (_FAAN, "返"),
    # 噉 "like this, then", which it never writes either (咁 for both): before 樣 or a sentence-final particle, closing
    # a clause, opening one before a pronoun, a joining word (_GAM_FOLLOWED) or 先, 要, 可能, 可以 (_GAM_OPENS), and
    # before a verb (_GAM_VERB); 咁 "so" stays before an adjective, 多, 耐 (咁大, 咁耐), and wherever none of these
    # holds (真誠咁相信 "sincerely believe")
    (rf"咁(?=樣|[{_GAM_PARTICLES}{_EDGE}]|$)|(?<![^{_EDGE}])咁(?=[{_GAM_FOLLOWED}]|{_GAM_OPENS})|{_GAM_VERB}", "噉"),
))
# Then written Cantonese as the CantoCaptions conventions spell it (github.com/notHulK11/CantoCaptions, README "Other
# Required CantoCaptions Conventions", read 2026-11-24; its spellings followed, none of its text used): the rows that
# put one character for one, measured 2026-11-24 (work/cantonese-followups/conventions) on the three transcripts of
# The Last Dance and Another World, HKCanCor, UD Cantonese-HK and wider text (WSYue-eval, Tatoeba, HKEval,
# rime-cantonese), every hit read up to 50 a rule: none of these replaced a different word, none changed a reading
# (ToJyutping reads both forms alike; but 唔單隻, s2tw's 隻 zek3, becomes 止 zi2), and none occurs in the film-like lines
# word splitting is measured on. The aligner's letters change for some (剩 sheng to 淨 jing, 地 di to 哋 die, 搞 gao to 攪
# jiao): not measured. Each only in its word, and guarded, with no real case seen, against 過剩係 "surplus is", 思惟有
# "thinking has", 打搞笑牌 "play the comedy card", 傾計策. None occurs in the three transcripts either: Qwen writes the
# conventions' form already, or neither. 俾 to 畀 "give, let, by" since 2026-11-24 (work/another-world-cc/p3/c4): first
# left out, since PyCantonese glues 畀 to its neighbours (2 more film-like lines cut wrong in each of two askings); now
# written, and read as 俾 by Cantonese's splitter and reader where we wrote it (langs/yue.py _analysis), on 101 of 102
# places right in two human texts (CantoCaptions' Another World 26 of 26, UD Cantonese-HK 75 of 76; HKCanCor writes 俾
# for the word); not in 俾斯麥 "Bismarck", 俾格米 "pygmy", Macau's street names (俾利喇街, 俾若翰街, 意那素俾蘇亞街,
# 聖嘉俾厄爾), the literary 俾使, 俾能, 俾倪, 俾夜作晝, or 俾路支 "Baluchistan". Left out: 宜家 to 而家 "now" (宜家 is also
# IKEA), 依家 to 而家 and 姐係, 啫係, 唧係 to 即係
# "that is" (read ji1 and ze1 or zek1, as said, where the conventions' forms read ji4 and zik1; 家姐係 "elder sister is",
# 啫係嘛 the particle then "right?"), 她 to 他 and 妳, 您 to 你 (in names: 宜妳內衣, 您好地中海餐廳), 渠 to 佢 (渠道 "channel"), and the rows
# that depend on the word (搞 or 攪: 攪拌 "stir"; 抖 or 唞: 發抖 "tremble"; 便 or 邊, 督 or 篤, 只不過 or 之不過).
SPELLINGS = tuple((re.compile(pattern), replacement) for pattern, replacement in (
    (r"俾(?!斯麥|格米|路支|倪|夜作|晝作|利喇|若翰|蘇亞|厄爾|使|能)", "畀"),  # "give, let, by" (Qwen writes 俾 11 times in aw30)
    (r"(?<=唔)駛", "使"),  # 唔使 "no need" (HKCanCor 120 to none; Tatoeba, HKEval, rime 36 hits)
    (r"(?<!過)剩(?=係)", "淨"),  # 淨係 "only" (HKCanCor 63 to 2); 過剩係 "surplus is" kept
    (r"(?<=傾)計(?![劃畫策])", "偈"),  # 傾偈 "chat" (HKCanCor 13 to 4); 傾計劃 "discuss the plan", 傾計策 kept
    ("癐", "攰"),  # "tired" (HKCanCor 6 to 1)
    ("喐", "郁"),  # "move" (HKCanCor 13 to none)
    ("㩒", "撳"),  # "press" (HKCanCor 17 to none)
    (r"(?<=爹)[地啲]", "哋"),  # 爹哋 "daddy"
    # 唔止, 唔單止 "not only" (HKCanCor 10 to 6); 隻 too after 唔單, where s2tw makes 唔单只 唔單隻 (WSYue-eval, 2)
    (r"(?<=唔)只|(?<=唔單)[只隻]", "止"),
    (r"衹(?=係)|(?<!神)祇(?=係)", "只"),  # 只係 "only" (UD 5 祇係, all "only"); 神祇係 "a deity is" kept
    ("証", "證"),  # "proof, certificate" (HKCanCor 16 to 8)
    (r"(?<!思)惟(?=有)", "唯"),  # 唯有 "can only"; 思惟有 "thinking has" kept
    (r"(?<=打)搞(?!笑)", "攪"),  # 打攪 "disturb" (打攪晒 "sorry to bother you"); 打搞笑牌 "play the comedy card" kept
))
_GLOSSED = (CANTONESE[3], *SPELLINGS)


def particle_zhe(text: str) -> str:
    """`text` with 著 as 着 (the aspect particle, 跟著 "following") outside the words that read it zhù (著名 "famous",
    顯著 "marked"), in simplified or traditional characters; the same length."""
    if "著" not in text:
        return text
    zhu = {i for w in _ZHU for m in re.finditer(w, text) for i in range(m.start(), m.end())}
    return "".join("着" if c == "著" and i not in zhu else c for i, c in enumerate(text))


def script_of(lines: Iterable[str], default: str) -> str:
    """"Hans" or "Hant": the script more of `lines`' characters only it writes are in (HAN_ONLY), when there are at
    least JUDGED_ONLY such characters and the two counts differ; otherwise `default`. A name in the other script (a
    film's title as Taiwan writes it, 樂來越愛你 "La La Land") is outweighed by the lines around it."""
    text = "".join(lines)
    hans, hant = (sum(c in HAN_ONLY[s] for c in text) for s in ("Hans", "Hant"))
    if hans + hant < JUDGED_ONLY or hans == hant:
        return default
    return "Hans" if hans > hant else "Hant"


def to_hans(text: str) -> str:
    """Traditional `text` in simplified characters: `t2s`, 著 as the particle 着 (particle_zhe), corner brackets as
    curly quotation marks, and at a position where `t2s` gives a character outside the Basic Multilingual Plane, the
    character as written: 嗰 ("that", Cantonese) stays, where `t2s` gives 𠮶, which the Noto CJK fonts lack."""
    out = particle_zhe(_T2S.convert(text)).translate(_CURLY)
    if len(out) != len(text):
        return out
    return "".join(c if ord(o) > 0xFFFF else o for c, o in zip(text, out))


def to_hant(text: str, cantonese: bool = False) -> str:
    """Simplified `text` in traditional characters as Taiwan writes them (`s2tw`), and in a line with a Han character
    double curly quotation marks as corner brackets (“” to 「」; ‘’ stay, see _CORNER). With `cantonese`, then
    CANTONESE's rules and SPELLINGS. The same length in code points."""
    out = _S2TW.convert(text)
    if any(unicodedata.name(c, "").startswith("CJK UNIFIED") for c in out):
        out = out.translate(_CORNER)
    if cantonese:
        for pattern, replacement in (*CANTONESE, *SPELLINGS):
            out = pattern.sub(replacement, out)
    return out


def cantonese_spellings(text: str) -> str:
    """Traditional Cantonese `text` (a gloss a model wrote) with rule 4 and SPELLINGS, the conventions' spellings,
    and nothing else: no conversion, and none of CANTONESE's rules that mend s2tw's choices. `text` itself where none
    applies. The same length."""
    out = text
    for pattern, replacement in _GLOSSED:
        out = pattern.sub(replacement, out)
    return text if out == text else out


def mend_simplified(text: str) -> str:
    """Traditional `text` with each character only simplified writes (HAN_ONLY["Hans"], the script check's list) as
    to_hant writes it at that position of the whole line made simplified first (to_hans), and every other character
    as written; `text` itself where it has none, or where either conversion would change its length.

    A Taiwan gloss is checked a batch at a time, so a stray simplified character in a traditional line passes (难 for
    難 "hard" in 真的很难過 "really upset"): on 3,553 lines of 19 Taiwan glosses of one English episode
    (work/chinese-varieties-5/tw-names), this mended the 15 lines that had one and changed no other character, where
    to_hant over the whole line would also have changed 76 good ones (發明了 "invented" as 發明瞭, 傢伙 "guy" as 傢夥,
    台 "stage" as 臺). The line is made simplified first because OpenCC's phrases are simplified ones: beside a
    traditional neighbour a character with two traditional forms takes its default one (頭发 as 頭發, with 發 "emit",
    where 头发 "hair" gives 頭髮), and converted from 头发 it takes the phrase's.

    Its limits: a character on the list in a person's own name is changed too (李慧琼, the Hong Kong legislator Starry
    Lee, as 李慧瓊: 1 line in about 21,000 lines of real traditional text), and so are Japanese forms of kanji in a
    quoted Japanese name or title (東京国際映画祭 "Tokyo International Film Festival" as 東京國際映畫祭), which is mostly
    what Taiwan writes. A character both scripts write (后 "after" or "queen", 里 "inside" or "mile", 干, 只, 面, 台) is
    never changed, so a stray 然后 "then" or 房間里 "in the room" stays as written."""
    if not any(c in HAN_ONLY["Hans"] for c in text):
        return text
    simplified = to_hans(text)
    if len(simplified) != len(text):
        return text
    converted = to_hant(simplified)
    if len(converted) != len(text):
        return text
    return "".join(new if c in HAN_ONLY["Hans"] else c for c, new in zip(text, converted))


def rendering(lines: list[str], script: str, cantonese: bool = False) -> tuple[str, list[str]] | None:
    """The other script's code and `lines` in it: from "Hant" by to_hans, from "Hans" by to_hant, a line at a time,
    with CANTONESE's rules where `cantonese` (lines in Cantonese): simplified Cantonese sent through `s2tw` alone loses
    Cantonese words, 29.8 and 59.2 per 1,000 characters on two corpora of traditional Cantonese (UD Cantonese-HK and
    HKCanCor) converted to simplified by `t2s` and back (work/chinese-support, e4, table 4; no genuine simplified
    Cantonese text was available), 係 "to be" left as 系 "system" above all. None when no line changes, or when any
    line's length in code points changes: a rendering's words sit at the stored text's positions, so it is used only
    where those hold."""
    if script == "Hant":
        other, out = "Hans", [to_hans(line) for line in lines]
    elif script == "Hans":
        other, out = "Hant", [to_hant(line, cantonese=cantonese) for line in lines]
    else:
        raise ValueError(f"not a Han script: {script!r}")
    if out == lines or any(len(a) != len(b) for a, b in zip(lines, out)):
        return None
    return other, out
