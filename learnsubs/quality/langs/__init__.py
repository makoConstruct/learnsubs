"""Experimental enrichment capabilities; production languages stay independent."""
def adapter(code):
    if code == 'ja':
        from . import ja
        return ja
    return None


def alignment_word(code, unit):
    """Use existing production language targets; enrichment is a separate capability."""
    specific = adapter(code)
    if specific:
        return specific.alignment_word(unit)
    from ...langs import get
    from ...text import Word
    try:
        language = get(code)
    except ValueError:
        return None
    tokens = language.tokenize(unit['original_text'])
    if not tokens or any(not t.roman for t in tokens):
        return None
    return Word(unit['original_text'], unit['original_text'], '',
                ''.join(t.roman for t in tokens), 'asr-expression', written=''.join(t.written for t in tokens))
