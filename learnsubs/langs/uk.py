"""Ukrainian. Stress marks for learners come from readings.py."""
from . import Aids, spaced

LANG = spaced.make("uk", "Ukrainian", "ukr", uroman="ukr", quote=("«", "»"),
                   hallucinations=r"субтитр|дякую за перегляд|підписуйтесь",
                   aids=Aids(form="a combining acute accent (U+0301) on the stressed vowel, as in Ukrainian textbooks "
                                  "(one-syllable words get none)"))
