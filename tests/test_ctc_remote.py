"""The learnsubs-ctc Modal app: one class per registered spec, importable with only modal, and the method's wire format.

Nothing here talks to Modal: the first real proof that Modal accepts the generated classes is a deploy.
"""
import importlib.util
import io
import subprocess
import sys
import textwrap
import time
import unittest
import warnings
from pathlib import Path
from types import SimpleNamespace

import modal

from learnsubs.ctc import remote
from learnsubs.ctc.models import REGISTRY

ROOT = Path(__file__).parents[1]
HAS_AUDIO = all(importlib.util.find_spec(m) for m in ("torch", "numpy", "soundfile"))


def run_guarded(blocked_if: str, code: str) -> subprocess.CompletedProcess:
    """Run `code` in a fresh isolated interpreter where a top-level module `name` is unimportable when `blocked_if`
    (an expression over `name`) is true."""
    script = textwrap.dedent(f"""
        import sys
        sys.path.insert(0, {str(ROOT)!r})

        class Guard:
            def find_spec(self, fullname, path=None, target=None):
                name = fullname.split(".")[0]
                if {blocked_if}:
                    raise ModuleNotFoundError(f"blocked: {{fullname}}")

        sys.meta_path.insert(0, Guard())
    """) + textwrap.dedent(code)
    return subprocess.run([sys.executable, "-I", "-c", script], capture_output=True, text=True, cwd=ROOT)


class AppTest(unittest.TestCase):
    def test_one_class_per_registered_spec(self):
        self.assertTrue(hasattr(remote, "Ctc_mms"))
        self.assertTrue(hasattr(remote, "Ctc_reazon_ja"))
        for key, spec in REGISTRY.items():
            with self.subTest(key):
                self.assertIsInstance(getattr(remote, remote.class_name(spec)), modal.Cls)

    def test_class_names_follow_the_rule(self):
        self.assertEqual(remote.class_name(REGISTRY["mms"]), "Ctc_mms")
        self.assertEqual(remote.class_name(REGISTRY["reazon-ja"]), "Ctc_reazon_ja")

    def test_the_app_registers_every_class(self):
        self.assertEqual(remote.app.name, remote.APP_NAME)
        self.assertEqual(remote.APP_NAME, "learnsubs-ctc")
        with warnings.catch_warnings():  # deprecated, gone in modal 1.7
            warnings.simplefilter("ignore")
            registered = set(remote.app.registered_classes)
        self.assertEqual(registered, {remote.class_name(s) for s in REGISTRY.values()})

    def test_a_container_finds_each_class_by_its_name(self):
        # What a container does with the definition a deploy records (modal 1.6.1 internals).
        from modal._runtime.user_code_imports import _get_cls_or_user_cls
        from modal._utils.async_utils import synchronizer
        from modal_proto import api_pb2
        for spec in REGISTRY.values():
            with self.subTest(spec.key):
                cls = getattr(remote, remote.class_name(spec))
                info = synchronizer._translate_in(cls)._class_service_function._source_info
                self.assertEqual((info.module_name, info.implementation_name),
                                 ("learnsubs.ctc.remote", remote.class_name(spec) + ".*"))
                definition = api_pb2.Function(module_name=info.module_name, implementation_name=info.implementation_name,
                                              definition_type=api_pb2.Function.DEFINITION_TYPE_FILE)
                self.assertIs(_get_cls_or_user_cls(definition, None), cls)

    def test_remote_fn_is_one_lookup_per_model(self):
        mms, ja = REGISTRY["mms"], REGISTRY["reazon-ja"]
        self.assertIs(remote._remote_fn(mms), remote._remote_fn(mms))
        self.assertIsNot(remote._remote_fn(mms), remote._remote_fn(ja))

    def test_importing_remote_needs_only_modal(self):
        heavy = {"torch", "numpy", "transformers", "soundfile", "torchaudio", "huggingface_hub"}
        r = run_guarded(f"name in {heavy!r}", """
            from learnsubs.ctc import remote
            print(sorted(remote.app.registered_classes))
        """)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Ctc_mms", r.stdout)

    def test_the_image_packages_cover_what_the_container_imports(self):
        # The container imports engine to load the model; whatever engine imports at top level must be in the image.
        names = {p.split("==")[0].replace("-", "_") for p in remote.PACKAGES}
        r = run_guarded(f"name not in sys.stdlib_module_names and name not in {names | {'learnsubs'}!r}", """
            from learnsubs.ctc import engine
        """)
        self.assertEqual(r.returncode, 0, r.stderr)


@unittest.skipUnless(HAS_AUDIO, "needs torch, numpy and soundfile")
class LogprobsTest(unittest.TestCase):
    def setUp(self):
        import numpy as np
        import soundfile as sf
        import torch

        from learnsubs.ctc import pieces

        class Model:  # 50 frames a second over a 6-token vocabulary, whatever the audio
            def __call__(self, x):
                t = x.shape[1] * 50 // pieces.SR
                return type("Out", (), {"logits": torch.arange(t * 6, dtype=torch.float32).reshape(1, t, 6) % 7})()

        self.model, self.np, self.sf, self.pieces = Model(), np, sf, pieces
        audio = np.random.default_rng(0).uniform(-0.5, 0.5, pieces.SR).astype(np.float32)
        self.batch = [(pieces.flac(audio), 1600, 8000), (pieces.flac(audio[:8000]), 0, 8000)]

    def load(self, res):
        return self.np.load(io.BytesIO(res))

    def test_logprobs_returns_fp16_over_the_kept_columns(self):
        out = remote._logprobs(self.model, "cpu", self.batch, [0, 3, 5])
        self.assertEqual(len(out), 2)
        for res, (flac, pre, keep) in zip(out, self.batch):
            lp = self.load(res)
            self.assertEqual(lp.dtype, self.np.float16)
            self.assertEqual(lp.shape, (25, 3))  # half a second at 50 frames a second
            x, _ = self.sf.read(io.BytesIO(flac), dtype="float32")
            want = self.pieces.piece_logprobs(self.model, x, pre, keep, [0, 3, 5]).numpy().astype(self.np.float16)
            self.np.testing.assert_array_equal(lp, want)

    def test_call_bills_its_seconds_and_the_containers_startup_once(self):
        ctc = SimpleNamespace(model=self.model, device="cpu", container="c1", started=time.time() - 12)
        first, second = remote._call(ctc, self.batch, [0, 3, 5]), remote._call(ctc, self.batch, [0, 3, 5])
        self.assertEqual(first["pieces"], remote._logprobs(self.model, "cpu", self.batch, [0, 3, 5]))
        self.assertEqual((first["container"], second["container"]), ("c1", "c1"))
        self.assertGreaterEqual(first["startup"], 12)
        self.assertLess(first["startup"], 13)
        self.assertIsNone(second["startup"])
        self.assertTrue(0 <= second["seconds"] < 1)

    def test_logprobs_without_columns_returns_the_full_table(self):
        lp = self.load(remote._logprobs(self.model, "cpu", self.batch[:1], None)[0])
        self.assertEqual(lp.shape, (25, 6))
        self.assertTrue(self.np.allclose(self.np.exp(lp.astype(self.np.float32)).sum(1), 1, atol=1e-2))


if __name__ == "__main__":
    unittest.main()
