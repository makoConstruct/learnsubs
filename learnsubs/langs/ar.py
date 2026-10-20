"""Arabic: written without most vowels, which readings.py writes in for learners."""
from . import Aids, spaced

LANG = spaced.make("ar", "Arabic", "ara", uroman="ara", quote=("«", "»"), rtl=True,
                   hallucinations=r"نانسي قنقر|اشتركوا في القناة|شكرا للمشاهدة",
                   aids=Aids(form="full harakat (fatha, kasra, damma, sukun, shadda, tanwin) as the word is pronounced here, "
                                  "in the speaker's dialect where it is dialect",
                             roman="a simple learner transliteration of how the word is pronounced, Latin letters only "
                                   "(\"kayfa\", \"marhaban\", \"ana\")"))
