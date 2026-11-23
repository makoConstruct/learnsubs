"""Cut sections out of the movie: a small h264 preview clip, the spoken-language audio, and the raw subtitle tracks.

"src" is the spoken language (sections.json "lang" of the source), "tr" its translation (sections.json "tr_subs" or "tr_sub_stream", in any language). "en_audio_stream" is an English dub.
"""
import json
import subprocess
import sys
from pathlib import Path

import pysubs2

from . import langs

WORK = Path("work")


def load_config(path="sections.json"):
    return json.loads(Path(path).read_text())


def sh(*args):
    subprocess.run(args, check=True)


def source(cfg, sec):
    return cfg["sources"][sec["source"]]


def section_lang(cfg, name):
    """The spoken language of a section, by section name."""
    sec = next(s for s in cfg["sections"] if s["name"] == name)
    return langs.get(source(cfg, sec)["lang"])


def sub_file(film, side):
    """The full subtitle track of one side: an external file ("<side>_subs"), or one dumped from the movie."""
    if film.get(f"{side}_subs"):
        return Path(film[f"{side}_subs"])
    if film.get(f"{side}_sub_stream") is None:
        return None
    # ASS only when filtering by style: it keeps styles but rounds times to centiseconds.
    ext = "ass" if film.get(f"{side}_styles") else "srt"
    return WORK / "subs" / f"{Path(film['movie']).stem}.{side}.{ext}"


def extract_subs(film):
    """Dump the movie's full subtitle tracks once."""
    for side in ("src", "tr"):
        stream, out = film.get(f"{side}_sub_stream"), sub_file(film, side)
        if stream is not None and not out.exists():
            out.parent.mkdir(parents=True, exist_ok=True)
            sh("ffmpeg", "-v", "error", "-y", "-i", film["movie"], "-map", f"0:{stream}", str(out))


def cut_subs(path, start, end, out, styles=None):
    """Subtitle events overlapping [start, end), shifted so the section starts at 0.

    `styles` keeps only those ASS styles, dropping signs and karaoke from fansub tracks."""
    subs = pysubs2.load(str(path))
    subs.events = [e for e in subs if e.end > start * 1000 and e.start < end * 1000
                   and not e.is_comment and (styles is None or e.style in styles)]
    subs.shift(ms=-int(start * 1000))
    subs.save(str(out))


def extract_section(cfg, sec, video=True, local=False):
    """Cuts a section out of its film into WORK/<name>; with no subtitles in the spoken language, transcribes it.
    local: a transcript whose words the aligner times is aligned on this machine's CPU (transcribe.runner_aligner)."""
    d = WORK / sec["name"]
    d.mkdir(parents=True, exist_ok=True)
    film = source(cfg, sec)
    lang = langs.get(film["lang"])
    movie, s, e = film["movie"], sec["start"], sec["end"]
    dur = e - s
    for side in ("src", "tr"):
        if path := sub_file(film, side):
            cut_subs(path, s, e, d / f"{side}.srt", film.get(f"{side}_styles"))
    # Spoken-language audio: stereo 44.1k for the vocal separator, mono 16k for alignment fallback.
    if not (d / "src_full.wav").exists():
        sh("ffmpeg", "-v", "error", "-y", "-ss", str(s), "-t", str(dur), "-i", movie,
           "-map", f"0:{film['src_audio_stream']}", "-ac", "2", "-ar", "44100", str(d / "src_full.wav"))
    if video and not (d / "clip.mkv").exists():
        # Re-encode (accurate cuts) at 720p; keep the original audio first/default, and the English dub if any.
        dub = film.get("en_audio_stream")
        sh("ffmpeg", "-v", "error", "-y", "-ss", str(s), "-t", str(dur), "-i", movie,
           "-map", "0:0", "-map", f"0:{film['src_audio_stream']}", *(["-map", f"0:{dub}"] if dub is not None else []),
           "-vf", "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
           "-c:a", "aac", "-b:a", "160k",
           "-metadata:s:a:0", f"language={lang.iso3}", "-disposition:a:0", "default",
           *(["-metadata:s:a:1", "language=eng", "-disposition:a:1", "0"] if dub is not None else []),
           str(d / "clip.mkv"))
    if not (d / "src.srt").exists():
        from .transcribe import runner_aligner, transcript_srt  # no subtitles in the spoken language: a transcript
        transcript_srt(d, lang, film.get("whisper_prompt"), aligner=runner_aligner(lang, local))


def main():
    cfg = load_config()
    WORK.mkdir(exist_ok=True)
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("extracting", sec["name"], flush=True)
            extract_subs(source(cfg, sec))
            extract_section(cfg, sec, local="--local" in sys.argv)


if __name__ == "__main__":
    main()
