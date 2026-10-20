"""Hebrew: written without vowels, which readings.py writes in (niqqud) for learners."""
from . import Aids, spaced

LANG = spaced.make("he", "Hebrew", "heb", uroman="heb", rtl=True,
                   hallucinations=r"תודה שצפיתם|כתוביות",
                   aids=Aids(form="full niqqud (vowel points, and dagesh and shin/sin dots) as the word is pronounced in "
                                  "modern Israeli Hebrew",
                             roman="a simple learner transliteration of how the word is pronounced in modern Israeli "
                                   "Hebrew, Latin letters only (\"shalom\", \"ma nishma\")"))
