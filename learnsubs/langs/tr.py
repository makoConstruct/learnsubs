"""Turkish. Dotless ı is romanised as i (it was dropped once: \"Anlamıyorum\" -> anlamyorum)."""
from . import spaced

LANG = spaced.make("tr", "Turkish", "tur",
                   hallucinations=r"altyaz[ıi]|izlediğiniz için teşekkür|abone ol")
