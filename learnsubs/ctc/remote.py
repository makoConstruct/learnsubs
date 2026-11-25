"""The learnsubs-ctc Modal app: CTC log-probs on a GPU, a class (and image, and scale-to-zero) for the registered model.

The pieces arrive as FLAC and go back as fp16 log-probs over the requested columns, with what the call is billed for
(engine.billed). Deployed with the pipeline (CI, or ./deploy pipeline), never from a working tree as a side effect of
running alignment. Modal needs a payment method for GPUs.

Standard library and modal only at top level: `modal deploy -m learnsubs.ctc.remote` runs with nothing else installed.
"""
import io
import time
import uuid

import modal

from learnsubs.ctc.models import REGISTRY, ModelSpec

# In a container, about when it started: Modal imports this module before @enter loads the model (the boot before Python
# runs, a second or two, isn't counted).
STARTED = time.time()

APP_NAME = "learnsubs-ctc"
TIMEOUT_S = 900  # a call's most, on its GPU (the debugger's relayed aligner waits this long for one, and a margin)
# uv.lock's versions; certifi is pinned so the image is rebuilt when its CA bundle changes, pysubs2 because the engine
# the container loads models with imports learnsubs.text, safetensors because omniasr.load reads the weights with it
# (transformers would otherwise bring whichever version it allows)
PACKAGES = ("torch==2.14.1", "transformers==5.18.0", "soundfile==0.14.0", "numpy==2.5.3", "certifi==2026.10.19",
            "huggingface-hub==1.33.0", "pysubs2==1.9.0", "safetensors==0.8.0")


def class_name(spec: ModelSpec) -> str:
    return "Ctc_" + spec.key.replace("-", "_")


def _download(key: str):
    from learnsubs.ctc.engine import load_model
    load_model(REGISTRY[key])


def _logprobs(model, device: str, batch: list[tuple[bytes, int, int]], columns: list[int] | None) -> list[bytes]:
    import numpy as np
    import soundfile as sf
    import torch

    from learnsubs.ctc.pieces import piece_logprobs
    out = []
    with torch.inference_mode():
        for flac, pre, keep in batch:
            x, _ = sf.read(io.BytesIO(flac), dtype="float32")
            lp = piece_logprobs(model, x, pre, keep, columns, device)
            buf = io.BytesIO()
            np.save(buf, lp.numpy().astype(np.float16))
            out.append(buf.getvalue())
    return out


def _call(ctc, batch: list[tuple[bytes, int, int]], columns: list[int] | None) -> dict:
    """The method: the pieces' log-probs, the call's seconds and its container, and on the container's first call the
    seconds from its start to the call (the model's load included)."""
    t = time.time()
    out = _logprobs(ctc.model, ctc.device, batch, columns)
    startup, ctc.started = (None if ctc.started is None else t - ctc.started), None
    return {"pieces": out, "container": ctc.container, "seconds": time.time() - t, "startup": startup}


app = modal.App(APP_NAME)


def _cls(spec: ModelSpec):
    image = (modal.Image.debian_slim(python_version="3.12")
             .pip_install(*PACKAGES)
             .run_function(_download, kwargs={"key": spec.key})  # bakes the weights into the image
             .add_local_python_source("learnsubs"))

    class Ctc:
        @modal.enter()
        def load(self):
            import torch

            from learnsubs.ctc import engine
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
            self.model = engine.load_model(spec, self.device)
            self.container, self.started = uuid.uuid4().hex, STARTED

        @modal.method()
        def logprobs(self, batch: list[tuple[bytes, int, int]], columns: list[int] | None) -> dict:
            return _call(self, batch, columns)

    # Modal finds a class in the container as an attribute of this module named after the class, and refuses classes
    # whose qualname says they were defined inside a function.
    Ctc.__name__ = Ctc.__qualname__ = class_name(spec)
    Ctc.__module__ = __name__
    return app.cls(image=image, gpu=spec.gpu, scaledown_window=spec.scaledown_s, timeout=TIMEOUT_S,
                   max_containers=spec.max_containers)(Ctc)


for _spec in REGISTRY.values():
    globals()[class_name(_spec)] = _cls(_spec)

_fns = {}


def _remote_fn(spec: ModelSpec):
    """The deployed app's method, locally too: deploying is the pipeline's job, so running alignment never ships a
    working tree to prod."""
    if spec.key not in _fns:
        _fns[spec.key] = modal.Cls.from_name(APP_NAME, class_name(spec))().logprobs
    return _fns[spec.key]
