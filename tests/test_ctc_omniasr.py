"""The Omnilingual ASR port's tensors loaded into Wav2Vec2ForCTC: every name has a place, the shape is read off the
tensors, and a model written under the port's names and loaded back gives the same output."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

from learnsubs.ctc import omniasr

HAS_TORCH = all(importlib.util.find_spec(m) for m in ("torch", "transformers", "safetensors"))

KERNELS = (10, 3, 3, 3, 3, 2, 2)


def port_shapes(layers=24, hidden=1024, inter=4096, vocab=10288, pos_kernel=128, pos_groups=16) -> dict:
    """Every tensor hf-audio/omniasr-ctc-300m-v2 holds, under its name there, with its shape (the defaults are its own:
    422 tensors)."""
    tower = "model.audio_tower."
    out = {}
    for n, k in enumerate(KERNELS):
        conv = f"{tower}subsampling.conv_layers.{n}."
        out |= {conv + "conv.weight": (512, 1 if n == 0 else 512, k), conv + "conv.bias": (512,),
                conv + "layer_norm.weight": (512,), conv + "layer_norm.bias": (512,)}
    out |= {f"{tower}subsampling.layer_norm.weight": (512,), f"{tower}subsampling.layer_norm.bias": (512,),
            f"{tower}subsampling.projection.weight": (hidden, 512), f"{tower}subsampling.projection.bias": (hidden,),
            f"{tower}encode_positions.conv.weight": (hidden, hidden // pos_groups, pos_kernel),
            f"{tower}encode_positions.conv.bias": (hidden,)}
    for i in range(layers):
        layer = f"{tower}layers.{i}."
        for proj in ("q_proj", "k_proj", "v_proj", "out_proj"):
            out |= {f"{layer}attention.{proj}.weight": (hidden, hidden), f"{layer}attention.{proj}.bias": (hidden,)}
        out |= {f"{layer}feed_forward.intermediate_dense.weight": (inter, hidden),
                f"{layer}feed_forward.intermediate_dense.bias": (inter,),
                f"{layer}feed_forward.output_dense.weight": (hidden, inter),
                f"{layer}feed_forward.output_dense.bias": (hidden,)}
        for norm in ("layer_norm", "final_layer_norm"):
            out |= {f"{layer}{norm}.weight": (hidden,), f"{layer}{norm}.bias": (hidden,)}
    out |= {f"{tower}layer_norm.weight": (hidden,), f"{tower}layer_norm.bias": (hidden,),
            "ctc_head.weight": (vocab, hidden), "ctc_head.bias": (vocab,)}
    return out


SMALL = dict(layers=2, hidden=64, inter=128, vocab=12, pos_kernel=16, pos_groups=16)


class RenameTest(unittest.TestCase):
    def test_every_tensor_has_a_place(self):
        names = list(port_shapes())
        self.assertEqual(len(names), 422)
        out = omniasr.renamed(names)
        self.assertEqual(set(out), set(names))
        self.assertEqual(len(set(out.values())), 422)
        self.assertFalse([v for v in out.values() if v.startswith("model.")])
        self.assertEqual(out["model.audio_tower.encode_positions.conv.weight"],
                         "wav2vec2.encoder.pos_conv_embed.conv.parametrizations.weight.original1")
        self.assertEqual(out["ctc_head.bias"], "lm_head.bias")

    def test_an_unknown_tensor_is_an_error(self):
        with self.assertRaisesRegex(KeyError, "new_thing"):
            omniasr.renamed(["model.audio_tower.new_thing.weight"])

    def test_the_shape_is_read_off_the_tensors(self):
        shapes = port_shapes(**SMALL)
        kw = omniasr.shape(shapes)
        pos = shapes["model.audio_tower.encode_positions.conv.weight"]
        self.assertEqual((kw["num_hidden_layers"], kw["hidden_size"], kw["intermediate_size"]), (2, 64, 128))
        self.assertEqual(kw["vocab_size"], shapes["ctc_head.weight"][0])
        self.assertEqual(kw["num_conv_pos_embedding_groups"], 64 // pos[1])
        self.assertEqual(kw["num_conv_pos_embeddings"], 16)
        self.assertEqual((kw["do_stable_layer_norm"], kw["feat_extract_norm"], kw["conv_bias"], kw["pad_token_id"]),
                         (True, "layer", True, 0))
        self.assertEqual(kw["conv_kernel"], list(KERNELS))
        self.assertEqual(kw["mask_time_prob"], 0.0)

    def test_a_file_without_a_tensor_the_shape_is_read_off_is_an_error(self):
        for name in ("ctc_head.weight", "model.audio_tower.encode_positions.conv.weight",
                     "model.audio_tower.layers.0.feed_forward.intermediate_dense.weight"):
            shapes = port_shapes(**SMALL)
            del shapes[name]
            with self.subTest(name), self.assertRaisesRegex(KeyError, name):
                omniasr.shape(shapes)

    def test_the_real_shape_is_the_repositorys_config(self):
        # the values hf-audio/omniasr-ctc-300m-v2's config.json gives at the pinned revision
        kw = omniasr.shape(port_shapes())
        self.assertEqual((kw["vocab_size"], kw["hidden_size"], kw["num_hidden_layers"], kw["num_attention_heads"],
                          kw["intermediate_size"], kw["num_conv_pos_embeddings"], kw["num_conv_pos_embedding_groups"]),
                         (10288, 1024, 24, 16, 4096, 128, 16))


@unittest.skipUnless(HAS_TORCH, "needs torch, transformers and safetensors")
class LoadTest(unittest.TestCase):
    def setUp(self):
        import torch
        from transformers import Wav2Vec2Config, Wav2Vec2ForCTC
        torch.manual_seed(0)
        self.model = Wav2Vec2ForCTC(Wav2Vec2Config(**omniasr.shape(port_shapes(**SMALL)))).eval()
        conv = self.model.wav2vec2.encoder.pos_conv_embed.conv
        with torch.no_grad():  # a length that is not the direction's own, so the whole weight differs from original1
            conv.parametrizations.weight.original0.mul_(1.5)
        state = self.model.state_dict()
        to_port = {v: k for k, v in omniasr.renamed(port_shapes(**SMALL)).items()}
        self.tensors = {port: (conv.weight if port.endswith("encode_positions.conv.weight") else state[name])
                        .detach().clone().contiguous() for name, port in to_port.items()}
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def write(self, tensors) -> Path:
        from safetensors.torch import save_file
        path = Path(self.dir.name) / "model.safetensors"
        save_file(tensors, str(path))
        return path

    def test_a_model_loaded_from_the_ports_names_gives_the_same_output(self):
        import torch
        loaded = omniasr.load(self.write(self.tensors))
        self.assertFalse(loaded.training)
        x = torch.randn(1, 16000, generator=torch.Generator().manual_seed(1))
        with torch.inference_mode():
            a, b = self.model(x).logits, loaded(x).logits
        self.assertEqual(a.shape, b.shape)
        self.assertTrue(torch.allclose(a, b, atol=1e-5), (a - b).abs().max())

    def test_a_missing_tensor_is_an_error(self):
        del self.tensors["ctc_head.bias"]
        with self.assertRaisesRegex(ValueError, "lm_head.bias"):
            omniasr.load(self.write(self.tensors))


class LoadModelTest(unittest.TestCase):
    """engine.load_model, with the download and the load stood in for: the spec's own file at its pinned revision."""

    def test_the_specs_safetensors_at_its_revision_are_loaded(self):
        import sys
        from types import ModuleType
        from unittest import mock

        from learnsubs.ctc import engine
        from learnsubs.ctc.models import REGISTRY
        spec = REGISTRY["omniasr-300m-v2"]
        hub = ModuleType("huggingface_hub")  # stood in for, so the test needs no huggingface_hub
        hub.hf_hub_download = mock.Mock(return_value="/cache/model.safetensors")
        with mock.patch.dict(sys.modules, {"huggingface_hub": hub}), mock.patch.object(omniasr, "load") as load:
            model = engine.load_model(spec, "cuda")
        hub.hf_hub_download.assert_called_once_with(spec.hf_id, "model.safetensors", revision=spec.revision)
        load.assert_called_once_with("/cache/model.safetensors")
        load.return_value.to.assert_called_once_with("cuda")
        self.assertIs(model, load.return_value.to.return_value)


if __name__ == "__main__":
    unittest.main()
