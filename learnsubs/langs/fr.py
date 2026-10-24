"""French."""
from . import spaced

LANG = spaced.make("fr", "fre", quote=("«", "»"),
                   hallucinations=r"sous-titr|merci d'avoir regardé|abonnez-vous")
