"""From the place to coherent Stable Audio 3 prompts.

Inputs (sent by the web client):
  - the visitor's text (memory / musical directions): the strongest input;
  - views of the 3D space rendered as dots (one overview + one per anchor);
  - colour/space features measured by src/analyze.js.

Qwen2.5-VL (via mlx-vlm, as in stable-audio-3/optimized/mlx/image_to_music.py)
reads the images and the text in two steps:
  1. one musical identity for the whole place (genre, single mood, key, BPM);
  2. one layer per anchor that must fit that identity.
The answers are JSON, validated here, and the final prompts are assembled by
code, so every anchor shares the same genre, mood, key and tempo and no prompt
mixes opposite moods (e.g. "happy" and "sad").

If the vision model is unavailable, a deterministic fallback builds the
prompts from the measured features.
"""
from __future__ import annotations

import gc
import json
import re
import time
from pathlib import Path

DEFAULT_VLM = "mlx-community/Qwen2.5-VL-3B-Instruct-4bit"

TAGS = "TrackType: Music, VocalType: Instrumental"

# Mood words grouped by emotional direction. Words from opposite groups never
# end up in the same prompt.
MOOD_GROUPS = {
    "positive": {"happy", "joyful", "cheerful", "uplifting", "euphoric", "playful", "hopeful",
                 "triumphant", "bright", "sunny", "festive", "exuberant", "carefree", "jubilant"},
    "negative": {"sad", "melancholic", "melancholy", "gloomy", "somber", "sombre", "sorrowful",
                 "mournful", "dark", "despairing", "bleak", "grieving", "tragic", "bitter", "desolate"},
    "calm": {"calm", "serene", "peaceful", "relaxed", "tranquil", "gentle", "still", "meditative",
             "soothing", "placid", "restful", "quiet", "soft"},
    "tense": {"tense", "aggressive", "anxious", "ominous", "menacing", "frantic", "chaotic",
              "agitated", "violent", "nervous", "threatening", "furious", "restless"},
}
OPPOSITES = {"positive": "negative", "negative": "positive", "calm": "tense", "tense": "calm"}

KEY_RE = re.compile(r"\b([A-G])\s*(#|b|♯|♭|sharp|flat)?\s*(major|minor|maj|min|m)?\b")
# Qwen sometimes answers in Italian when the visitor writes in Italian, but
# Stable Audio 3 understands English: translate instrument names, drop the rest.
IT_INSTRUMENTS = {
    "pianoforte": "piano", "violino": "violin", "violini": "violins", "violoncello": "cello",
    "chitarra": "guitar", "chitarra acustica": "acoustic guitar", "flauto": "flute", "arpa": "harp",
    "archi": "strings", "organo": "organ", "fisarmonica": "accordion", "campane": "bells",
    "campanelli": "chimes", "batteria": "drums", "contrabbasso": "double bass", "clarinetto": "clarinet",
    "tromba": "trumpet", "sassofono": "saxophone", "viola": "viola", "fagotto": "bassoon",
    "corno": "french horn", "percussioni": "percussion", "sintetizzatore": "synthesizer",
    "celesta": "celesta", "carillon": "music box", "mandolino": "mandolin",
    "flauto traverso": "flute", "pianoforte a coda": "grand piano", "chitarra classica": "classical guitar",
    "chitarra elettrica": "electric guitar", "basso elettrico": "electric bass", "quartetto d'archi": "string quartet",
}
IT_WORDS = {"e", "il", "lo", "la", "gli", "le", "di", "del", "della", "che", "con", "un", "una", "per",
            "molto", "suono", "suoni", "lento", "lenta", "calmo", "calma", "dolce", "morbido", "morbida",
            "malinconico", "malinconica", "meloso", "caldo", "calda", "freddo", "leggero", "leggera",
            "profondo", "sereno", "triste", "allegro", "nostalgico", "nostalgica",
            "acustica", "acustico", "acustici", "ritmico", "ritmica", "ritmiche", "intenso", "intensa",
            "ambientale", "elettronica", "elettronico", "batteria", "basso"}


def looks_italian(text: str) -> bool:
    return bool(set(_tokens(text)) & IT_WORDS)


STOP_TAIL = {"a", "an", "the", "and", "or", "with", "of", "to", "in", "on", "by", "for", "like", "as"}


# ----------------------------------------------------------------- helpers
def _clean(text, limit=120) -> str:
    if not isinstance(text, str):
        return ""
    text = re.sub(r"\s+", " ", text).strip().strip('"').strip()
    return text[:limit].rstrip(" ,;.")


def _mood_groups(words) -> set[str]:
    groups = set()
    for w in words:
        for g, vocab in MOOD_GROUPS.items():
            if w in vocab:
                groups.add(g)
    return groups


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z]+", text.lower())


def coherent_mood(raw) -> list[str]:
    """Keep the first emotional direction; drop adjectives from the opposite one."""
    if isinstance(raw, str):
        items = re.split(r",|/| and |;", raw)
    elif isinstance(raw, list):
        items = [str(x) for x in raw]
    else:
        items = []
    kept, groups = [], set()
    for item in items:
        word = _clean(item, 30).lower()
        if not word or word in kept or looks_italian(word):
            continue
        g = _mood_groups(_tokens(word))
        if any(OPPOSITES[x] in groups for x in g):
            continue
        groups |= g
        kept.append(word)
        if len(kept) == 3:
            break
    return kept


def conflicts_with(text: str, mood_words: list[str]) -> bool:
    groups = _mood_groups(_tokens(" ".join(mood_words)))
    return any(OPPOSITES[g] in groups for g in _mood_groups(_tokens(text)))


def normalize_key(raw) -> str | None:
    if not isinstance(raw, str):
        return None
    m = KEY_RE.search(raw)
    if not m and len(raw.strip()) <= 12:            # e.g. "d minor"
        m = KEY_RE.search(raw.strip()[:1].upper() + raw.strip()[1:])
    if not m:
        return None
    note = m.group(1).upper()
    acc = (m.group(2) or "").lower()
    acc = "#" if acc in ("#", "♯", "sharp") else ("b" if acc in ("b", "♭", "flat") else "")
    quality = (m.group(3) or "").lower()
    rest = raw[m.end():].lower()
    if quality in ("min", "m") or (not quality and "minor" in rest):
        quality = "minor"
    elif quality in ("maj", "major") or (not quality and "major" in rest):
        quality = "major"
    else:
        quality = "minor"
    return f"{note}{acc} {quality}"


def short_phrase(text, max_words: int = 12) -> str:
    """First clause of a free-text answer, without filler, at most `max_words` words."""
    text = _clean(text, 400)
    if not text:
        return ""
    text = re.split(r"[.;:!?]", text)[0]
    text = re.sub(r"^(this|the)\s+(layer|zone|music|sound|texture)\s+(has|is|sounds|features)\s+(a|an)?\s*",
                  "", text, flags=re.I)
    words = text.split()[:max_words]
    while words and words[-1].lower().strip(",") in STOP_TAIL:
        words.pop()
    text = " ".join(words).strip(" ,")
    return text[:1].lower() + text[1:] if text else ""


def _clean_list(raw, limit=4) -> list[str]:
    if isinstance(raw, str):
        raw = re.split(r",| and ", raw)
    if not isinstance(raw, list):
        return []
    out = []
    for x in raw:
        s = _clean(str(x), 40).lower()
        s = IT_INSTRUMENTS.get(s, s)
        if looks_italian(s):
            continue
        if s and s.lower() not in (o.lower() for o in out):
            out.append(s)
        if len(out) == limit:
            break
    return out


def _join(items: list[str]) -> str:
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def parse_json(text: str):
    if not text:
        return None
    text = text.strip().replace("```json", "").replace("```", "")
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    chunk = text[start:end + 1]
    for candidate in (chunk, re.sub(r",\s*([}\]])", r"\1", chunk)):
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            continue
    return None


def describe_features(f: dict | None, with_size: bool = False) -> str:
    """Turn analyze.js numbers (0..1) into words the language model can use."""
    f = f or {}
    def lvl(v, lo, mid, hi):
        v = float(v if isinstance(v, (int, float)) else 0.5)
        return lo if v < 0.36 else (hi if v > 0.64 else mid)
    parts = [
        lvl(f.get("bright"), "dim, low light", "medium light", "bright"),
        lvl(f.get("warm"), "cool colours", "neutral colours", "warm colours"),
        lvl(f.get("sat"), "muted colours", "some colour", "vivid colours"),
        lvl(f.get("open"), "enclosed", "partly open", "open and spacious"),
        lvl(f.get("detail"), "sparse and bare", "some objects", "full of objects and details"),
    ]
    if with_size and isinstance(f.get("volume"), (int, float)):
        v = f["volume"]
        parts.append("small room" if v < 60 else ("medium-sized room" if v < 300 else "large hall"))
    return ", ".join(parts)


# ---------------------------------------------------------------- fallback
def fallback_identity(space: dict) -> dict:
    b, w = float(space.get("bright", 0.5)), float(space.get("warm", 0.5))
    if b >= 0.5 and w >= 0.5:
        mood, key = ["warm", "hopeful"], "D major"
    elif b < 0.5 and w >= 0.5:
        mood, key = ["nostalgic", "tender"], "D minor"
    elif b >= 0.5:
        mood, key = ["airy", "serene"], "A major"
    else:
        mood, key = ["mysterious", "nocturnal"], "E minor"
    return {
        "genre": "ambient cinematic",
        "mood": mood,
        "key": key,
        "bpm": int(round(60 + b * 24)),
        "instruments": ["soft pads", "felt piano"],
        "texture": "spacious reverb",
    }


def fallback_layer(f: dict | None, idx: int) -> dict:
    f = f or {}
    bright, warm, sat = (float(f.get(k, 0.5)) for k in ("bright", "warm", "sat"))
    if warm >= 0.55:
        inst = ["felt piano", "warm cello"]
    elif warm <= 0.45:
        inst = ["glassy synth pad", "bowed vibraphone"]
    else:
        inst = ["electric piano", "soft strings"]
    if bright > 0.6:
        inst.append("glockenspiel")
    if sat > 0.6:
        inst.append("kalimba")
    energy = "low" if float(f.get("detail", 0.4)) < 0.5 else "medium"
    return {"title": f"Zona {idx + 1}", "instruments": inst, "texture": "", "energy": energy}


# ----------------------------------------------------------------- prompts
def build_prompt(identity: dict, layer: dict, memory_hint: str = "") -> str:
    inst = _join(layer.get("instruments") or identity.get("instruments") or [])
    mood = _join(identity["mood"])
    sentences = [f"{identity['genre'][:1].upper()}{identity['genre'][1:]} instrumental, {mood}"]
    if inst:
        sentences.append(f"{inst[:1].upper()}{inst[1:]}" + (f", {layer['texture']}" if layer.get("texture") else ""))
    if identity.get("texture"):
        sentences.append(identity["texture"][:1].upper() + identity["texture"][1:])
    if memory_hint:
        sentences.append(memory_hint)
    sentences.append(f"{layer.get('energy', 'low').capitalize()} energy, key of {identity['key']}, {identity['bpm']} BPM")
    return ". ".join(s.rstrip(". ") for s in sentences) + ". " + TAGS


# --------------------------------------------------------------- composer
class Composer:
    def __init__(self, model_id: str = DEFAULT_VLM, enabled: bool = True):
        self.model_id = model_id
        self.enabled = enabled
        self.last_error: str | None = None

    def available(self) -> bool:
        if not self.enabled:
            return False
        try:
            import mlx_vlm  # noqa: F401
            return True
        except Exception:
            return False

    # Global identity --------------------------------------------------
    def _identity_prompt(self, memory: str, space: dict, has_image: bool) -> str:
        look = "The image shows the place, rendered as a cloud of coloured dots. " if has_image else ""
        mem = (f'The visitor wrote this about the place (it may be in Italian): "{memory}"\n'
               "The visitor's words are the MOST IMPORTANT input: when they disagree with the image, follow the words.\n"
               if memory else "The visitor wrote nothing: read the mood from the place itself.\n")
        return (
            "You are the music director of an installation where people walk inside a 3D-scanned place "
            "while instrumental music plays. " + look + "\n" + mem +
            f"Measured qualities of the space: {describe_features(space, with_size=True)}.\n\n"
            "Choose ONE coherent musical identity for the whole place. Pick a single emotional direction: "
            "never combine opposite feelings (such as happy and sad, or calm and aggressive). "
            "Use specific musical words. Instrumental only, no vocals. Write every value in English.\n\n"
            "Reply with JSON only, with exactly these keys (replace the <...> placeholders):\n"
            '{"genre": "<music genre>", "mood": ["<adjective>", "<adjective>"], "key": "<note> <major or minor>", '
            '"bpm": <number>, "instruments": ["<instrument>", "<instrument>", "<instrument>"], '
            '"texture": "<production and sound design, at most 8 words>"}'
        )

    def _layer_prompt(self, memory: str, identity: dict, features: dict, has_image: bool) -> str:
        look = ("The image shows one zone of the place, seen in four directions, rendered as coloured dots.\n"
                if has_image else "")
        mem = f'The visitor wrote (most important): "{memory}"\n' if memory else ""
        return (
            "Same installation. " + look + mem +
            f"The whole place already has this musical identity, which you must keep: genre {identity['genre']}; "
            f"mood {', '.join(identity['mood'])}; key {identity['key']}; {identity['bpm']} BPM.\n"
            f"Qualities of this zone: {describe_features(features)}.\n\n"
            "Describe the musical layer that plays in this zone. It is heard together with the layers of the "
            "other zones, so it must belong to the same piece and keep the same mood. "
            "Choose 2 or 3 instruments that suit this zone's colours and light.\n"
            "Write the title in Italian. Write instruments, texture and energy in English.\n\n"
            "Reply with JSON only, with exactly these keys (replace the <...> placeholders):\n"
            '{"title": "<Italian name for the zone, 2-4 words>", "instruments": ["<instrument>", "<instrument>"], '
            '"texture": "<how this layer sounds, at most 8 words>", "energy": "<low, medium or high>"}'
        )

    def _validate_identity(self, raw, space: dict) -> dict:
        fb = fallback_identity(space)
        raw = raw if isinstance(raw, dict) else {}
        mood = coherent_mood(raw.get("mood")) or fb["mood"]
        try:
            bpm = int(round(float(raw.get("bpm"))))
        except (TypeError, ValueError):
            bpm = fb["bpm"]
        genre = _clean(raw.get("genre"), 48).lower()
        texture = short_phrase(raw.get("texture"), 10)
        if texture and (conflicts_with(texture, mood) or looks_italian(texture)
                        or "<" in texture or "dots" in texture):
            texture = ""
        return {
            "genre": genre if genre and "<" not in genre else fb["genre"],
            "mood": mood,
            "key": normalize_key(raw.get("key")) or fb["key"],
            "bpm": max(50, min(140, bpm)),
            "instruments": [i for i in _clean_list(raw.get("instruments")) if "<" not in i] or fb["instruments"],
            "texture": texture,
        }

    def _validate_layer(self, raw, identity: dict, features: dict, idx: int) -> dict:
        fb = fallback_layer(features, idx)
        raw = raw if isinstance(raw, dict) else {}
        texture = short_phrase(raw.get("texture"), 12)
        if texture and (conflicts_with(texture, identity["mood"]) or looks_italian(texture) or "<" in texture):
            texture = ""
        energy = _clean(raw.get("energy"), 10).lower()
        title = _clean(raw.get("title"), 40)
        return {
            "title": title if title and "<" not in title else fb["title"],
            "instruments": [i for i in _clean_list(raw.get("instruments"), 3) if "<" not in i] or fb["instruments"],
            "texture": texture,
            "energy": energy if energy in ("low", "medium", "high") else fb["energy"],
        }

    def compose(self, memory: str, space: dict, anchors: list[dict], images: dict[str, Path],
                on_progress=None, should_stop=None) -> dict:
        """Return {identity, layers: {anchor_id: {...,'prompt'}}, source, seconds, warning}."""
        memory = _clean(memory, 600)
        t0 = time.time()
        warnings: list[str] = []
        identity, layers, source = None, {}, "fallback"

        if self.available():
            try:
                identity, layers, warnings = self._compose_vlm(memory, space, anchors, images,
                                                               on_progress, should_stop)
                source = "qwen-vl"
            except Cancelled:
                raise
            except Exception as err:                      # model missing, out of memory, ...
                self.last_error = str(err)
                warnings.append(f"Qwen-VL non disponibile ({err.__class__.__name__}): prompt dal solo spazio")
                print(f"[composer] {warnings[-1]}: {err}", flush=True)
        elif self.enabled:
            warnings.append("mlx-vlm non installato: prompt dal solo spazio")

        if identity is None:
            identity = fallback_identity(space)
            layers = {a["id"]: fallback_layer(a.get("features"), i) for i, a in enumerate(anchors)}
            # Without a language model the visitor's words go straight into the prompt.
            hint = f"Inspired by: {memory}" if memory else ""
            for a in anchors:
                layers[a["id"]]["prompt"] = build_prompt(identity, layers[a["id"]], hint)
        else:
            for a in anchors:
                layers[a["id"]]["prompt"] = build_prompt(identity, layers[a["id"]])

        return {"identity": identity, "layers": layers, "source": source,
                "seconds": round(time.time() - t0, 1), "warning": "; ".join(warnings) or None}

    def _compose_vlm(self, memory, space, anchors, images, on_progress, should_stop):
        import mlx.core as mx
        from mlx_vlm import load, generate
        from mlx_vlm.prompt_utils import apply_chat_template
        from mlx_vlm.utils import load_config

        def step(msg: str) -> None:
            if should_stop and should_stop():
                raise Cancelled()
            if on_progress:
                on_progress(msg)

        step("Carico Qwen2.5-VL...")
        model, processor = load(self.model_id)
        config = load_config(self.model_id)

        def ask(text: str, image: Path | None, max_tokens: int):
            n = 1 if image else 0
            formatted = apply_chat_template(processor, config, text, num_images=n)
            try:
                result = generate(model, processor, formatted, [str(image)] if image else None,
                                  max_tokens=max_tokens, temperature=0.2, verbose=False)
            finally:
                mx.clear_cache()
            return str(getattr(result, "text", result)).strip()

        warnings = []
        try:
            # 1. One identity for the whole place: if this fails, everything falls back.
            step("Leggo lo spazio e il ricordo...")
            g_img = images.get("global")
            raw = ask(self._identity_prompt(memory, space, bool(g_img)), g_img, 200)
            print(f"[composer] identity raw: {raw}", flush=True)
            identity = self._validate_identity(parse_json(raw), space)

            # 2. One layer per anchor: a failure only affects that anchor.
            layers = {}
            for i, a in enumerate(anchors):
                step(f"Compongo la zona {i + 1}/{len(anchors)}...")
                feats = a.get("features") or {}
                img = images.get(a["id"])
                try:
                    raw = ask(self._layer_prompt(memory, identity, feats, bool(img)), img, 140)
                    print(f"[composer] {a['id']} raw: {raw}", flush=True)
                    layers[a["id"]] = self._validate_layer(parse_json(raw), identity, feats, i)
                except Exception as err:
                    print(f"[composer] {a['id']} failed: {err}", flush=True)
                    warnings.append(f"zona {i + 1} senza Qwen-VL")
                    layers[a["id"]] = fallback_layer(feats, i)
            return identity, layers, warnings
        finally:
            # Free the vision model before audio generation (8 GB Macs need the room).
            del model, processor
            gc.collect()
            mx.clear_cache()


class Cancelled(Exception):
    """The session was stopped while it was being composed."""
