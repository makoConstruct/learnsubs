"""How Hong Kong spells names in Latin letters: surnames (SURNAMES) and the characters common in given names (GIVEN),
each to the spellings Hong Kong writes for it, and the forms that may spell a character in a translation (spellings).

Hong Kong names in English follow the Hong Kong Government's romanisation, as on identity documents: neither Jyutping
nor pinyin (陳 Chan, not can4 or Chén; 張 Cheung; 志 Chi; 俊 Chun; 欣 Yan), and one character may be spelt several ways
(周 Chow or Chau; 葉 Yip or Ip; 家 Ka or Kar). A translation of a Hong Kong film writes its people so: "Kwok Chi-bun"
over 郭志斌. yue.spelt matches such a name to the characters a line writes, a character by any of its forms here.

Where the table comes from: written by Claude (2026-11-24) from its own knowledge of that romanisation and of Hong Kong
names as they are written in English, the commonest first; no outside dataset was used and no list copied, so there is
nothing to attribute. An entry its writer was not sure of says `# unsure` and why; a reviewer read the 16 such entries
and 60 others drawn at random, and found none wrong (progress.md in
.superpowers/sdd/2026-11-24-chinese-varieties-4b-cantonese-vocabulary); two `# unsure` entries were added after that
read and no reviewer has read them (卜 Pok, 勳 Fun). A character that has a surname reading and another (曾 Tsang, the
surname, and cang4 "once"; 區 Au and keoi1 "district") is listed by its surname's spelling in SURNAMES, for a character's
Jyutping form is its usual reading's only (spellings): a name's reading that is not the usual one is here or nowhere (單
Sin, not daan1; 易 Yik, not ji6; 平 Ping, not peng4). A spelling equal to the character's toneless Jyutping is listed too
where Hong Kong writes it so (文 Man), though spellings would give it anyway. A wrong or missing entry costs a name: its
characters are not matched to the translation's spelling, and the word is cut as the splitter cuts it.

What it finds of real names (tests/fixtures/yue_names/public_names.tsv, 178 Hong Kong public figures, 173 with a given
name of two characters or more; measured 2026-11-24): 141 given names with the table as first written, 144 once the 13
characters a reviewer named were added (柱, 燊, 霞 among them, all three in the set), and 160 (159 of 178 full names) once
18 characters of the set's missed names were added. That last figure is measured on the set the table was extended
from, so it overstates what the table finds of other names. The 13 still missed are spelt against the convention (Tung
Chee-hwa 董建華, To Kun-sun 涂謹申, Leung Kwan-yuen 梁君彥, Tsang Yok-sing 曾鈺成). Applying the convention (hk) to every
character's reading found 159 of 173 at 141's table, but let particles spell English words: 343 false matches
against the table's 3, on 19,087 real lines (The Last Dance's subtitles, Qwen's transcripts of both films' excerpts,
E8's Tatoeba and UD Cantonese-HK sets, HKCanCor's 16,162: work/chinese-varieties-4b/names2); tests/test_yue.py counts
the table's 3 again on HKCanCor's 16,162 lines alone.
"""
import functools
import re

# Surnames: a character, or a surname of two (歐陽, 司徒), matched as one unit (yue.spelt)
SURNAMES: dict[str, tuple[str, ...]] = {
    "陳": ("Chan",),
    "李": ("Lee", "Li"),
    "黃": ("Wong",),
    "張": ("Cheung",),
    "梁": ("Leung", "Leong"),  # unsure: Leong (Alan Leong Kah-kit writes it; commoner in Macau and Malaysia)
    "林": ("Lam",),
    "劉": ("Lau",),
    "吳": ("Ng",),
    "何": ("Ho",),
    "王": ("Wong",),
    "鄭": ("Cheng",),
    "楊": ("Yeung",),
    "羅": ("Law", "Lo"),
    "郭": ("Kwok",),
    "蔡": ("Choi", "Tsoi", "Choy"),
    "曾": ("Tsang",),
    "謝": ("Tse",),
    "葉": ("Yip", "Ip"),
    "鄧": ("Tang",),
    "周": ("Chow", "Chau"),
    "麥": ("Mak",),
    "馮": ("Fung",),
    "潘": ("Poon", "Pun"),
    "陸": ("Luk",),
    "余": ("Yu", "Yue"),
    "朱": ("Chu",),
    "盧": ("Lo", "Lou"),  # unsure: Lou (seen, but far rarer than Lo)
    "胡": ("Wu", "Woo"),
    "譚": ("Tam",),
    "鍾": ("Chung",),
    "袁": ("Yuen",),
    "蕭": ("Siu",),
    "彭": ("Pang",),
    "徐": ("Tsui", "Chui"),
    "許": ("Hui",),
    "莫": ("Mok",),
    "姚": ("Yiu",),
    "馬": ("Ma",),
    "江": ("Kong",),
    "文": ("Man",),
    "方": ("Fong",),
    "黎": ("Lai",),
    "曹": ("Tso", "Cho"),
    "關": ("Kwan",),
    "杜": ("To",),
    "賴": ("Lai",),
    "范": ("Fan",),
    "嚴": ("Yim",),
    "傅": ("Fu",),
    "高": ("Ko",),
    "古": ("Ku", "Koo"),
    "柯": ("Or",),
    "鄺": ("Kwong",),
    "邱": ("Yau",),
    "丘": ("Yau",),
    "溫": ("Wan",),
    "孫": ("Suen", "Sun"),
    "冼": ("Sin",),
    "霍": ("Fok",),
    "甘": ("Kam",),
    "石": ("Shek",),
    "簡": ("Kan",),
    "易": ("Yik", "Yick"),
    "廖": ("Liu", "Liao"),  # unsure: Liao (a pinyin-like spelling some Hong Kong families keep)
    "程": ("Ching",),
    "龍": ("Lung",),
    "韋": ("Wai",),
    "雷": ("Lui",),
    "施": ("Sze",),
    "卓": ("Cheuk",),
    "湯": ("Tong",),
    "唐": ("Tong",),
    "丁": ("Ting",),
    "崔": ("Tsui", "Chui"),
    "洪": ("Hung",),
    "尹": ("Wan",),
    "歐": ("Au",),
    "區": ("Au",),
    "岑": ("Sham",),
    "沈": ("Shum", "Sham"),
    "翁": ("Yung",),
    "童": ("Tung",),
    "戴": ("Tai",),
    "鄒": ("Chau", "Chow"),
    "姜": ("Keung",),
    "秦": ("Chun",),
    "宋": ("Sung",),
    "蘇": ("So",),
    "鮑": ("Pau",),
    "戚": ("Chik",),
    "邵": ("Shiu",),
    "金": ("Kam",),
    "郁": ("Yuk",),
    "包": ("Pau",),
    "萬": ("Man",),
    "田": ("Tin",),
    "任": ("Yam",),
    "侯": ("Hau",),
    "凌": ("Ling",),
    "連": ("Lin",),
    "梅": ("Mui",),
    "甄": ("Yan",),
    "史": ("Sze",),
    "毛": ("Mo",),
    "祁": ("Kei",),
    "紀": ("Kei",),
    "盛": ("Shing",),
    "寧": ("Ning",),
    "聶": ("Nip",),
    "狄": ("Tik",),
    "費": ("Fai",),
    "池": ("Chi",),
    "車": ("Che",),
    "畢": ("Pat",),
    "滕": ("Tang",),
    "藍": ("Lam",),
    "敖": ("Ngo",),
    "賀": ("Ho",),
    "左": ("Cho",),
    "練": ("Lin",),
    "單": ("Sin",),
    "查": ("Cha",),
    "解": ("Hai",),  # unsure: the surname is read haai6 (Mandarin's Xiè), so Hai; Kai is gaai2 "explain"
    "勞": ("Lo",),
    "褚": ("Chu",),
    "伍": ("Ng",),
    "巫": ("Mo",),
    "柳": ("Lau",),
    "顏": ("Ngan",),
    "倫": ("Lun",),
    "熊": ("Hung",),
    "孔": ("Hung",),
    "魯": ("Lo",),
    "牛": ("Ngau",),
    "白": ("Pak",),
    "薛": ("Sit",),
    "汪": ("Wong",),
    "衛": ("Wai",),
    "容": ("Yung",),
    "殷": ("Yan",),
    "閻": ("Yim",),
    "阮": ("Yuen",),
    "苗": ("Miu",),
    "樊": ("Fan",),
    "夏": ("Ha",),
    "莊": ("Chong",),
    "饒": ("Yiu",),
    "葛": ("Kot",),
    "蔣": ("Cheung", "Chiang"),  # unsure: Chiang (a Wade-Giles spelling some Hong Kong families keep)
    "陶": ("To",),
    "祝": ("Chuk",),
    "鐘": ("Chung",),
    "蒙": ("Mung",),
    "章": ("Cheung",),
    "蒲": ("Po",),
    "房": ("Fong",),
    "滿": ("Mun",),
    "屈": ("Wat",),
    "武": ("Mo",),
    "邢": ("Ying",),
    "顧": ("Ku", "Koo"),
    "貝": ("Pui",),
    "裴": ("Pui",),
    "雲": ("Wan",),
    "利": ("Lee",),
    "呂": ("Lui",),
    "談": ("Tam",),
    "韓": ("Hon",),
    "龔": ("Kung",),
    "匡": ("Hong",),
    "寇": ("Kau",),
    "景": ("King",),
    "桂": ("Kwai",),
    "喬": ("Kiu",),
    "麻": ("Ma",),
    "賈": ("Ka",),
    "孟": ("Mang",),
    "魏": ("Ngai",),
    "倪": ("Ngai",),
    "游": ("Yau",),
    "尤": ("Yau",),
    "佘": ("Sheh",),
    "樂": ("Lok",),
    "鄔": ("Wu",),
    "招": ("Chiu",),
    "植": ("Chik",),
    "禤": ("Huen",),
    "俞": ("Yu",),
    "段": ("Tuen",),
    "齊": ("Chai",),
    "卜": ("Pok",),  # unsure: buk1, which the convention writes Puk; Pok is its pok1 reading, and I cannot name one
    "仇": ("Kau",),  # unsure: the surname is read kau4 (Mandarin's Qiú), sau4 being "enmity"; how Hong Kong spells it
    "覃": ("Tam", "Cham"),  # unsure: read taam4 or cam4 as a surname; which Hong Kong writes
    "湛": ("Cham",),  # unsure: zaam3, by the convention (z as Ch, aam as am); not seen in a name
    "卞": ("Pin",),  # unsure: bin6, by the convention (b as P); not seen in a name
    "翟": ("Chak",),  # unsure: the surname is read zaak6 (dik6 is "pheasant"); Chak by the convention
    "董": ("Tung",),
    "涂": ("To",),
    # 余, 范, 游 and 岳 as a simplified line's traditional copy may write them (han.to_hant: 同余文乐 "with Yu Man-lok" as
    # 同餘文樂, 范生 "Mr Fan" as 範生, 游天龙 as 遊天龍, 岳生 as 嶽生), so that a supplied simplified source finds them too
    "餘": ("Yu", "Yue"),
    "範": ("Fan",),
    "遊": ("Yau",),
    "嶽": ("Ngok",),
    "司徒": ("Szeto",),
    "歐陽": ("Au-Yeung",),
    "上官": ("Sheung-Kwun",),  # unsure: rare; by the convention, and how it is joined
    "司馬": ("Sze-Ma",),  # unsure: rare; by the convention, and how it is joined
    "諸葛": ("Chu-Kot",),  # unsure: rare; by the convention, and how it is joined
}

# Characters common in given names, and 阿 Ah, the prefix of a familiar name (阿明 Ah Ming)
GIVEN: dict[str, tuple[str, ...]] = {
    "志": ("Chi", "Chee", "Che"),  # unsure: Chee and Che (each seen in a public name, Che in one only)
    "偉": ("Wai",),
    "國": ("Kwok",),
    "家": ("Ka", "Kar", "Kah"),  # Kah: Alan Leong Kah-kit
    "嘉": ("Ka", "Kar"),
    "俊": ("Chun",),
    "文": ("Man",),
    "明": ("Ming",),
    "華": ("Wah",),
    "強": ("Keung",),
    "輝": ("Fai",),
    "傑": ("Kit",),
    "欣": ("Yan",),
    "詩": ("Sze", "See"),
    "慧": ("Wai",),
    "阿": ("Ah",),
    "永": ("Wing",),
    "榮": ("Wing",),
    "健": ("Kin",),
    "建": ("Kin",),
    "德": ("Tak",),
    "達": ("Tat",),
    "豪": ("Ho",),
    "浩": ("Ho",),
    "康": ("Hong",),
    "雄": ("Hung",),
    "鴻": ("Hung",),
    "宏": ("Wang",),
    "立": ("Lap",),
    "龍": ("Lung",),
    "耀": ("Yiu",),
    "光": ("Kwong",),
    "英": ("Ying",),
    "瑩": ("Ying",),
    "穎": ("Wing",),
    "儀": ("Yee", "Yi"),
    "怡": ("Yee", "Yi"),
    "綺": ("Yee",),
    "兒": ("Yee", "Yi"),
    "美": ("Mei",),
    "玲": ("Ling",),
    "芳": ("Fong",),
    "婷": ("Ting",),
    "珊": ("Shan",),
    "秀": ("Sau",),
    "麗": ("Lai",),
    "敏": ("Man",),
    "雯": ("Man",),
    "玉": ("Yuk",),
    "潔": ("Kit",),
    "淑": ("Shuk", "Suk"),
    "寶": ("Po", "Bo"),
    "珍": ("Chun",),
    "貞": ("Ching",),
    "清": ("Ching",),
    "青": ("Ching",),
    "晴": ("Ching",),
    "靜": ("Ching",),
    "正": ("Ching",),
    "成": ("Shing", "Sing"),
    "誠": ("Shing",),
    "城": ("Shing",),
    "勝": ("Shing",),
    "興": ("Hing",),
    "慶": ("Hing",),
    "卿": ("Hing",),
    "敬": ("King",),
    "瓊": ("King",),
    "基": ("Kei", "Kee", "Ki"),
    "琪": ("Kei",),
    "棋": ("Kei",),
    "麒": ("Kei", "Ki"),
    "啟": ("Kai",),
    "佳": ("Kai",),
    "繼": ("Kai",),
    "坤": ("Kwan",),
    "君": ("Kwan",),
    "均": ("Kwan",),
    "群": ("Kwan",),
    "筠": ("Kwan",),
    "冠": ("Kwun", "Koon"),
    "寬": ("Foon",),
    "歡": ("Foon",),
    "發": ("Fat",),
    "飛": ("Fei",),
    "菲": ("Fei",),
    "富": ("Fu", "Foo"),
    "福": ("Fuk",),
    "峰": ("Fung",),
    "鋒": ("Fung",),
    "鳳": ("Fung",),
    "海": ("Hoi",),
    "凱": ("Hoi",),
    "可": ("Ho",),
    "漢": ("Hon",),
    "恒": ("Hang",),
    "曉": ("Hiu",),
    "嬌": ("Kiu",),
    "雪": ("Suet",),
    "思": ("Sze", "Si"),
    "子": ("Tsz", "Tze", "Chi"),
    "梓": ("Tsz",),
    "紫": ("Tsz", "Chi"),
    "芷": ("Tsz",),
    "慈": ("Tsz",),
    "智": ("Chi", "Chee"),
    "芝": ("Chi",),
    "之": ("Chi",),
    "致": ("Chi",),
    "詠": ("Wing",),
    "樂": ("Lok",),
    "諾": ("Lok", "Nok"),
    "洛": ("Lok",),
    "朗": ("Long",),
    "亮": ("Leung",),
    "良": ("Leung",),
    "霖": ("Lam",),
    "琳": ("Lam",),
    "蘭": ("Lan",),
    "莉": ("Lei",),
    "理": ("Lee", "Lei"),
    "禮": ("Lai",),
    "力": ("Lik",),
    "倩": ("Sin",),
    "婉": ("Yuen",),
    "源": ("Yuen",),
    "元": ("Yuen",),
    "恩": ("Yan",),
    "仁": ("Yan",),
    "人": ("Yan",),
    "潤": ("Yun",),
    "雲": ("Wan",),
    "韻": ("Wan",),
    "芸": ("Wan",),
    "駿": ("Chun",),
    "進": ("Chun",),
    "振": ("Chun",),
    "鎮": ("Chun",),
    "春": ("Chun",),
    "斌": ("Bun", "Pan"),  # unsure: ban1; Pan by the convention (b as P), Bun as some write it
    "彬": ("Bun", "Pan"),  # unsure: as 斌
    "東": ("Tung",),
    "棟": ("Tung",),
    "彤": ("Tung",),
    "中": ("Chung",),
    "忠": ("Chung",),
    "聰": ("Chung",),
    "宗": ("Chung",),
    "頌": ("Chung",),
    "松": ("Chung",),
    "翠": ("Chui",),
    "瑞": ("Shui",),
    "錦": ("Kam",),
    "天": ("Tin",),
    "添": ("Tim",),
    "廷": ("Ting",),
    "庭": ("Ting",),
    "霆": ("Ting",),
    "定": ("Ting",),
    "澤": ("Chak",),
    "彩": ("Choi",),
    "宇": ("Yu",),
    "裕": ("Yu",),
    "民": ("Man",),
    "曼": ("Man",),
    "孟": ("Man", "Mang"),
    "妙": ("Miu",),
    "妮": ("Nei",),
    "雅": ("Nga",),
    "毅": ("Ngai",),
    "安": ("On",),
    "保": ("Po", "Bo"),
    "波": ("Po", "Por"),
    "佩": ("Pui",),
    "平": ("Ping",),
    "炳": ("Ping", "Bing"),
    "碧": ("Pik",),
    "新": ("San",),
    "辰": ("Sun",),
    "順": ("Shun",),
    "舜": ("Shun",),
    "迅": ("Shun",),
    "星": ("Sing",),
    "秋": ("Chau",),
    "小": ("Siu",),
    "兆": ("Siu",),
    "世": ("Sai",),
    "維": ("Wai",),
    "威": ("Wai",),
    "衛": ("Wai",),
    "熙": ("Hei",),
    "希": ("Hei",),
    "香": ("Heung",),
    "祥": ("Cheung",),
    "昌": ("Cheung", "Cheong"),
    "楚": ("Cho",),
    "祖": ("Tso", "Cho"),
    "卓": ("Cheuk",),
    "心": ("Sum",),
    "森": ("Sum",),
    "蔭": ("Yam",),
    "悅": ("Yuet",),
    "月": ("Yuet",),
    "玥": ("Yuet",),
    "千": ("Chin",),
    "展": ("Chin",),
    "勤": ("Kan",),
    "超": ("Chiu",),
    "朝": ("Chiu",),
    "友": ("Yau",),
    "若": ("Yeuk",),
    "尚": ("Sheung",),
    "毓": ("Yuk",),
    "容": ("Yung",),
    "煥": ("Woon",),
    "和": ("Wo", "Woo"),
    "廣": ("Kwong",),
    "勳": ("Fan", "Fun"),  # unsure: Fun (as 芬 Fun, Priscilla Leung Mei-fun); I cannot name one with 勳
    "柏": ("Pak",),
    "百": ("Pak",),
    "倫": ("Lun",),
    "麟": ("Lun",),
    "綸": ("Lun",),
    "蓮": ("Lin",),
    "銘": ("Ming",),
    "鳴": ("Ming",),
    "岳": ("Ngok",),
    "軒": ("Hin",),
    "賢": ("Yin",),
    "妍": ("Yin",),
    "燕": ("Yin",),
    "彥": ("Yin",),
    "艷": ("Yim",),
    "盈": ("Ying",),
    "權": ("Kuen",),
    "娟": ("Kuen",),
    "全": ("Chuen",),
    "學": ("Hok",),
    "業": ("Yip",),
    "道": ("To",),
    "濤": ("To",),
    "生": ("Sang",),
    "日": ("Yat",),
    "一": ("Yat",),
    "大": ("Tai",),
    "芬": ("Fun", "Fan"),
    "嫻": ("Han",),
    "娥": ("Ngor",),
    "堅": ("Kin",),
    "謙": ("Him",),
    "堯": ("Yiu",),
    "鵬": ("Pang",),
    "茂": ("Mo", "Mau"),
    # The reviewer's examples of common given-name characters the table lacked (each spelt by the rule, hk)
    "霞": ("Ha",),
    "蓉": ("Yung",),
    "瑤": ("Yiu",),
    "菁": ("Ching",),
    "鈞": ("Kwan",),
    "茵": ("Yan",),
    "昕": ("Yan",),
    "杰": ("Kit",),
    "鈺": ("Yuk",),
    "嫣": ("Yin",),
    "根": ("Kan",),
    "柱": ("Chu",),
    "燊": ("Sun",),
    # Characters of real public names the table missed (tests/fixtures/yue_names/public_names.tsv), each its rule spelling
    "泰": ("Tai",),
    "驊": ("Wah",),
    "樺": ("Wah",),
    "嬅": ("Wah",),
    "寰": ("Wan",),
    "寵": ("Chung",),
    "應": ("Ying",),
    "影": ("Ying",),
    "珮": ("Pui",),
    "帆": ("Fan",),
    "臻": ("Chun",),
    "創": ("Chong",),
    "奕": ("Yik",),
    "憶": ("Yik",),
    "伊": ("Yee", "Yi"),
    "起": ("Hei", "Hee"),
    "汶": ("Man",),
    "嶺": ("Ling",),  # its name reading ling5 (Ringo Lam Ling-tung, 嶺南 Lingnan); leng5 "ridge" is the usual
}

_VOWEL = re.compile("[aeiou]")


@functools.cache
def _jyutping(ch: str) -> tuple[str, ...]:
    """ToJyutping's usual reading of a character (the first of its candidates), toneless, a to z; none where it has
    no vowel (唔 m4 "not", 吳 ng4: 唔 would spell the m of "Kam" after 家 Ka, and the table has 吳 and 伍 Ng) or two
    syllables (哩 jing1 lei5 "mile" is not 哩's first; a character of a name is one)."""
    import ToJyutping
    readings = ToJyutping.get_jyutping_candidates(ch)[0][1] or ()
    first = readings[0].strip() if readings else ""
    plain = re.sub(r"[^a-z]", "", first.lower())
    return (plain,) if " " not in first and _VOWEL.search(plain) else ()


@functools.cache
def spellings(chars: str) -> frozenset[str]:
    """The forms, a to z, that may spell `chars` (a character, or a surname of two) in a Latin translation: its
    spellings in SURNAMES and GIVEN in lower case, hyphens and spaces removed ("auyeung"), and for one character its
    usual Jyutping reading without its tone (曾: tsang, the surname, and cang, "once").

    Only the usual reading, not each of ToJyutping's candidates: rare readings of particles spell English words (呢 li1
    and 係 e6 "Lie", 難 no4 and 呢 ne1 "None", 咪 mi1 and 呢 "Mine"). Measured 2026-11-24 with yue.spelt, no time window,
    over 19,087 real Cantonese lines (The Last Dance's subtitles, Qwen's transcripts of both films' excerpts, E8's
    Tatoeba and UD Cantonese-HK sets, HKCanCor's 16,162), the keys being the capitalised words of real English subtitles
    (Another World, Link Click e01-e03), of the model's English glosses of the excerpts, and 252 common English words:
    96 false matches with every candidate, 10 with the usual reading only, and every right one kept (43 Hong Kong names:
    the same 59 right; work/chinese-varieties-4b/names). A character the table lacks is spelt by its Jyutping only: a
    reason to grow the table, not to apply the convention to every character (the module's header)."""
    forms = {re.sub(r"[^a-z]", "", s.lower()) for s in (*SURNAMES.get(chars, ()), *GIVEN.get(chars, ()))}
    if len(chars) == 1:
        forms.update(_jyutping(chars))
    return frozenset(forms)


# ---------- the convention, by rule (hk) ----------
# How the Hong Kong Government writes a Jyutping syllable, initial and final apart, each rule with a name it spells.
# Not used to match (spellings): over 19,087 real lines (those of spellings) it made particles spell English words (啊
# aa3 as "ah" after 嘢 je5: "Yeah" 171 times), 343 false matches against the table's 3 (task-4-report.md, "Fix round 1";
# work/chinese-varieties-4b/names2). It checks the table: every spelling the table gives is the rule's for one of the
# character's readings, or a known exception (tests/test_yue.py).
_INITIALS = ("gw", "kw", "ng", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "w", "z", "c", "s", "j")
_INITIAL = {
    "": ("",), "m": ("m",), "f": ("f",), "n": ("n",), "l": ("l",), "h": ("h",), "w": ("w",), "ng": ("ng",),  # 吳 Ng 顏 Ngan
    "b": ("p",), "p": ("p",),  # unaspirated as aspirated: 鮑 baau Pau, 柏 paak Pak
    "d": ("t",), "t": ("t",),  # 杜 dou To, 田 tin Tin
    "g": ("k",), "k": ("k",),  # 甘 gam Kam, 強 koeng Keung
    "gw": ("kw",), "kw": ("kw",),  # 郭 gwok Kwok, 鄺 kwong Kwong
    "z": ("ch", "ts"), "c": ("ch", "ts"),  # 陳 can Chan, 張 zoeng Cheung; 曾 zang Tsang, 徐 ceoi Tsui, 蔡 Choi or Tsoi
    "s": ("s", "sh"),  # 蕭 siu Siu, 孫 syun Suen; 石 sek Shek, 成 sing Shing, 水 seoi Shui or Sui: both, always
    "j": ("y",),  # 楊 joeng Yeung, 葉 jip Yip, 余 jyu Yu
}
_FINAL = {
    "aa": ("a", "ah"), "a": ("a", "ah"),  # 馬 maa Ma, 家 gaa Ka; 華 waa Wah, 阿 aa Ah
    "aai": ("ai",), "aau": ("au",), "aam": ("am",), "aan": ("an",), "aang": ("ang",),  # 賴 Lai, 包 Pau, 譚 Tam, 簡 Kan, 彭 Pang
    "aap": ("ap",), "aat": ("at",), "aak": ("ak",),  # 達 daat Tat, 白 baak Pak
    "ai": ("ai",), "au": ("au",), "am": ("am",), "an": ("an",), "ang": ("ang",),  # 偉 Wai, 劉 Lau, 林 Lam, 文 Man, 鄧 Tang
    "ap": ("ap",), "at": ("at",), "ak": ("ak",),  # 立 lap Lap, 日 jat Yat, 德 dak Tak
    "e": ("e",), "eu": ("eu",), "em": ("em",), "ep": ("ep",),  # 謝 ze Tse, 車 ce Che
    "ei": ("ei", "ee"),  # 基 gei Kei or Kee, 美 mei Mei, 李 lei Lee, 起 hei Hee (Nina Paw Hee-ching)
    "eng": ("eng",), "ek": ("ek",),  # 鄭 zeng Cheng, 石 sek Shek
    "i": ("i",),  # after z, c, s, j only: see hk
    "iu": ("iu",), "im": ("im",), "in": ("in",), "ing": ("ing",),  # 蕭 Siu, 嚴 Yim, 天 Tin, 明 Ming
    "ip": ("ip",), "it": ("it",), "ik": ("ik",),  # 葉 Yip, 傑 Kit, 力 Lik
    "o": ("o", "or"),  # 何 ho Ho; 柯 o Or, 娥 ngo Ngor (Carrie Lam Cheng Yuet-ngor), 波 bo Por (Chan Kin-por)
    "oi": ("oi",), "on": ("on",), "ong": ("ong",), "ot": ("ot",), "ok": ("ok",),  # 蔡 Choi, 安 On, 方 Fong, 葛 Kot, 莫 Mok
    "ou": ("o",),  # 杜 dou To, 高 gou Ko, 盧 lou Lo, 寶 bou Po
    "u": ("u", "oo"),  # 胡 wu Wu or Woo, 古 gu Ku or Koo (Louis Koo Tin-lok), 富 fu Fu or Foo (Cheng Kar-foo)
    "ui": ("ui",), "ung": ("ung",), "ut": ("ut",), "uk": ("uk",),  # 梅 Mui, 鍾 Chung, 活 Wut, 陸 Luk
    "un": ("un", "oon"),  # 滿 mun Mun; 寬 fun Foon, 煥 wun Woon (Lam Woon-kwong)
    "oe": ("oe",), "oet": ("eut",), "oek": ("euk",),  # 卓 coek Cheuk, 若 joek Yeuk
    "oeng": ("eung", "eong"),  # 張 Cheung, 梁 Leung; unsure: eong (昌 Cheong, Leung Kai-cheong; 梁 Alan Leong)
    "eoi": ("ui",), "eon": ("un",), "eot": ("ut",),  # 徐 ceoi Tsui, 許 heoi Hui; 俊 zeon Chun, 倫 leon Lun; 出 ceot Chut
    "yu": ("u", "ue"),  # 朱 zyu Chu, 書 syu Shu; 余 jyu Yu or Yue
    "yun": ("uen",), "yut": ("uet",),  # 孫 syun Suen, 源 jyun Yuen, 權 kyun Kuen; 月 jyut Yuet, 雪 syut Suet
}


def hk(syllable: str) -> frozenset[str]:
    """The ways the Hong Kong Government's romanisation writes one Jyutping syllable (tone digits ignored), a to z:
    each spelling of its initial with each of its final's (_INITIAL, _FINAL), and these by the pair: i after z or c
    as chi, tsz, tze (志 Chi, 子 Tsz, 黃子華 Dayo Wong Tze-wah), after s as sze, si, see (詩 Sze, 思 Si, 何韻詩 Denise Ho
    Wan-see), after j as yi, yee (兒 Yi, Yee); am after s also um (沈 Shum, 森 Sum); an after z, c, s also un (振 zan
    Chun, as in Leung Chun-ying; 燊 san Sun, as in Stanley Ho Hung-sun); un after g, k also kwun (觀塘 Kwun Tong, 冠
    Kwun). Nothing for a syllable without a vowel (m, ng: 吳's Ng is the table's) or one this does not parse."""
    s = re.sub(r"[^a-z]", "", syllable.lower())
    initial = next((i for i in _INITIALS if s.startswith(i) and s[len(i):] in _FINAL), "" if s in _FINAL else None)
    if initial is None:
        return frozenset()
    final = s[len(initial):]
    if final == "i":
        by = {"z": ("chi", "tsz", "tze"), "c": ("chi", "tsz", "tze"), "s": ("sze", "si", "see"), "j": ("yi", "yee")}
        return frozenset(by.get(initial, tuple(f + "i" for f in _INITIAL[initial])))
    out = {a + b for a in _INITIAL[initial] for b in _FINAL[final]}
    if initial == "s" and final == "am":
        out |= {"sum", "shum"}
    if initial in ("z", "c", "s") and final == "an":
        out |= {a + "un" for a in _INITIAL[initial]}
    if initial in ("g", "k") and final == "un":
        out |= {"kw" + b for b in _FINAL[final]}
    return frozenset(out)
