"""Meta's Omnilingual ASR CTC model (hf-audio/omniasr-ctc-300m-v2, Apache-2.0) loaded into Wav2Vec2ForCTC from the
repository's own safetensors: its tensors are a wav2vec2 encoder and a CTC head under other names.

The repository's model class (OmniASRForCTC) is in no transformers release, so the engine keeps its own class and
renames the tensors. Loaded so under transformers 5.18.0, the log-probs of four 34 s pieces of film matched Meta's
fairseq2's: the best column the same in 100% of frames, the largest difference 0.005 among log-probs over -10
(the spike's harness/port.py, 2026-11-25).

`renamed` and `shape` use the standard library only; `load` imports torch, transformers and safetensors when called.
"""
from collections.abc import Iterable, Mapping
from pathlib import Path

TOWER = "model.audio_tower."
POS_WEIGHT = TOWER + "encode_positions.conv.weight"
# Wav2Vec2 keeps the position convolution's weight as a weight-normed direction and length (original1, original0); the
# repository stores it whole, which is a direction whose length is its own.
POS_DIRECTION = "wav2vec2.encoder.pos_conv_embed.conv.parametrizations.weight.original1"
POS_LENGTH = "wav2vec2.encoder.pos_conv_embed.conv.parametrizations.weight.original0"
RENAME = ((TOWER + "subsampling.conv_layers.", "wav2vec2.feature_extractor.conv_layers."),
          (TOWER + "subsampling.layer_norm.", "wav2vec2.feature_projection.layer_norm."),
          (TOWER + "subsampling.projection.", "wav2vec2.feature_projection.projection."),
          (TOWER + "encode_positions.conv.bias", "wav2vec2.encoder.pos_conv_embed.conv.bias"),
          (TOWER + "layers.", "wav2vec2.encoder.layers."),
          (TOWER + "layer_norm.", "wav2vec2.encoder.layer_norm."),
          ("ctc_head.", "lm_head."))
# A name Wav2Vec2ForCTC has and the repository need not fill: the learned vector masking puts in place of audio in
# training, unused at inference.
UNFILLED = {"wav2vec2.masked_spec_embed"}


def renamed(names: Iterable[str]) -> dict[str, str]:
    """Each of the repository's tensor names to its name in Wav2Vec2ForCTC. Raises KeyError for one it has no place
    for."""
    out = {}
    for name in names:
        if name == POS_WEIGHT:
            out[name] = POS_DIRECTION
            continue
        for a, b in RENAME:
            if name.startswith(a):
                out[name] = b + name[len(a):]
                break
        else:
            raise KeyError(f"no place in Wav2Vec2ForCTC for {name}")
    return out


def shape(shapes: Mapping[str, tuple[int, ...]]) -> dict:
    """Wav2Vec2Config's keyword arguments for the model the tensors' `shapes` describe (by the repository's names),
    read off them where they say it: the layers, widths, vocabulary and position convolution. The rest is the
    architecture the repository's config.json gives (stable layer norm, seven convolutions with bias and layer norm),
    with no dropout or masking."""
    layers = 1 + max(int(k[len(TOWER + "layers."):].split(".")[0]) for k in shapes if k.startswith(TOWER + "layers."))
    vocab, hidden = shapes["ctc_head.weight"]
    pos = shapes[POS_WEIGHT]
    return dict(
        vocab_size=vocab, hidden_size=hidden, num_hidden_layers=layers, num_attention_heads=hidden // 64,
        intermediate_size=shapes[TOWER + "layers.0.feed_forward.intermediate_dense.weight"][0],
        do_stable_layer_norm=True, feat_extract_norm="layer", conv_bias=True,
        conv_dim=[512] * 7, conv_kernel=[10, 3, 3, 3, 3, 2, 2], conv_stride=[5, 2, 2, 2, 2, 2, 2],
        num_conv_pos_embeddings=pos[2], num_conv_pos_embedding_groups=hidden // pos[1],
        pad_token_id=0, layerdrop=0.0, hidden_dropout=0.0, attention_dropout=0.0, activation_dropout=0.0,
        feat_proj_dropout=0.0, final_dropout=0.0, mask_time_prob=0.0)


def load(path: Path):
    """The Wav2Vec2ForCTC the repository's model.safetensors at `path` holds, in eval mode. Raises KeyError for a file
    without a tensor `shape` reads (the CTC head's weight, the position convolution's, the first layer's feed-forward)
    and for a tensor whose name has no place in the model (`renamed`); ValueError for a file with no layer at all, and
    where a renamed tensor is not one of the model's or a place but UNFILLED's is left empty."""
    from safetensors.torch import load_file
    from transformers import Wav2Vec2Config, Wav2Vec2ForCTC

    tensors = load_file(str(path))
    model = Wav2Vec2ForCTC(Wav2Vec2Config(**shape({k: tuple(v.shape) for k, v in tensors.items()})))
    names = renamed(tensors)
    state = {names[k]: v for k, v in tensors.items()}
    if POS_DIRECTION in state:
        state[POS_LENGTH] = state[POS_DIRECTION].norm(dim=(0, 1), keepdim=True)
    missing, unexpected = model.load_state_dict(state, strict=False)
    if unexpected or set(missing) - UNFILLED:
        raise ValueError(f"{path}: tensors without a place {sorted(unexpected)}, "
                         f"places left empty {sorted(set(missing) - UNFILLED)}")
    return model.eval()
