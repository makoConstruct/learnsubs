"""Japanese-only experimental reading evidence; never production policy."""
import re
import unicodedata
from difflib import SequenceMatcher

def reading_key(reading):
    """Kana comparison key, not a new lexical reading or a pronunciation claim.

    Equate conventional long-vowel spellings (こう/こー, けい/けー),
    retaining vowel length and consonants. Acoustic validation is still required.
    """
    from ...langs.ja import kata2hira
    vowels = {c: vowel for vowel, row in (
        ('あ', 'あぁかがさざただなはばぱまやゃらわゎ'),
        ('い', 'いぃきぎしじちぢにひびぴみりゐ'),
        ('う', 'うぅくぐすずつづぬふぶぷむゆゅるゔ'),
        ('え', 'えぇけげせぜてでねへべぺめれゑ'),
        ('お', 'おぉこごそぞとどのほぼぽもよょろを')) for c in row}
    text = re.sub('[^ぁ-ゖー]', '', kata2hira(unicodedata.normalize('NFKC', reading)))
    out = []
    for c in text:
        previous_vowel = vowels.get(out[-1]) if out else None
        if c == 'ー' and previous_vowel:
            c = previous_vowel
        elif (previous_vowel, c) in (('お', 'う'), ('え', 'い')):
            c = previous_vowel
        out.append(c)
    return ''.join(out)


def contextual_readings(words):
    """Read contiguous ASR text in context, retaining its original timestamp owners.

    A morpheme spanning several provider tokens owns all of their boundaries.
    We do not invent character timestamps within a token or across silence/chunks.
    """
    from ...langs.ja import _morphs
    groups = []
    for i, word in enumerate(words):
        if (not groups or word.get('chunk') != words[i-1].get('chunk')
                or word['start'] - words[i-1]['end'] > 1):
            groups.append([])
        groups[-1].append(i)
    readings, owners = [], []
    for ids in groups:
        text = ''.join(words[i]['word'] for i in ids)
        char_owners = [i for i in ids for _ in words[i]['word']]
        position = 0
        # Materialize before kana() reuses the language's shared MeCab tagger.
        for token in list(_morphs(text)):
            start = text.find(token.surface, position)
            if start < 0:
                raise ValueError('Contextual reading could not be mapped to ASR text')
            position = start + len(token.surface)
            reading = token.reading
            if not reading and re.fullmatch('[ぁ-ゖァ-ヶー]+', token.surface):
                reading = token.surface  # unknown kana words already encode a reading
            key = reading_key(reading)
            readings.extend(key)
            owners.extend([tuple(sorted(set(char_owners[start:position])))] * len(key))
    return readings, owners


def prepare_units(data, units):
    provider_words = [{'word': w['text'], 'start': w['interval'][0], 'end': w['interval'][1],
                       'chunk': w['utterance']} for w in data['words']]
    reading, owners = contextual_readings(provider_words)
    for unit in units:
        owned = [(ch, ids) for ch, ids in zip(reading, owners)
                 if any(unit['first'] <= i <= unit['last'] for i in ids)]
        original_reading = ''.join(ch for ch, _ in owned)
        shared = any(i < unit['first'] or i > unit['last'] for _, ids in owned for i in ids)
        unit['asr_reading_crosses_boundary'] = shared
        if shared and re.fullmatch(r'[ぁ-ゖァ-ヶー\s、。！？!?…・「」『』（）()]+', unit['original_text']):
            # Kana already encodes a reading. Do not borrow an adjacent word's
            # syllables merely because MeCab grouped both into one morpheme.
            original_reading = reading_key(unit['original_text'])
        target = reading_key(unit['reading'] or '')
        similarity = SequenceMatcher(None, original_reading, target, autojunk=False).ratio() if original_reading and target else None
        unit['asr_reading_agreement'] = similarity
        if unit['certainty'] == 'uncertain':
            unit['refinement_blocked'] = 'uncertain_reading'
        elif not target:
            unit['refinement_blocked'] = 'missing_reading'
        elif similarity is not None and similarity < .75:
            unit['refinement_blocked'] = 'reading_disagrees_with_asr'
        if unit.get('refinement_blocked') and unit['text'] != unit['original_text']:
            unit['declined_text'] = unit['text']
            unit['declined_reading'] = unit['reading']
            unit['text'] = unit['original_text']
            # The agreement key normalizes vowels and may span expression edges.
            # It is not a validated lexical reading suitable for furigana.
            unit['reading'] = None


def valid_reading(reading):
    return re.fullmatch('[ぁ-ゖァ-ヶー 　]+', reading) is not None


def alignment_word(unit):
    from ...text import Word
    from ...langs.ja import _romaji
    return Word(unit['text'], unit['text'], unit['reading'], _romaji(unit['reading']), 'context-expression',
                written=unicodedata.normalize('NFKC', unit['text']))
