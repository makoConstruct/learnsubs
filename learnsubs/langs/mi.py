"""Māori (te reo Māori). Transcribed by Scribe v2: MAI-Transcribe-2 doesn't take Māori, and on FLEURS Scribe's WER
was 14% against Whisper large-v3's 41% (docs/language-support.md). Macrons are dropped for the aligner (ā -> a);
num2words has no Māori: spaced.maori_number spells its numbers."""
from . import spaced

LANG = spaced.make("mi", "mao", num="mi", transcriber="elevenlabs/scribe-v2",
                   hallucinations=r"ngā kupu hauraro|mō (tō|tā koutou) mātakitaki")
