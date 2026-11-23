"""Builds langs/han_scripts.json, the characters only one of Chinese's two scripts writes, which langs.wrong_script
tells a gloss in the wrong one by, from OpenCC's character tables (Apache 2.0, ATTRIBUTIONS.md):

    uv run python -m learnsubs.han_scripts path/to/OpenCC/data/dictionary

The tables are the text files in a release of OpenCC's source (data/dictionary), of the version uv.lock pins for
langs/zh.py's converter. The package installs its dictionaries compiled, not as text, so the path is always given.
Most characters are written alike in both scripts (你, 不, 是), and many simplified ones stand for a traditional one
that is also written as it is (干 for 幹 and 乾, 台 for 臺, 只 for 隻; 着, 真 and 才 are standard in both), so a
character is counted as simplified only when OpenCC's simplified-to-traditional table always changes it and no table
gives it as traditional, Taiwan's or Hong Kong's forms (温, 户) included; and as traditional only when the
traditional-to-simplified table always changes it and none gives it as simplified (們, 這, 說, 裡, and older forms such
as 眞 and 爲)."""
import json
import sys
from pathlib import Path

OUT = Path(__file__).parent / "langs" / "han_scripts.json"


def tables(where: Path) -> dict[str, dict[str, list[str]]]:
    """OpenCC's character tables in `where`, by file name: {character: what it converts to, the first usual}."""
    out = {}
    for name in ("STCharacters", "TSCharacters", "TWVariants", "HKVariants"):
        rows = (where / f"{name}.txt").read_text(encoding="utf-8").splitlines()
        out[name] = {k: v.split() for k, v in (row.split("\t") for row in rows if row.strip() and not row.startswith("#"))}
    return out


def build(where: Path) -> dict:
    t = tables(where)
    st, ts = t["STCharacters"], t["TSCharacters"]
    as_traditional = {c for v in st.values() for c in v}
    as_simplified = {c for v in ts.values() for c in v}
    regional = {c for name in ("TWVariants", "HKVariants") for k, v in t[name].items() for c in (k, *v)}
    hans = {c for c, v in st.items() if len(c) == 1 and c not in v and c not in ts and c not in as_traditional
            and c not in regional}
    hant = {c for c, v in ts.items() if len(c) == 1 and c not in v and c not in st and c not in as_simplified}
    return {"source": "OpenCC's STCharacters, TSCharacters, TWVariants and HKVariants, https://github.com/BYVoid/OpenCC, "
                      "as opencc-python-reimplemented ships them",
            "licence": "Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0",
            "made": "learnsubs/han_scripts.py",
            "only": {"Hans": "".join(sorted(hans)), "Hant": "".join(sorted(hant))}}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python -m learnsubs.han_scripts path/to/OpenCC/data/dictionary")
    data = build(Path(sys.argv[1]))
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=0) + "\n")
    print(f"{len(data['only']['Hans'])} simplified and {len(data['only']['Hant'])} traditional characters to {OUT}")
