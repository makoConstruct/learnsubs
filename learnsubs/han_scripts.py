"""Builds langs/han_scripts.json, the characters only one of Chinese's two scripts writes, which langs.wrong_script
tells a gloss in the wrong one by and langs/han.script_of a text's script, and the simplified characters that stand for
more than one traditional one as Taiwan writes them (langs/han.MANY), from OpenCC's character tables (Apache 2.0, ATTRIBUTIONS.md):

    uv run python -m learnsubs.han_scripts path/to/OpenCC/data/dictionary

The tables are the text files in a release of OpenCC's source (data/dictionary), of the version uv.lock pins for
langs/zh.py's converter. The package installs its dictionaries compiled, not as text, so the path is always given.
Most characters are written alike in both scripts (你, 不, 是), and many simplified ones stand for a traditional one
that is also written as it is (干 for 幹 and 乾, 台 for 臺, 只 for 隻; 着, 真 and 才 are standard in both), so a
character is counted as simplified only when OpenCC's simplified-to-traditional table always changes it and no table
gives it as traditional, Taiwan's or Hong Kong's forms (温, 户) included; and as traditional only when the
traditional-to-simplified table always changes it and none gives it as simplified (們, 這, 說, 裡, and older forms such
as 眞 and 爲). Six characters normal in Hong Kong's traditional writing that the tables count as simplified only
count for neither (NEITHER)."""
import json
import sys
from pathlib import Path

OUT = Path(__file__).parent / "langs" / "han_scripts.json"
# Normal in Hong Kong's traditional writing, though the tables give them only as simplified: Cantonese writes 晒
# "completely" (食晒 "ate it all", not 曬 "to dry"), 吓 "a bit" (試吓 "have a try", not 嚇 "to scare") and 响 "at"
# (not 響 "to sound"), 糍 is the 糍 of 糯米糍 ("rice ball", not 餈), and 恒 and 咤 are Hong Kong's forms. Counted as
# simplified they would pull a traditional Cantonese text towards simplified (langs/han.script_of), so they count for
# neither script.
NEITHER = "晒吓响糍恒咤"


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
            and c not in regional} - set(NEITHER)
    hant = {c for c, v in ts.items() if len(c) == 1 and c not in v and c not in st and c not in as_simplified} - set(NEITHER)
    return {"source": "OpenCC's STCharacters, TSCharacters, TWVariants and HKVariants, https://github.com/BYVoid/OpenCC, "
                      "release 1.4.2 (data/dictionary)",
            "licence": "Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0",
            "made": "learnsubs/han_scripts.py",
            "only": {"Hans": "".join(sorted(hans)), "Hant": "".join(sorted(hant))},
            "many": many(st, t["TWVariants"])}


def many(st: dict[str, list[str]], tw: dict[str, list[str]]) -> dict[str, str]:
    """Each simplified character with more than one traditional form as Taiwan writes it, to those forms in
    STCharacters' order: the forms s2tw (langs/han.to_hant) can write, so the ones a model may choose among. A form
    with a Taiwan variant is that variant (麪 is 麵 "noodles", 喫 is 吃 "eat"), so 面 has 面 and 麵, and 吃, whose
    forms 喫 and 吃 are both 吃 in Taiwan, has one and is left out."""
    out = {}
    for c, forms in st.items():
        taiwan = list(dict.fromkeys(tw[f][0] if f in tw else f for f in forms))
        if len(c) == 1 and len(taiwan) > 1:
            out[c] = "".join(taiwan)
    return out


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python -m learnsubs.han_scripts path/to/OpenCC/data/dictionary")
    data = build(Path(sys.argv[1]))
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=0) + "\n")
    print(f"{len(data['only']['Hans'])} simplified and {len(data['only']['Hant'])} traditional characters, and "
          f"{len(data['many'])} with more than one traditional form, to {OUT}")
