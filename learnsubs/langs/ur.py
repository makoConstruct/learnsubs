"""Urdu: written without short vowels. readings.py gives learners Roman Urdu.
MAI writes some Arabic letter forms (ي ك ه): they become the Urdu ones (ی ک ہ)."""
from dataclasses import replace

from . import Aids, spaced

_URDU = str.maketrans({"ي": "ی", "ك": "ک", "ى": "ی"})

LANG = spaced.make("ur", "Urdu", "urd", uroman="urd", num=None, rtl=True,
                   hallucinations=r"سبسکرائب|دیکھنے کا شکریہ",
                   aids=Aids(roman="the word in Roman Urdu as Urdu speakers type it, as pronounced (\"nahin\", "
                                   "\"kya\", \"hai\", \"aap\")"))
LANG = replace(LANG, clean=lambda text: spaced.clean(text.translate(_URDU)))
