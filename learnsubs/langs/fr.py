"""French."""
import re

from . import Lang, spaced

LANG = Lang(
    code="fr", name="French", iso3="fre", quote=("«", "»"), joiner=" ", cue_sep=" ", word_gap=" ",
    cased=True, clean=spaced.clean, tokenize=lambda text: spaced.tokenize(text, "fr"),
    compare_key=lambda s: spaced.romanize(s, "fr"),
    hallucinations=re.compile(r"sous-titr|amara\.org|merci d'avoir regardé|abonnez-vous", re.I),
)
