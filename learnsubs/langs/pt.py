"""Portuguese."""
from . import spaced

LANG = spaced.make("pt", "por", quote=("“", "”"),
                   hallucinations=r"legendas? (por|pela)|obrigad[oa] por assistir|inscreva-se")
