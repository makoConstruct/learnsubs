"""Spanish."""
from . import spaced

LANG = spaced.make("es", "Spanish", "spa", quote=("«", "»"),
                   hallucinations=r"subt[ií]tulos (por|realizados)|gracias por ver|suscr[ií]bete")
