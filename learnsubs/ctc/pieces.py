"""CTC emissions piece by piece: the audio is cut into chunk_s pieces with context_s of context either side (and, for
a model that wants it, pad_s of silence outside that); each piece is run on its own and trimmed back, so local and
remote give the same frames. Remotely the pieces travel as FLAC, silence included, and come back as fp16 log-probs.

Standard library only at top level: the Modal app imports this at deploy time with only `modal` installed.
"""
import io

SR = 16000


def pieces(n: int, chunk_s: float, context_s: float) -> list[tuple[int, int, int, int]]:
    """(a, b, pre, keep) in samples: run audio[a:b], keep `keep` samples' worth of frames after `pre`."""
    chunk, ctx = int(chunk_s * SR), int(context_s * SR)
    out = []
    for s in range(0, n, chunk):
        a, b = max(0, s - ctx), min(n, s + chunk + ctx)
        out.append((a, b, s - a, min(chunk, n - s)))
    return out


def padded(x, pad: int):
    """`x` (a piece's samples, a numpy array) with `pad` samples of silence either side."""
    import numpy as np
    return np.pad(x, pad) if pad else x


def piece_logprobs(model, x, pre: int, keep: int, columns: list[int] | None, device: str = "cpu"):
    """Float32 CPU log-probs of one piece, normalised over the full vocabulary, then only `columns` (all when None).
    x: the piece as it is run (its context, and any silence put around it: `pre` counts both before what is kept)."""
    import torch
    x = torch.from_numpy(x).float()[None].to(device)
    x = (x - x.mean()) / (x.std() + 1e-7)
    lp = torch.log_softmax(model(x).logits[0], dim=-1).float().cpu()
    fps = lp.shape[0] / (x.shape[1] / SR)
    lo = int(round(pre / SR * fps))
    lp = lp[lo:lo + int(round(keep / SR * fps))]
    return lp if columns is None else lp[:, columns]


def flac(x) -> bytes:
    import soundfile as sf
    buf = io.BytesIO()
    sf.write(buf, x, SR, format="FLAC", subtype="PCM_16")
    return buf.getvalue()


def decode(res: bytes):
    import numpy as np
    import torch
    return torch.from_numpy(np.load(io.BytesIO(res)).astype(np.float32))
