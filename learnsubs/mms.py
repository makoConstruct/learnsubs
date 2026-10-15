"""MMS-300m CTC emissions (per-frame log-probs over a-z), on a Modal T4 or on the local CPU.

The audio is cut into CHUNK_S pieces with CONTEXT_S of context either side; each piece is run
on its own and trimmed back, so local and remote give the same frames. Remotely the pieces are
sent in batches as FLAC and come back as fp16 log-probs. About 2x realtime on the laptop CPU.

The Modal app is (re)deployed automatically on first use in each run. Modal needs a payment method for GPUs.
"""
import io

import modal
import numpy as np

MODEL_ID = "MahmoudAshraf/mms-300m-1130-forced-aligner"
SR = 16000
CHUNK_S, CONTEXT_S = 30.0, 2.0
BATCH = 20  # pieces per remote call (~10 min of audio)
APP_NAME = "learnsubs-mms"


def pieces(n):
    """(a, b, pre, keep) in samples: run audio[a:b], keep `keep` samples' worth of frames after `pre`."""
    chunk, ctx = int(CHUNK_S * SR), int(CONTEXT_S * SR)
    out = []
    for s in range(0, n, chunk):
        a, b = max(0, s - ctx), min(n, s + chunk + ctx)
        out.append((a, b, s - a, min(chunk, n - s)))
    return out


def piece_logprobs(model, x, pre, keep, device="cpu"):
    import torch
    x = torch.from_numpy(x).float()[None].to(device)
    x = (x - x.mean()) / (x.std() + 1e-7)
    lp = torch.log_softmax(model(x).logits[0], dim=-1).float().cpu()
    fps = lp.shape[0] / (x.shape[1] / SR)
    lo = int(round(pre / SR * fps))
    return lp[lo:lo + int(round(keep / SR * fps))]


def load_model(device="cpu"):
    from transformers import Wav2Vec2ForCTC
    return Wav2Vec2ForCTC.from_pretrained(MODEL_ID).eval().to(device)


def _download():
    load_model()


app = modal.App(APP_NAME)
image = (modal.Image.debian_slim(python_version="3.12")
         .pip_install("torch==2.14.1", "transformers==5.18.0", "soundfile", "numpy")
         .run_function(_download)  # bakes the weights into the image
         .add_local_python_source("learnsubs"))


@app.cls(image=image, gpu="T4", scaledown_window=10, timeout=900, max_containers=4)
class MMS:
    @modal.enter()
    def load(self):
        import torch
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self.model = load_model(self.device)

    @modal.method()
    def logprobs(self, batch: list[tuple[bytes, int, int]]) -> list[bytes]:
        import soundfile as sf
        import torch
        out = []
        with torch.inference_mode():
            for flac, pre, keep in batch:
                x, _ = sf.read(io.BytesIO(flac), dtype="float32")
                lp = piece_logprobs(self.model, x, pre, keep, self.device)
                buf = io.BytesIO()
                np.save(buf, lp.numpy().astype(np.float16))
                out.append(buf.getvalue())
        return out


_fn = None


def _remote_fn():
    """Deploys once per process (a no-op when nothing changed), so the app never runs stale code.
    Inside Modal (the web pipeline, serve.py) it uses the deployed app as is."""
    global _fn
    if _fn is None:
        if modal.is_local():
            with modal.enable_output():
                app.deploy()
        _fn = modal.Cls.from_name(APP_NAME, "MMS")().logprobs
    return _fn


def _flac(x):
    import soundfile as sf
    buf = io.BytesIO()
    sf.write(buf, x, SR, format="FLAC", subtype="PCM_16")
    return buf.getvalue()


def decode(res: bytes):
    import torch
    return torch.from_numpy(np.load(io.BytesIO(res)).astype(np.float32))


def logprobs(audio: np.ndarray, remote=True, model=None):
    """T x C log-probs for 16 kHz mono float audio."""
    import torch
    ps = pieces(len(audio))
    if not remote:
        model = model or load_model()
        with torch.inference_mode():
            return torch.cat([piece_logprobs(model, audio[a:b], pre, keep) for a, b, pre, keep in ps])
    batches = [[(_flac(audio[a:b]), pre, keep) for a, b, pre, keep in ps[i:i + BATCH]]
               for i in range(0, len(ps), BATCH)]
    return torch.cat([decode(r) for res in _remote_fn().map(batches) for r in res])
