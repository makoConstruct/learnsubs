"""Portuguese."""
from . import spaced

LANG = spaced.make("pt", "Portuguese", "por", quote=("“", "”"),
                   hallucinations=r"legendas? (por|pela)|obrigad[oa] por assistir|inscreva-se")
