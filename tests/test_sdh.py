"""Production SDH normalization must preserve spoken repeats and cue provenance; what SDH adds that isn't said
(speaker labels, readings, written-out sounds) is not shown. Cases are lines of the Japanese SDH track of Ghost in the
Shell S01E01 (work/debug/gits-s01e01-ja)."""
import json
import tempfile
import unittest
from pathlib import Path

import pysubs2

from learnsubs import ingest
from learnsubs import langs
from learnsubs import trace
from learnsubs.langs import ja
from learnsubs.text import load_cues
from learnsubs.timings import export, rebuild

LANG = langs.get("ja")


def write(path: Path, events):
    subs = pysubs2.SSAFile()
    subs.events = [pysubs2.SSAEvent(start=a, end=b, text=t) for a, b, t in events]
    subs.save(str(path), format_='srt')


class SDHTests(unittest.TestCase):
    def convert(self, events, other=None, lang=LANG):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        source = directory / 'native.srt'
        write(source, events)
        if other is not None:
            write(directory / 'tr.subs', other)
        original = source.read_bytes()
        with trace.recording(directory):
            ingest.as_srt(source, directory / 'src.srt', lang=lang,
                          other=directory / 'tr.subs' if other is not None else None)
        self.assertEqual(source.read_bytes(), original)
        rows = [json.loads(line) for line in (directory / 'trace.jsonl').read_text().splitlines()]
        self.read = next(r for r in rows if r['kind'] == 'ingest.read')
        return directory, load_cues(directory / 'src.srt', lang.clean)

    def shown(self, events, **kwargs):
        """(start, end, the text shown: the layer's, canon(raw)) of each line."""
        from learnsubs.text import canon
        _, cues = self.convert(events, **kwargs)
        return [(c.start, c.end, canon(c.raw)) for c in cues]

    def test_repositioned_speaker_text_is_one_utterance_with_its_full_window(self):
        directory, cues = self.convert([
            (175259, 176593, '（荒巻）これはこれは\\N（ボルガレナ）\\Nうん… うん？'),
            (176594, 178262, '{\\an8}（ボルガレナ）\\Nうん… うん？'),
            (176677, 181514, '極東通商代表部に'),
        ])
        self.assertEqual([(c.start, c.end, c.text) for c in cues], [
            (175259, 176593, 'これはこれは'),
            (175259, 178262, 'うん… うん？'),
            (176677, 181514, '極東通商代表部に'),
        ])
        (directory / 'tr.srt').write_text('1\n00:02:55,000 --> 00:02:58,500\nWell?\n')
        units = [{'id': 0, 'start': 175.259, 'end': 178.262,
                  'src_words': [{'cue': 1, 'surface': 'うん…', 'start': 176.8, 'end': 177.6},
                                {'cue': 1, 'surface': 'うん？', 'start': 178.1, 'end': 178.2}],
                  'tr_words': [{'cue': 0, 'surface': 'Well?'}]}]
        result, misses = export(directory, LANG, units, {}, with_text=True)
        self.assertEqual(misses, [])
        refs = result['translations'][0]['units'][0]['src']
        self.assertEqual([rebuild(result['source']['texts'][r[0]], r[1]) for r in refs],
                         ['うん…', 'うん？'])

    def test_adjacent_repeated_utterances_are_not_display_deduplicated(self):
        _, cues = self.convert([(0, 1000, '（甲）うん'), (1001, 2000, '（甲）うん'),
                                (2100, 3000, '（乙）うん')])
        self.assertEqual([c.text for c in cues], ['うん', 'うん', 'うん'])

    def test_inline_sound_annotation_does_not_split_one_speakers_sentence(self):
        for gap in ['', '\\N']:
            with self.subTest(gap=gap):
                _, cues = self.convert([(0, 2000, f'（甲）僕は{gap}（せき）大丈夫')])
                self.assertEqual(len(cues), 1)
                self.assertEqual(cues[0].text.replace('　', ''), '僕は大丈夫')

    def test_same_text_by_different_explicit_speakers_shows_once(self):
        # Their labels aren't shown, so the two lines read the same where they overlap: one line, as any repeat.
        _, cues = self.convert([(0, 1000, '（甲）うん'), (500, 1500, '（乙）うん')])
        self.assertEqual([(c.start, c.end, c.raw) for c in cues], [(0, 1500, 'うん')])

    # Speaker labels: a full-width bracket at a row's start is who speaks (or a sound), not what is said.

    def test_speaker_labels_are_not_shown(self):
        self.assertEqual(self.shown([
            (0, 2000, '（荒巻）くっ… ２班 まだか！'),
            (3000, 5000, '（伊東(いとう)）政府が\\N貴国の“分離独立を認めない方針”に'),
            (6000, 8000, '（誘導係）\\N静かに… 皆さん 急いで 急いで'),
            (9000, 11000, '（荒巻）これはこれは\\N（ボルガレナ）\\Nうん… うん？'),
            (12000, 14000, '（草薙）アナクロ～\\N（バトーのため息）'),
            (15000, 17000, '（オペレーターの\\Nうめき声）\\N待て　警備が動き出した'),
        ]), [
            (0, 2000, 'くっ… ２班 まだか！'),
            (3000, 5000, '政府が\n貴国の“分離独立を認めない方針”に'),
            (6000, 8000, '静かに… 皆さん 急いで 急いで'),
            (9000, 11000, 'これはこれは\nうん… うん？'),
            (12000, 14000, 'アナクロ～'),
            (15000, 17000, '待て　警備が動き出した'),
        ])
        self.assertEqual([(c['text'], c['now'], c['why']) for c in self.read['changed']][:2], [
            ('（荒巻）くっ… ２班 まだか！', 'くっ… ２班 まだか！', 'label'),
            ('（伊東(いとう)）政府が\n貴国の“分離独立を認めない方針”に', '政府が\n貴国の“分離独立を認めない方針”に',
             'label')])

    def test_a_line_of_nothing_but_a_sound_description_is_still_left_out(self):
        self.assertEqual(self.shown([(0, 1000, '（銃撃音）'), (2000, 3000, '（荒巻）\\N（ため息）'),
                                     (4000, 5000, '少佐')]), [(4000, 5000, '少佐')])

    def test_a_bracket_inside_a_sentence_is_shown(self):
        _, cues = self.convert([(0, 2000, '僕は（せき）大丈夫')])
        self.assertEqual([(c.raw, c.text) for c in cues], [('僕は（せき）大丈夫', '僕は大丈夫')])

    def test_labels_are_only_taken_from_a_language_that_has_the_rule(self):
        # English SDH writes its own conventions; spaced languages take out square brackets and a parenthesis after a
        # row's sentence (spaced.shown), and keep the rest, full-width ones too.
        en = langs.get('en')
        self.assertEqual(self.shown([(0, 1000, '(JOHN) Hello (laughs)'), (2000, 3000, '（甲）Hi')], lang=en),
                         [(0, 1000, '(JOHN) Hello (laughs)'), (2000, 3000, '（甲）Hi')])

    # Direction marks: a file can start every row with an invisible U+200E (Netflix's Japanese SDH: Chainsmoker Cat).

    def test_direction_marks_are_taken_out_and_labels_behind_them_found(self):
        shown = self.shown([
            (560100, 562000, '‎（妹子(いもこ)）\\N‎お姉ちゃん'),
            (711335, 713128, '‎頑張ったにゃ～'),
            (1073697, 1076449, '‎（カンサイねこ）お～\\N‎妹(いも)‎ちゃんやないの'),
        ])
        self.assertEqual([t for _, _, t in shown], ['お姉ちゃん', '頑張ったにゃ～', 'お～\n妹ちゃんやないの'])
        self.assertEqual(self.read['marks'], 6)
        directory, cues = self.convert([(711335, 713128, '‎頑張ったにゃ～')])
        self.assertNotIn('‎', (directory / 'src.srt').read_text(encoding='utf-8'))
        self.assertEqual([w.surface for w in LANG.tokenize(cues[0].text)], ['頑張った', 'にゃ～'])

    def test_an_ending_is_glued_to_a_first_word_behind_a_mark_or_a_quote(self):
        # 頑張った "did my best", 保健所 "health office", 妹ちゃん "little sis": one word each wherever the line starts
        for line, first in (('頑張ったにゃ～', '頑張った'), ('保健所の職員かと思ったにゃ', '保健所'), ('妹ちゃんやないの', '妹ちゃん')):
            for lead in ('', '「', '“', '‎', '-'):
                with self.subTest(line=line, lead=lead):
                    words = ja.tokenize(lead + line)
                    self.assertEqual(words[0].core, first)
                    self.assertEqual([w.core for w in words], [w.core for w in ja.tokenize(line)])

    # Dash rows: two speakers in one line, each row a dash and who speaks.

    def test_a_dash_before_a_label_goes_with_the_label(self):
        # "- (Imoko) Eh, no way / - (Yanineko) Huh?!" and "- (Yanineko) Hey, hey / - (Landlady) Hm?"
        directory, cues = self.convert([
            (577535, 579953, '‎-（妹子）え～ やだ\\N‎-（ヤニねこ）はにゃっ!?'),
            (767349, 768391, '-（ヤニねこ）ちょいちょい\\N- （大家）ん？'),
        ])
        self.assertEqual([(c.raw, c.text) for c in cues], [('え～ やだ\nはにゃっ!?', 'え～ やだ　はにゃっ!?'),
                                                           ('ちょいちょい\nん？', 'ちょいちょい　ん？')])
        self.assertEqual([c['why'] for c in self.read['changed']], ['label', 'label'])

    def test_a_dash_without_a_label_is_shown(self):
        self.assertEqual([t for _, _, t in self.shown([(0, 2000, '-え～ やだ\\N-はにゃっ!?'), (3000, 4000, '-5度だ')])],
                         ['-え～ やだ\n-はにゃっ!?', '-5度だ'])

    # Readings: kana in half-width brackets right after the word they read.

    def test_readings_are_not_shown_nor_words(self):
        shown = self.shown([(0, 3000, '改造した佐川(さがわ)重工の2033(にまるさんさん)式'),
                            (4000, 6000, '（バトー）あの部長は切れ者(もん)'),
                            (7000, 9000, 'ライン４(フォー)の洗脳装置(ゴーストコントローラー)'),
                            (10000, 12000, '京(きょう)レの隠れ蓑(みの)')])
        self.assertEqual([t for _, _, t in shown], ['改造した佐川重工の2033式', 'あの部長は切れ者', 'ライン４の洗脳装置',
                                                    '京レの隠れ蓑'])
        _, cues = self.convert([(0, 3000, 'あの部長は切れ者(もん)'), (4000, 6000, '京(きょう)レの隠れ蓑(みの)')])
        surfaces = [w.surface for c in cues for w in LANG.tokenize(c.text)]
        self.assertFalse([s for s in surfaces if '(' in s or ')' in s], surfaces)
        self.assertEqual(self.read['changed'][1]['why'], 'reading')

    def test_other_half_width_brackets_are_text(self):
        # Not kana, or not right after a word: an aside, a name in Latin letters, an English parenthetical.
        self.assertEqual([t for _, _, t in self.shown([
            (0, 1000, 'すごいね(laughs)'), (2000, 3000, 'トム(Tom)だ'), (4000, 5000, 'そう (うん)'),
            (6000, 7000, 'はい。(うん)'), (8000, 9000, '(さがわ)重工')])],
            ['すごいね(laughs)', 'トム(Tom)だ', 'そう (うん)', 'はい。(うん)', '(さがわ)重工'])

    # Repeats: rows shown on through a change in what else is on screen are one line.

    def test_rows_shown_on_below_a_line_that_came_and_went_are_one_line(self):
        self.assertEqual(self.shown([
            (205497, 206497, '{\\an8}（荒巻）うん？\\N次官は 私と同じ便に乗る'),
            (206498, 207583, '次官は 私と同じ便に乗る'),
            (206582, 207582, '{\\an8}（伊東）あっ…'),
            (207583, 207833, '次官は 私と同じ便に乗る'),
            (208542, 212629, '彼は亡命を希望し 受諾され'),
        ]), [
            (205497, 206497, 'うん？'),
            (205497, 207833, '次官は 私と同じ便に乗る'),
            (206582, 207582, 'あっ…'),
            (208542, 212629, '彼は亡命を希望し 受諾され'),
        ])
        self.assertEqual([(d['t0'], d['why']) for d in self.read['dropped']], [(206498, 'repeat'), (207583, 'repeat')])
        self.assertEqual([(c['t0'], c['t1'], c['now'], c['why']) for c in self.read['changed']], [
            (205497, 206497, 'うん？', 'label, split'), (205497, 207833, '次官は 私と同じ便に乗る', 'split'),
            (206582, 207582, 'あっ…', 'label')])

    def test_three_rows_and_a_line_above(self):
        self.assertEqual(self.shown([
            (600726, 601726, '{\\an8}（バトー）さあ？\\N研究所の中央コンピュータ用\\N暗号鍵の管理者が…'),
            (601727, 603895, '研究所の中央コンピュータ用\\N暗号鍵の管理者が…'),
            (602811, 603895, '{\\an8}あ～あ！'),
        ]), [
            (600726, 601726, 'さあ？'),
            (600726, 603895, '研究所の中央コンピュータ用\n暗号鍵の管理者が…'),
            (602811, 603895, 'あ～あ！'),
        ])

    def test_a_line_shown_again_once_a_line_above_it_has_gone_is_one_line(self):
        self.assertEqual(self.shown([
            (60853, 63105, '関与しないと保障できるほど\\N重要な理由です'),
            (61854, 63104, '{\\an8}（荒巻大輔(あらまきだいすけ)）フン…'),
            (63105, 64939, '関与しないと保障できるほど\\N重要な理由です'),
        ]), [
            (60853, 64939, '関与しないと保障できるほど\n重要な理由です'),
            (61854, 63104, 'フン…'),
        ])

    def test_words_said_again_are_not_a_repeat(self):
        lines = [(986611, 989698, '（草薙）おい どうした？\\Nトグサ… トグサ！'), (990156, 991616, 'トグサ！\\N（ノイズ）')]
        self.assertEqual(len(self.shown(lines)), 2)
        # Shown on at once, the same row, with nothing else on screen changing: said twice.
        self.assertEqual(len(self.shown([(0, 1000, 'トグサ！'), (1001, 2000, 'トグサ！')])), 2)

    # Sounds alone: a line that is only sighs, grunts and cries, with no translated words over it.

    def test_lines_of_sounds_alone_with_nothing_translated_over_them_are_dropped(self):
        talk = (20000, 60000, '研究所の中央コンピュータ用 暗号鍵の管理者が…')
        sounds = [(0, 1000, 'ハア… ハアッ！'), (1000, 2000, 'うっ ううっ！'), (2000, 3000, 'うん？'),
                  (3000, 4000, 'ぴぎゅわああ！'), (4000, 5000, 'はわわ…'), (5000, 6000, '（バトー）くっ…')]
        words = [(6000, 7000, 'うわ～っ！　宇宙が降ってくる！'), (7000, 8000, '少佐'), (8000, 9000, 'はい！'),
                 (10000, 11000, 'ああ')]
        groan = (12000, 13000, 'うっ')
        other = [(20000, 60000, 'For the lab central computer, the key administrator...'), (10000, 11000, 'Yeah.'),
                 (12000, 13000, '[groans]')]
        shown = self.shown([*sounds, *words, groan, talk], other=other)
        self.assertEqual([t for _, _, t in shown], [w[2] for w in words] + ['研究所の中央コンピュータ用 暗号鍵の管理者が…'])
        self.assertEqual([(d['text'], d['why']) for d in self.read['dropped']],
                         [(t.replace('\\N', '\n'), 'sounds') for _, _, t in [*sounds, groan]])

    def test_a_sound_under_the_translation_of_another_line_is_dropped(self):
        # "The Vice-Minister will be joining me on my flight." is the words' line, not the gasp under it (GITS S01E01 3:26)
        self.assertEqual([t for _, _, t in self.shown(
            [(205497, 207833, '次官は 私と同じ便に乗る'), (206582, 207582, '{\\an8}（伊東）あっ…')],
            other=[(205580, 208120, 'The Vice-Minister\\Nwill be joining me on my flight.')])], ['次官は 私と同じ便に乗る'])
        # the translation stays on a second after its line ("What do you want, Smoke-face?"), over the next line's
        # groan (Chainsmoker Cat E01 12:52)
        self.assertEqual([t for _, _, t in self.shown(
            [(768390, 772020, 'あ？　なんだ？\\N何か用か ヤニカス'), (772020, 773770, 'うっ…')],
            other=[(769600, 773100, 'What do you want, Smoke-face?')])], ['あ？　なんだ？\n何か用か ヤニカス'])
        # one line's words translated by two lines: the second isn't the sound's that it covers ("Hm... hm?", S01E01 2:55)
        self.assertEqual([t for _, _, t in self.shown(
            [(175259, 176593, '（荒巻）これはこれは'), (175259, 178262, '（ボルガレナ）\\Nうん… うん？'),
             (176677, 181514, '極東通商代表部に\\N商務省の次官殿と組合幹部か')],
            other=[(175430, 176800, 'And what do we have here?'), (176800, 178890, "If it isn't the Far East\\NTrade Representative,"),
                   (178890, 181500, 'the Vice-Minister of Commerce and union bosses.')])],
            ['これはこれは', '極東通商代表部に\n商務省の次官殿と組合幹部か'])
        self.assertEqual([(d['text'], d['why']) for d in self.read['dropped']], [('（ボルガレナ）\nうん… うん？', 'sounds')])

    def test_a_sound_with_a_translation_of_its_own_is_kept(self):
        # "- Let's do it! / - Huh?": the words' line covers less than half of the translation's (GITS S01E02 19:50)
        self.assertEqual([t for _, _, t in self.shown(
            [(1187896, 1190440, '（草薙）\\Nトグサ 分かった？　行くわよ'), (1190690, 1191900, '（トグサ）はあ？')],
            other=[(1187937, 1189439, 'Togusa, did you get that?'), (1189689, 1191566, "- Let's do it!\\N- Huh?")])],
            ['トグサ 分かった？　行くわよ', 'はあ？'])
        # "Sheesh!" starts and ends with あ～あ！, shown above a line of words that had been on screen for two seconds
        # (GITS S01E01 10:02)
        self.assertEqual([t for _, _, t in self.shown(
            [(600726, 601726, '{\\an8}（バトー）さあ？\\N研究所の中央コンピュータ用\\N暗号鍵の管理者が…'),
             (601727, 603895, '研究所の中央コンピュータ用\\N暗号鍵の管理者が…'), (602811, 603895, '{\\an8}あ～あ！')],
            other=[(600851, 602019, 'Hell if I know.'), (602853, 603895, 'Sheesh!')])],
            ['さあ？', '研究所の中央コンピュータ用\n暗号鍵の管理者が…', 'あ～あ！'])
        # a translation that starts and ends with the sound, and with the words under it, is the words' (S01E02 11:47)
        self.assertEqual([t for _, _, t in self.shown(
            [(707540, 708670, 'うんっ… あっ…'), (707750, 709840, 'ヘイ！　邪魔 邪魔')],
            other=[(707749, 708750, 'Hey!'), (708959, 710085, 'Make yourself scarce.')])], ['ヘイ！　邪魔 邪魔'])

    def test_sounds_are_kept_without_a_translation_to_tell(self):
        self.assertEqual(len(self.shown([(0, 1000, 'ハア… ハアッ！'), (1000, 2000, 'うっ ううっ！')])), 2)
        self.assertEqual(self.read['kept'], [])  # nothing was decided of them

    def test_sounds_are_kept_when_the_translation_does_not_line_up(self):
        # Subtitles for another release: the translation covers too little of the source to say what it leaves out.
        self.assertEqual(len(self.shown([(0, 1000, 'ハア… ハアッ！'), (5000, 60000, '研究所の中央コンピュータ用')],
                                        other=[(70000, 80000, 'Elsewhere.')])), 2)
        self.assertEqual(self.read['kept'], [{'t0': 0, 't1': 1000, 'text': 'ハア… ハアッ！', 'by': 'not lined up',
                                              'share': 0.0, 'limit': {'share': ingest.LINED_UP}}])

    # A line of sounds that is kept is noted with the translation line that is its own, and by which condition.

    def test_a_sound_kept_under_a_translation_the_words_cover_less_than_half_of_is_noted_with_that_share(self):
        # "- Let's do it! / - Huh?" (19:49.689 to 19:51.566): the words' line ends 0.751 s into its 1.877 s
        self.shown([(1187896, 1190440, '（草薙）\\Nトグサ 分かった？　行くわよ'), (1190690, 1191900, '（トグサ）はあ？')],
                   other=[(1187937, 1189439, 'Togusa, did you get that?'), (1189689, 1191566, "- Let's do it!\\N- Huh?")])
        self.assertEqual(self.read['kept'], [{
            't0': 1190690, 't1': 1191900, 'text': 'はあ？', 'by': 'uncovered', 'share': 0.4,
            'limit': {'share': ingest.OWN_SHARE},
            'tr': {'t0': 1189689, 't1': 1191566, 'text': "- Let's do it!\n- Huh?"}}])
        self.assertEqual(self.read['dropped'], [])

    def test_a_sound_kept_with_a_translation_timed_to_it_is_noted_with_the_limits_it_met(self):
        # "Sheesh!" starts 42 ms after あ～あ！ and ends with it, all of it over words on screen for two seconds by then
        self.shown([(600726, 601726, '{\\an8}（バトー）さあ？\\N研究所の中央コンピュータ用\\N暗号鍵の管理者が…'),
                    (601727, 603895, '研究所の中央コンピュータ用\\N暗号鍵の管理者が…'), (602811, 603895, '{\\an8}あ～あ！')],
                   other=[(600851, 602019, 'Hell if I know.'), (602853, 603895, 'Sheesh!')])
        self.assertEqual(self.read['kept'], [{
            't0': 602811, 't1': 603895, 'text': 'あ～あ！', 'by': 'timed', 'share': 1.0,
            'limit': {'timed_ms': ingest.TIMED_MS, 'under_way_ms': ingest.UNDER_WAY_MS},
            'tr': {'t0': 602853, 't1': 603895, 'text': 'Sheesh!'}}])

    def test_a_sound_taken_out_is_not_among_those_kept(self):
        self.shown([(707540, 708670, 'うんっ… あっ…'), (707750, 709840, 'ヘイ！　邪魔 邪魔')],
                   other=[(707749, 708750, 'Hey!'), (708959, 710085, 'Make yourself scarce.')])
        self.assertEqual((self.read['kept'], [d['why'] for d in self.read['dropped']]), ([], ['sounds']))

    def test_what_is_kept_is_worked_out_only_while_a_recording_is_open_and_changes_nothing_read(self):
        from unittest.mock import patch
        events = [(1187896, 1190440, '（草薙）\\Nトグサ 分かった？　行くわよ'), (1190690, 1191900, '（トグサ）はあ？'),
                  (1195000, 1196000, 'うっ')]
        other = [(1187937, 1189439, 'Togusa, did you get that?'), (1189689, 1191566, "- Let's do it!\\N- Huh?")]
        asked, real = [], ingest.sounds_alone

        def sounds_alone(subs, lang, other, kept=None):
            asked.append(kept is not None)
            return real(subs, lang, other, kept)

        with patch.object(ingest, 'sounds_alone', sounds_alone):
            recorded, _ = self.convert(events, other=other)
            temp = tempfile.TemporaryDirectory()
            self.addCleanup(temp.cleanup)
            plain = Path(temp.name)
            write(plain / 'native.srt', events)
            write(plain / 'tr.subs', other)
            ingest.as_srt(plain / 'native.srt', plain / 'src.srt', lang=LANG, other=plain / 'tr.subs')
        self.assertEqual(asked, [True, False])
        self.assertEqual((plain / 'src.srt').read_bytes(), (recorded / 'src.srt').read_bytes())
        self.assertFalse((plain / 'trace.jsonl').exists())


class GivenReadingsTest(unittest.TestCase):
    """A reading the file gives, 漢字(かな), isn't shown, and is still how the word is said: what the aligner matches
    and the word's reading aid. Lines of the Japanese SDH tracks of Ghost in the Shell S01E01 and E02 and of
    Chainsmoker Cat E01."""

    # (the line as the file has it, [what each reading reads], the words that take one: surface -> (aid, as matched))
    LINES = [
        # "that chief is a sharp one": 者 is read もん here, not もの or しゃ
        ('（バトー）あの部長は切れ者(もん)だ', ['者'], {'切れ者だ': ('きれもんだ', '切れもんだ')}),
        # "a modified Sagawa Heavy Industries type 2033": said digit by digit, に まる さん さん
        ('改造した佐川(さがわ)重工の2033(にまるさんさん)式だ', ['佐川', '2033'],
         {'佐川': ('さがわ', 'さがわ'), '2033': ('にまるさんさん', 'にまるさんさん')}),
        # "what ghost controller": 洗脳装置 "brainwashing device" is said ゴーストコントローラー, one word
        ('ふざけやがって\\N何が洗脳装置(ゴーストコントローラー)…', ['洗脳装置'],
         {'洗脳装置…': ('ごーすとこんとろーらー', 'ゴーストコントローラー')}),
        # "I like the 2007": said "twenty-oh-seven"
        ('俺は 2007(トゥエンティオーセブン)が好き', ['2007'], {'2007': ('とぅえんてぃおーせぶん', 'トゥエンティオーセブン')}),
        # "a three-and-a-half inch": the whole mixed number
        ('３ １/２(スリーアンドハーフ)インチ', ['３ １/２'], {'３１/２': ('すりーあんどはーふ', 'スリーアンドハーフ')}),
        # "to line four", "it's the early HA-3": the digit alone, as "four" and "three"
        ('（オペレーター）少佐 ライン４(フォー)に', ['４'], {'４': ('ふぉー', 'フォー')}),
        ('初期型のＨＡ-３(スリー)だ', ['３'], {'３だ': ('すりーだ', 'スリーだ')}),
        # "isn't that little Imo": 妹 "little sister" is the name いも here; "be our girl": 娘 said こ
        ('（カンサイねこ）お～\\N妹(いも)ちゃんやないの', ['妹'], {'妹ちゃん': ('いもちゃん', 'いもちゃん')}),
        ('ウチの娘(こ)になりなさい', ['娘'], {'娘': ('こ', 'こ')}),
        # "that hurts!": 痛え is いてえ
        ('（清掃局員）痛(いて)え！', ['痛'], {'痛え！': ('いてえ', 'いてえ')}),
        # a speaker's name read in the label goes with the label
        ('（伊東(いとう)）政府が', [], {}),
    ]

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)

    def read(self, lines):
        write(self.dir / 'native.srt', [(i * 3000, i * 3000 + 2000, t) for i, t in enumerate(lines)])
        ingest.as_srt(self.dir / 'native.srt', self.dir / 'src.srt', lang=LANG)  # no recording open, as in a job
        cues = load_cues(self.dir / 'src.srt', LANG.clean)
        return cues, ingest.source_words(self.dir / 'src.srt', LANG, cues)  # as alignment reads them

    def test_what_each_reading_reads(self):
        for line, bases, _ in self.LINES:
            with self.subTest(line):
                self.assertEqual([base for _, base, _ in ja.given(line.replace('\\N', '\n'))], bases)

    def test_the_word_is_said_and_read_as_the_file_says(self):
        cues, words = self.read([line for line, _, _ in self.LINES])
        for (line, _, want), cue, ws in zip(self.LINES, cues, words):
            with self.subTest(line):
                self.assertNotIn('(', cue.raw)
                self.assertEqual({w.surface: (w.above, w.said) for w in ws if w.said}, want)
                spaceless = lambda s: ''.join(s.split())
                self.assertEqual(spaceless(''.join(w.surface for w in ws)), spaceless(cue.text))

    def test_the_aligner_matches_what_is_said(self):
        from learnsubs.ctc.streams import written
        vocab = {c: i for i, c in enumerate('_切れ者もんだ')}
        _, [words] = self.read(['切れ者(もん)だ'])
        self.assertEqual(written.targets_ja(words, vocab, 0).ids, [[1, 2, 4, 5, 6]])
        self.assertEqual(written.targets_ja(LANG.tokenize('切れ者だ'), vocab, 0).ids, [[1, 2, 3, 6]])

    def test_the_layer_has_the_shown_line_and_the_reading(self):
        from learnsubs import layers
        cues, words = self.read(['あの部長は切れ者(もん)だ', '何が洗脳装置(ゴーストコントローラー)…'])
        aligned = {'cues': [{'start': c.start / 1000, 'end': c.end / 1000, 'offset': 0.0, 'text': c.text,
                             'words': [{'surface': w.surface, 'core': w.core, 'above': w.above, 'below': w.below,
                                        'start': c.start / 1000, 'end': c.end / 1000} for w in ws]}
                            for c, ws in zip(cues, words)]}
        layer = layers.source_layer(self.dir, LANG, aligned)
        self.assertEqual(layer['texts'], ['あの部長は切れ者だ', '何が洗脳装置…'])
        read = {rebuild(layer['texts'][w['cue']], w['runs']): w['read'][0] for w in layer['words']}
        self.assertEqual((read['切れ者だ'], read['洗脳装置…']), ('きれもんだ', 'ごーすとこんとろーらー'))
        self.assertFalse([w for w in layer['words'] if 'core' in w])

    def test_a_reading_whose_word_is_not_in_the_line_changes_nothing(self):
        words, used = ja.said(ja.tokenize('あの部長は切れ者だ'), [[5, '蓑', 'みの']])
        self.assertEqual(([w.surface for w in words], used), (['あの', '部長', 'は', '切れ者だ'], []))

    def test_a_file_without_readings_leaves_none(self):
        self.read(['切れ者(もん)だ'])
        self.assertTrue(ingest.given_readings(self.dir / 'src.srt'))
        self.read(['切れ者だ'])
        self.assertEqual(ingest.given_readings(self.dir / 'src.srt'), {})


class NoiseTest(unittest.TestCase):
    """ja.noise: a cleaned line is only sounds a voice makes, no words."""

    def test_sounds(self):
        for line in ['ハア… ハアッ！', 'うっ ううっ！', 'うん？', 'ぴぎゅわああ！', 'はわわ…', 'ほわわ！', 'フン…', 'くっ…',
                     'うっ！　うっ… ぐっ…', 'うっ… うぐっ…', 'ハアハアハア…　ううっ！　うっ…', 'がはっ…',
                     'ああっ！　ハアッ…', 'アハッ…', 'うわーっ！', 'あ～あ！', 'フフフフッ…', 'ヘッ…', 'えっ？', 'ああ']:
            with self.subTest(line):
                self.assertTrue(ja.noise(line))

    def test_words(self):
        for line in ['うわ～っ！　宇宙が降ってくる！', '少佐', 'はい！', 'いいえ', 'おい！', 'よし！', 'さあ？', 'あいよ',
                     'いえっさ！', 'ゲロゲロ', 'うん かまわんよ', 'ありがとう！', 'そうか', 'やめろおお！', 'いい',
                     'トグサ！', 'ない？　フフフフッ…', '2033', '', '…']:
            with self.subTest(line):
                self.assertFalse(ja.noise(line))


if __name__ == '__main__':
    unittest.main()
