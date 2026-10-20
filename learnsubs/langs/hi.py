"""Hindi. num2words can't spell Hindi numbers; the romanisation for learners comes from readings.py."""
from . import Aids, spaced

LANG = spaced.make("hi", "Hindi", "hin", uroman="hin", num=None,
                   hallucinations=r"सब्सक्राइब|देखने के लिए धन्यवाद",
                   aids=Aids(roman="the word in the everyday romanisation Hindi speakers type (Hinglish: \"nahin\", "
                                   "\"kya\", \"hai\"), as pronounced, with the inherent vowel dropped where it is silent"))
