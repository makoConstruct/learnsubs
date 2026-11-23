"""A local film's tracks, the site's choice among them, and what a job would be given from it.

probe reads the tracks with ffprobe in the shape the site's TrackChoice takes; texts reads the text subtitle tracks'
text, as the Get page reads a file's tracks before it chooses; choose runs the Get page's own rules (chooseTracks,
web/src/lib/render/track-choice.ts, with those texts) through web/scripts/choose-tracks.ts; extract writes the chosen
audio as the browser uploads it (24 kbps mono Opus), the 16 kHz mono WAV the job makes of that, and the chosen subtitle
tracks in their own format, cut to a clip if one is given."""
import json
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path

WEB = Path(__file__).resolve().parents[2] / "web"
TEXT_CODECS = {"subrip", "ass", "ssa", "webvtt", "mov_text"}
# The format a text codec is copied out in, and how: mov_text has no file of its own, so it becomes SRT.
SUBS_OUT = {"subrip": ("srt", "copy"), "ass": ("ass", "copy"), "ssa": ("ass", "copy"), "webvtt": ("webvtt", "copy"),
            "mov_text": ("srt", "srt")}


def probe(film: Path) -> dict:
    """The film's length and its audio and subtitle tracks, each numbered from 0 among its kind (ffmpeg's 0:a:N and
    0:s:N), as the site's TrackChoice has them; `supported` is whether it's a text codec the job can read, and an audio
    track's `start_ms` is where it starts after the film's start (as ffprobe has it: older builds count an encoder's
    priming, up to a frame earlier)."""
    info = json.loads(subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format",
                                      str(film)], capture_output=True, check=True).stdout)
    start = float(info["format"].get("start_time", 0))
    tracks = {"duration_ms": round(float(info["format"].get("duration", 0)) * 1000), "audio": [], "text": []}
    for s in info["streams"]:
        kind = {"audio": "audio", "subtitle": "text"}.get(s["codec_type"])
        if not kind:
            continue
        tags = {k.lower(): v for k, v in s.get("tags", {}).items()}
        flag = s.get("disposition", {})
        track = {"number": len(tracks[kind]), "language": tags.get("language", ""), "name": tags.get("title", ""),
                 "isDefault": bool(flag.get("default"))}
        if kind == "audio":
            track["original"] = bool(flag.get("original"))
            track["start_ms"] = round((float(s.get("start_time", start)) - start) * 1000)
        else:
            track["isForced"] = bool(flag.get("forced"))
        track |= {"commentary": bool(flag.get("comment")),
                  "description": bool(flag.get("visual_impaired") or flag.get("descriptions")),
                  "codec": s.get("codec_name", "")}
        if kind == "text":
            track["supported"] = track["codec"] in TEXT_CODECS
        tracks[kind].append(track)
    return tracks


def texts(film: Path, tracks: dict) -> dict[int, str]:
    """The text of each of the film's text subtitle tracks (probe's), by its number, read before the choice as the Get
    page reads them: a Chinese track's text decides whether it is written Chinese or written Cantonese. One ffmpeg pass
    for all of them; if that fails, each alone. An image track, and one that can't be extracted, is left out."""
    wanted = [t for t in tracks["text"] if t["supported"]]
    if not wanted:
        return {}
    with tempfile.TemporaryDirectory(prefix="learnsubs-texts-") as tmp:
        def out(t: dict) -> list:
            fmt, codec = SUBS_OUT[t["codec"]]
            return ["-map", f"0:s:{t['number']}", "-c:s", codec, "-f", fmt, Path(tmp) / str(t["number"])]
        try:
            ffmpeg("-i", film, *(a for t in wanted for a in out(t)))
        except subprocess.CalledProcessError:
            for t in wanted:
                try:
                    ffmpeg("-i", film, *out(t))
                except subprocess.CalledProcessError:
                    (Path(tmp) / str(t["number"])).unlink(missing_ok=True)
        return {t["number"]: path.read_text(encoding="utf-8", errors="replace")
                for t in wanted if (path := Path(tmp) / str(t["number"])).is_file()}


def choose(tracks: dict, *, native: str, learning: str | None, lang: str | None = None,
           originals: list[str] | None = None, stated: list[str] | None = None, made_in: list[str] | None = None,
           texts: dict[int, str] | None = None) -> dict:
    """The site's defaults for these tracks (chooseTracks' TrackDecisions): the spoken language, the audio track and
    both subtitles, each with the rule that decided it and what it looked at. `lang`, if given, is taken as chosen.
    `originals`: the languages the work was made in, when they are known, as the Get page knows them from the work's
    native titles (without them, a film with audio in two languages may be a dub, and its spoken-language subtitles
    aren't chosen); `stated`: the languages Wikidata states it was made in (its originalLanguages), which decide over
    `originals`; `made_in`: its countries of origin by Wikidata id (Q8646 Hong Kong), which choose between a simplified
    and a traditional Chinese track. `texts`: the subtitle tracks' text by number (texts()); without them a track whose
    text would decide its language is chosen by its tag."""
    request = {"audio": tracks["audio"], "text": tracks["text"], "native": native, "learning": learning}
    if lang is not None:
        request["lang"] = lang
    for key, value in (("originals", originals), ("stated", stated), ("madeIn", made_in), ("texts", texts)):
        if value is not None:
            request[key] = value
    run = subprocess.run(["node", "--import", "tsx", "scripts/choose-tracks.ts"], cwd=WEB, input=json.dumps(request),
                         capture_output=True, text=True)
    if run.returncode:
        raise RuntimeError(f"scripts/choose-tracks.ts failed: {run.stderr.strip()}")
    return json.loads(run.stdout)


def extract(film: Path, out: Path, *, audio_track: int, src_subs: int | Path | None, tr_subs: int | Path | None,
            clip: tuple[float, float] | None) -> dict:
    """Write out/audio.opus, out/audio.wav and out/src.subs and out/tr.subs (a track's number among the film's
    subtitles, or a file; none for None). With `clip` (start, end in seconds) everything is cut to it and starts at 0.
    The audio is padded with silence back to the film's start (or the clip's), as the browser's upload is, so it stays
    on the subtitles' timeline; `audio_start_ms` is where the track itself starts after the film's start.
    Returns the paths (None for subtitles not given), the audio's length in ms and `audio_start_ms`."""
    tracks = probe(film)
    check(tracks, audio_track=audio_track, src_subs=src_subs, tr_subs=tr_subs)
    out.mkdir(parents=True, exist_ok=True)
    cut = ["-ss", str(clip[0]), "-t", str(clip[1] - clip[0])] if clip else []
    opus, wav = out / "audio.opus", out / "audio.wav"
    # As the browser encodes it (web/src/lib/extract/audio.ts): 16 kHz mono, silence from 0 to the track's first sample.
    ffmpeg(*cut, "-i", film, "-map", f"0:a:{audio_track}", "-af", "aresample=async=1:first_pts=0", "-ac", "1",
           "-ar", "16000", "-c:a", "libopus", "-b:a", "24k", opus)
    ffmpeg("-i", opus, "-ac", "1", "-ar", "16000", wav)  # as the job makes it from what's uploaded
    with wave.open(str(wav)) as w:
        duration_ms = round(w.getnframes() * 1000 / w.getframerate())
    subs = {}
    for side, given in (("src", src_subs), ("tr", tr_subs)):
        if given is None:
            subs[side] = None
            continue
        path = out / f"{side}.subs"
        if isinstance(given, int):
            fmt, codec = SUBS_OUT[tracks["text"][given]["codec"]]
            ffmpeg("-i", film, "-map", f"0:s:{given}", "-c:s", codec, "-f", fmt, path)
        else:
            shutil.copyfile(given, path)
        if clip:
            cut_subs(path, *clip)
        subs[side] = path
    return {"audio": opus, "src_subs": subs["src"], "tr_subs": subs["tr"], "duration_ms": duration_ms,
            "audio_start_ms": tracks["audio"][audio_track]["start_ms"]}


def check(tracks: dict, *, audio_track: int, src_subs: int | Path | None, tr_subs: int | Path | None) -> None:
    """Raises ValueError naming what extract couldn't take from a film with these tracks (probe's): an audio or subtitle
    track it hasn't, a subtitle track that isn't text the job reads, a subtitle file that isn't there."""
    if not 0 <= audio_track < len(tracks["audio"]):
        raise ValueError(f"no audio track {audio_track}: the film has {len(tracks['audio'])}")
    for given in (src_subs, tr_subs):
        if isinstance(given, int):
            if not 0 <= given < len(tracks["text"]):
                raise ValueError(f"no subtitle track {given}: the film has {len(tracks['text'])}")
            if not tracks["text"][given]["supported"]:
                raise ValueError(f"subtitle track {given} is {tracks['text'][given]['codec'] or 'of no known codec'}, "
                                 f"not text the job can read")
        elif given is not None and not Path(given).is_file():
            raise ValueError(f"no subtitle file {given}")


def cut_subs(path: Path, start: float, end: float):
    """Keep the cues in [start, end) seconds, cut to it and shifted so it starts at 0, in the file's own format."""
    import pysubs2
    subs = pysubs2.load(str(path))
    s, e = round(start * 1000), round(end * 1000)
    subs.events = [ev for ev in subs if ev.end > s and ev.start < e]
    for ev in subs:
        ev.start, ev.end = max(ev.start, s) - s, min(ev.end, e) - s
    subs.save(str(path), format_=subs.format)


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)
