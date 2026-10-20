"""Korean. A word is an eojeol (between spaces). Romanisation for learners: uroman's, close to Revised Romanization."""
from . import spaced

LANG = spaced.make("ko", "Korean", "kor", uroman="kor", quote=("“", "”"), romaji=True,
                   hallucinations=r"시청해 ?주셔서 감사|구독과 좋아요|MBC 뉴스")
