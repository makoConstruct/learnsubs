"""Persian (Farsi): written without short vowels, which readings.py writes in for learners.
Transcribed by Scribe v2, which was clearly better than MAI on Persian film dialogue."""
from . import Aids, spaced

LANG = spaced.make("fa", "Persian", "per", uroman="fas", quote=("«", "»"), rtl=True,
                   transcriber="elevenlabs/scribe-v2",
                   hallucinations=r"زیرنویس|ممنون که تماشا کردید|سابسکرایب",
                   aids=Aids(form="its short vowels (zabar, zir, pish), sukun and tashdid, and the ezafe as a kasra where it "
                                  "is spoken",
                             roman="a simple learner transliteration (Finglish) of how the word is pronounced in "
                                   "colloquial Tehran Persian, Latin letters only, ezafe as -e"))
