"""Stable Audio 3 (MLX) kept loaded in memory.

Thin wrapper around the pre-trained Stability AI pipeline vendored in
``stable-audio-3/optimized/mlx``. It follows the same text-to-audio path as
``scripts/sa3_mlx.py`` but loads the weights once, so a long-running server can
generate clip after clip without paying the load time every time.

MLX arrays are bound to the thread that created them: every method here must be
called from the same worker thread (see ``sessions.SessionManager``).
"""
from __future__ import annotations

import gc
import math
import sys
import time
from collections import OrderedDict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]                     # remembering/
SA3_MLX_DIR = ROOT / "stable-audio-3" / "optimized" / "mlx"

SAMPLE_RATE = 44100
SAMPLES_PER_LATENT = 4096


def _add_sa3_to_path() -> None:
    for p in (SA3_MLX_DIR, SA3_MLX_DIR / "scripts"):
        s = str(p)
        if s not in sys.path:
            sys.path.insert(0, s)


class SA3Engine:
    def __init__(self, dit: str = "sm-music", steps: int = 8):
        self.dit_name = dit
        self.steps = steps
        self.ready = False
        self.load_seconds = 0.0
        self._prompt_cache: OrderedDict = OrderedDict()

    # ------------------------------------------------------------------ load
    def load(self) -> None:
        t0 = time.time()
        _add_sa3_to_path()
        import mlx.core as mx
        import sa3_mlx as cli                      # upstream CLI module: model tables + loaders
        from models.defs.sa3_pipeline import load_conditioner_from_npz
        from models.defs.t5gemma_mlx import T5Gemma
        from weights import ensure_local

        if self.dit_name not in cli.DIT_CHOICES:
            raise ValueError(f"unknown DiT {self.dit_name!r}; choose from {list(cli.DIT_CHOICES)}")

        self.mx = mx
        self.cli = cli
        self.dtype = mx.float16

        print(f"[sa3] loading T5Gemma, DiT {self.dit_name} and decoder ...", flush=True)
        self.t5 = T5Gemma.from_npz(str(ensure_local(cli.T5GEMMA_NPZ_REL)))

        ckpt = ensure_local(cli.DIT_CHOICES[self.dit_name]["ckpt"])
        self.padding_emb, self.secs_embedder = load_conditioner_from_npz(str(ckpt), prefix="cond.")
        self.padding_emb = self.padding_emb.astype(self.dtype)

        # T_lat only sizes a zero buffer used for inpainting; the DiT accepts any length.
        self.dit, _ = cli.load_dit(self.dit_name, T_lat=320, dtype=self.dtype)

        self.decoder_name = cli.DIT_CHOICES[self.dit_name]["default_decoder"]
        self.decoder, self.chunk_fn, (self.chunk, self.ovl) = cli.load_decoder(self.decoder_name, mx.float32)

        self._free_cache()
        self.load_seconds = time.time() - t0
        self.ready = True
        print(f"[sa3] ready in {self.load_seconds:.1f}s", flush=True)

    def unload(self) -> None:
        """Free the weights (e.g. while the vision model runs on an 8 GB Mac)."""
        if not self.ready:
            return
        self.ready = False
        for name in ("t5", "dit", "decoder", "padding_emb", "secs_embedder"):
            if hasattr(self, name):
                delattr(self, name)
        self._prompt_cache.clear()
        self._free_cache()

    # ------------------------------------------------------------- generate
    def _conditioning(self, prompt: str, seconds: float):
        """T5Gemma + seconds conditioning, cached per (prompt, seconds)."""
        from models.defs.sa3_pipeline import apply_prompt_padding
        mx = self.mx
        key = (prompt, round(seconds, 3))
        if key in self._prompt_cache:
            self._prompt_cache.move_to_end(key)
            return self._prompt_cache[key]

        embeds, mask = self.t5.encode([prompt], max_len=256)
        embeds = embeds.astype(self.dtype)
        embeds_padded = apply_prompt_padding(embeds, mask, self.padding_emb)
        seconds_embed = self.secs_embedder(seconds).astype(self.dtype)          # (1, 1, 768)
        cross_attn = mx.concatenate([embeds_padded, seconds_embed], axis=1)     # (1, 257, 768)
        global_cond = seconds_embed[:, 0, :]                                    # (1, 768)
        mx.eval(cross_attn, global_cond)

        self._prompt_cache[key] = (cross_attn, global_cond)
        while len(self._prompt_cache) > 48:
            self._prompt_cache.popitem(last=False)
        return cross_attn, global_cond

    def generate(self, prompt: str, seconds: float, seed: int, steps: int | None = None) -> np.ndarray:
        """Return stereo float32 audio, shape (2, samples), in [-1, 1]."""
        if not self.ready:
            self.load()
        from models.defs.sa3_pipeline import (
            build_pingpong_schedule, sample_flow_pingpong, patched_decode,
        )
        mx = self.mx
        T_lat = max(1, math.ceil(seconds * SAMPLE_RATE / SAMPLES_PER_LATENT))
        cross_attn, global_cond = self._conditioning(prompt, seconds)

        n_steps = max(1, int(steps or self.steps))
        sigmas = build_pingpong_schedule(n_steps, sigma_max=1.0, use_logsnr_shift=True)
        noise = mx.random.normal((1, 256, T_lat), dtype=self.dtype, key=mx.random.key(seed))
        dit = self.dit

        def model_fn(x, t):
            return dit(x, t, cross_attn, global_cond, local_add_cond=None)

        latents = sample_flow_pingpong(model_fn, noise, sigmas, seed=seed + 1)
        mx.eval(latents)

        latents = latents.astype(mx.float32)
        kernel = self.chunk + 2 * self.ovl
        # Same decode dispatch as scripts/sa3_mlx.py (SAME-S needs even windows).
        if T_lat > kernel:
            patches = self.chunk_fn(self.decoder, latents, self.chunk, self.ovl)
        elif T_lat % 2 == 0:
            patches = self.decoder(latents)
        elif T_lat > 6:
            patches = self.chunk_fn(self.decoder, latents, 2, 2)
        else:
            even = mx.concatenate([latents, latents[..., -1:]], axis=-1)
            patches = self.decoder(even)[..., : T_lat * 16]
        audio = patched_decode(patches, patch_size=256, channels=2)
        mx.eval(audio)
        out = np.array(audio.astype(mx.float32))[0]
        out = out[..., : int(round(seconds * SAMPLE_RATE))]

        del latents, patches, audio, noise
        self._free_cache()
        if not np.isfinite(out).all():
            raise RuntimeError("Stable Audio 3 produced non-finite samples")
        return out

    def _free_cache(self) -> None:
        gc.collect()
        fn = getattr(self.mx, "clear_cache", None) or getattr(getattr(self.mx, "metal", None), "clear_cache", None)
        if fn:
            fn()


def master_clip(audio: np.ndarray, target_rms_db: float = -20.0, peak_db: float = -1.0,
                fade_ms: float = 25.0) -> np.ndarray:
    """Even out loudness between clips/streams and remove clicks at the edges."""
    audio = np.nan_to_num(audio.astype(np.float32))
    rms = float(np.sqrt(np.mean(audio ** 2)) + 1e-9)
    gain = 10 ** (target_rms_db / 20) / rms
    peak = float(np.abs(audio).max() + 1e-9)
    gain = min(gain, 10 ** (peak_db / 20) / peak, 8.0)
    audio = audio * gain
    n = min(int(SAMPLE_RATE * fade_ms / 1000), audio.shape[-1] // 2)
    if n > 1:
        ramp = np.linspace(0.0, 1.0, n, dtype=np.float32)
        audio[:, :n] *= ramp
        audio[:, -n:] *= ramp[::-1]
    return np.clip(audio, -1.0, 1.0)


def write_clip(path: Path, audio: np.ndarray) -> Path:
    """Write MP3 when libsndfile supports it (small for the network), else WAV."""
    import soundfile as sf
    data = audio.T                                        # (samples, channels)
    if "MP3" in sf.available_formats():
        mp3 = path.with_suffix(".mp3")
        try:
            sf.write(str(mp3), data, SAMPLE_RATE, format="MP3", subtype="MPEG_LAYER_III")
            return mp3
        except Exception as err:                          # pragma: no cover - depends on libsndfile build
            print(f"[sa3] MP3 export failed ({err}); writing WAV", flush=True)
    wav = path.with_suffix(".wav")
    sf.write(str(wav), data, SAMPLE_RATE, subtype="PCM_16")
    return wav
