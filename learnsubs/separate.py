"""Isolate dialogue from music/SFX with the best-SDR vocal model available in audio-separator."""
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import torchaudio
from audio_separator.separator import Separator

from .extract import WORK, load_config

MODEL = "vocals_mel_band_roformer.ckpt"  # Kim MelBand RoFormer, vocals SDR 12.6


def separate(sec_dir: Path):
    out = sec_dir / "vocals.wav"
    if out.exists():
        return out
    sep = Separator(output_dir=str(sec_dir), model_file_dir=str(WORK / "models"),
                    output_single_stem="vocals")
    sep.load_model(MODEL)
    files = sep.separate(str(sec_dir / "src_full.wav"), {"Vocals": "vocals_44k"})
    src = sec_dir / Path(files[0]).name
    # 16 kHz mono for the CTC aligner and the transcriber.
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-ac", "1", "-ar", "16000", str(out)], check=True)
    return out


def separate_windows(sec_dir: Path, windows, gap_s=1.0):
    """Separate only the given (start, end) windows of src_full.wav, in one pass.

    The windows are concatenated with short silences, separated together, and cut back apart.
    Returns a 16 kHz mono array per window."""
    sr = 44100
    full, fsr = sf.read(sec_dir / "src_full.wav", dtype="float32")
    assert fsr == sr
    gap = np.zeros((int(gap_s * sr), full.shape[1]), dtype="float32")
    parts, spans, pos = [], [], 0
    for a, b in windows:
        x = full[int(a * sr):int(b * sr)]
        parts += [x, gap]
        spans.append((pos, pos + len(x)))
        pos += len(x) + len(gap)
    tmp = sec_dir / "patch_in.wav"
    sf.write(tmp, np.concatenate(parts), sr)
    sep = Separator(output_dir=str(sec_dir), model_file_dir=str(WORK / "models"), output_single_stem="vocals")
    sep.load_model(MODEL)
    files = sep.separate(str(tmp), {"Vocals": "patch_vocals"})
    voc, vsr = sf.read(sec_dir / Path(files[0]).name, dtype="float32")
    voc = voc.mean(axis=1) if voc.ndim > 1 else voc
    out = []
    for a, b in spans:
        seg = torch.from_numpy(voc[a:b].copy())
        out.append(torchaudio.functional.resample(seg, vsr, 16000).numpy())
    return out


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("separating", sec["name"], flush=True)
            separate(WORK / sec["name"])


if __name__ == "__main__":
    main()
