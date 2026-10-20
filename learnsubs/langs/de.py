"""German."""
from . import spaced

LANG = spaced.make("de", "German", "ger", quote=("„", "“"),
                   hallucinations=r"untertitel (von|im auftrag)|danke fürs zuschauen|abonniert")
