"""`python -m learnsubs.langs` prints the table of spoken languages that docs/language-support.md holds ("Per language"),
from the records in languages.json: what each language uses and what was checked for it. A test holds the doc to it."""
from . import MAI, REGISTRY, SPOKEN, UNSPACED

COLUMNS = ("language", "transcriber", "aligner", "aligner reads", "numbers", "aid above", "aid below",
           "transcription checked on", "alignment", "influence", "aids")
BY = {"module": "by its module", "aligner": "the aligner's", "llm": "by an LLM", "library": "by a library"}


def _aid(aid: dict | None) -> str:
    if not aid:
        return "–"
    how = f"{aid['draw']}, " if "draw" in aid else ""
    return f"{aid['id']} ({how}{BY[aid['by']]})"


def row(code: str) -> tuple[str, ...]:
    entry = REGISTRY[code]
    spoken, own = entry["spoken"], code in UNSPACED  # own: not split by spaces, so langs/<code>.py reads it
    aids, checked = spoken.get("aids", {}), spoken["checked"]
    reads = f"`langs/{code}.py`" if own else f"uroman ({spoken['uroman']})" if "uroman" in spoken else "its spelling, accents removed"
    numbers = f"`langs/{code}.py`" if own else {"num2words": "num2words", "own": "our speller", None: "left to the aligner"}[spoken.get("numbers")]
    return (f"{entry['name']} (`{code}`)", spoken.get("transcriber", MAI), spoken.get("align", "mms"), reads, numbers,
            _aid(aids.get("above")), _aid(aids.get("below")), checked["transcribe"], checked["align"],
            checked["influence"], checked.get("aids", "–"))


def table() -> str:
    """The Markdown table, a row for each spoken language in the order the site lists them."""
    rows = [COLUMNS, ("---",) * len(COLUMNS), *map(row, SPOKEN)]
    return "\n".join("| " + " | ".join(r) + " |" for r in rows)


if __name__ == "__main__":
    print(table())
