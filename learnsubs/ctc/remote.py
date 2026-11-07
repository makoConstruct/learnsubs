"""The learnsubs-ctc Modal app: CTC log-probs on a GPU, one class (and image, and scale-to-zero) per registered model.

The pieces arrive as FLAC and go back as fp16 log-probs over the requested columns. Deployed with the pipeline (CI, or
./deploy pipeline), never from a working tree as a side effect of running alignment. Modal needs a payment method for
GPUs.

Standard library and modal only at top level: `modal deploy -m learnsubs.ctc.remote` runs with nothing else installed.
"""
import io

import modal

from learnsubs.ctc.models import REGISTRY, ModelSpec

APP_NAME = "learnsubs-ctc"
# uv.lock's versions; certifi is pinned so the image is rebuilt when its CA bundle changes, pysubs2 because the engine
# the container loads models with imports learnsubs.text
PACKAGES = ("torch==2.14.1", "transformers==5.18.0", "soundfile==0.14.0", "numpy==2.5.3", "certifi==2026.10.19",
            "huggingface-hub==1.33.0", "pysubs2==1.9.0")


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

        @modal.method()
        def logprobs(self, batch: list[tuple[bytes, int, int]], columns: list[int] | None) -> list[bytes]:
            return _logprobs(self.model, self.device, batch, columns)

    # Modal finds a class in the container as an attribute of this module named after the class, and refuses classes
    # whose qualname says they were defined inside a function.
    Ctc.__name__ = Ctc.__qualname__ = class_name(spec)
    Ctc.__module__ = __name__
    return app.cls(image=image, gpu=spec.gpu, scaledown_window=10, timeout=900, max_containers=4)(Ctc)


for _spec in REGISTRY.values():
    globals()[class_name(_spec)] = _cls(_spec)

_fns = {}


def _remote_fn(spec: ModelSpec):
    """The deployed app's method, locally too: deploying is the pipeline's job, so running alignment never ships a
    working tree to prod."""
    if spec.key not in _fns:
        _fns[spec.key] = modal.Cls.from_name(APP_NAME, class_name(spec))().logprobs
    return _fns[spec.key]
