"""Swahili. num2words has no Swahili: spaced.swahili_number spells its numbers."""
from . import spaced

LANG = spaced.make("sw", "swa", num="sw", hallucinations=r"asante kwa kutazama")
