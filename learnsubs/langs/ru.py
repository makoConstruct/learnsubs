"""Russian. Stress marks for learners come from readings.py."""
from . import Aids, spaced

LANG = spaced.make("ru", "Russian", "rus", uroman="rus", quote=("«", "»"),
                   hallucinations=r"субтитр|продолжение следует|спасибо за просмотр|подписывайтесь",
                   aids=Aids(form="a combining acute accent (U+0301) on the stressed vowel, as in Russian textbooks (ё "
                                  "needs none; one-syllable words get none)"))
