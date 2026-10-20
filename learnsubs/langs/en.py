"""English."""
from . import spaced

LANG = spaced.make("en", "English", "eng", quote=("“", "”"),
                   hallucinations=r"subtitles by|thanks? (you )?for watching|please subscribe|like and subscribe")
