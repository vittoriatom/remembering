"""From the place to coherent Stable Audio 3 prompts.

Inputs (sent by the web client):
  - the visitor's text (memory / musical directions): the strongest input;
  - views of the 3D space rendered as dots (one overview + one per anchor);
  - colour/space features measured by src/analyze.js (and YOLO object titles).

Qwen2.5-VL (via mlx-vlm, as in stable-audio-3/optimized/mlx/image_to_music.py)
reads the images and the text in two steps:
  1. one musical identity for the whole place (genre, single mood, key, BPM);
  2. one distinct layer per anchor that fits that identity without repeating
     the exact same instruments or conflicting with the emotional direction.
The answers are JSON, validated here, and the final prompts are assembled by
code, so every anchor shares the same genre, mood, key and tempo and no prompt
mixes opposite moods (e.g. "happy" and "sad").

If the vision model is unavailable, a deterministic fallback builds the
prompts from both the visitor's memory text and the measured space features.
"""
from __future__ import annotations

import gc
import json
import re
import time
import unicodedata
from pathlib import Path

DEFAULT_VLM = "mlx-community/Qwen2.5-VL-3B-Instruct-4bit"

TAGS = "TrackType: Music, VocalType: Instrumental"

# Mood words grouped by emotional direction. Words from opposite groups never
# end up in the same prompt.
MOOD_GROUPS = {
    "positive": {"happy", "joyful", "cheerful", "uplifting", "euphoric", "playful", "hopeful",
                 "triumphant", "bright", "sunny", "festive", "exuberant", "carefree", "jubilant",
                 "upbeat", "lively", "radiant", "optimistic", "merry", "blissful"},
    "negative": {"sad", "melancholic", "melancholy", "gloomy", "somber", "sombre", "sorrowful",
                 "mournful", "dark", "despairing", "bleak", "grieving", "tragic", "bitter",
                 "desolate", "haunting", "eerie", "lonely", "wistful", "nostalgic"},
    "calm": {"calm", "serene", "peaceful", "relaxed", "tranquil", "gentle", "still", "meditative",
             "soothing", "placid", "restful", "quiet", "soft", "dreamy"},
    "tense": {"tense", "aggressive", "anxious", "ominous", "menacing", "frantic", "chaotic",
              "agitated", "violent", "nervous", "threatening", "furious", "restless", "intense"},
}
OPPOSITES = {"positive": "negative", "negative": "positive", "calm": "tense", "tense": "calm"}

# Bilingual IT/EN emotional cues (exact tokens + stems so Italian inflections
# like felici/felice, primaverile/primavera, rilassante/rilassati always match).
MEMORY_EXACT = {
    "positive": {"sole", "amore", "gioia", "festa", "feste", "fun", "joy", "love", "sun", "glad", "bliss"},
    "negative": {"buio", "buia", "notte", "solo", "sola", "vuoto", "vuota", "cupo", "cupa", "sad", "dark", "cold", "rain", "fear", "grief"},
    "high_energy": {"rock", "funk", "disco", "jazz", "party", "fast", "corsa"},
    "low_energy": {"pace", "calma", "calmo", "lento", "lenta", "sonno", "quiete", "calm", "slow", "soft", "still", "quiet"},
}
MEMORY_STEMS = {
    "positive": (
        "felic", "gioi", "allegr", "primaver", "estiv", "estat", "solegg", "solare",
        "festos", "festegg", "sorris", "sorrid", "risat", "rider", "spensierat",
        "eufor", "entusiasm", "innamorat", "vivac", "colorat", "vacanz", "divertent",
        "ottimist", "luminos", "raggiant", "meravigli", "bellissim", "content", "splendid",
        "piacevol", "happ", "cheer", "sunn", "summer", "spring", "laugh", "smil",
        "playful", "festiv", "upbeat", "uplift", "wonderful", "delight", "bright", "celebrat",
    ),
    "negative": (
        "trist", "malincon", "nostalg", "dolor", "piang", "lacrim", "ombr", "paur",
        "spavent", "ansi", "angosci", "tension", "inquiet", "fredd", "solitudin",
        "abbandon", "lugubr", "tempest", "incubo", "perdit", "rimpiant", "pioggi",
        "grigi", "invern", "melanchol", "anxio", "lonel", "gloom", "eerie", "haunt",
        "somber", "mourn", "sorrow", "bleak", "horror", "storm", "empty",
    ),
    "high_energy": (
        "balla", "danz", "correr", "energ", "ritm", "veloc", "dinamic", "vivac",
        "caotic", "esplosiv", "frenetic", "moviment", "batteri", "percussion",
        "funky", "danc", "livel", "groov", "driv", "vibran", "excit", "electr", "intens",
    ),
    "low_energy": (
        "silenzi", "respir", "dorm", "medit", "immobil", "sospes", "dolc", "legger",
        "soffus", "tranquill", "ripos", "rilass", "notturn", "seren", "peace",
        "sleep", "gentl", "ambient", "sooth", "relax", "placid",
    ),
}

KEY_RE = re.compile(r"\b([A-G])\s*(#|b|♯|♭|sharp|flat)?\s*(major|minor|maj|min|m|maggiore|minore)?\b", re.I)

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
    "marimba": "marimba", "vibrafono": "vibraphone", "ukulele": "ukulele",
}
IT_WORDS = {"e", "il", "lo", "la", "gli", "le", "di", "del", "della", "che", "con", "un", "una", "per",
            "molto", "suono", "suoni", "lento", "lenta", "calmo", "calma", "dolce", "morbido", "morbida",
            "malinconico", "malinconica", "meloso", "caldo", "calda", "freddo", "leggero", "leggera",
            "profondo", "sereno", "triste", "allegro", "nostalgico", "nostalgica",
            "acustica", "acustico", "acustici", "ritmico", "ritmica", "ritmiche", "intenso", "intensa",
            "ambientale", "elettronica", "elettronico", "batteria", "basso"}

# Distinct instrument palettes used to guarantee musical variety across anchors
# when the small VLM tries to repeat the same instruments on every zone.
LAYER_PALETTES = {
    "positive": [
        ["acoustic guitar", "marimba", "light shaker"],
        ["bright Rhodes piano", "warm bass", "brushed drums"],
        ["pizzicato strings", "glockenspiel", "flute"],
        ["ukulele", "kalimba", "hand percussion"],
    ],
    "energetic": [
        ["rhythmic acoustic guitar", "snappy drums", "electric bass"],
        ["bright brass", "electric piano", "percussion"],
        ["plucked synths", "marimba", "driving bass"],
        ["funky guitar", "vibraphone", "tight hi-hats"],
    ],
    "negative": [
        ["felt piano", "warm cello"],
        ["bowed strings", "deep bass drone"],
        ["muted acoustic guitar", "clarinet"],
        ["ambient synth pad", "distant timpani"],
    ],
    "calm": [
        ["felt piano", "harp"],
        ["warm synth pad", "soft flute"],
        ["vibraphone", "gentle cello"],
        ["nylon guitar", "celesta"],
    ],
}

GENERIC_DARK_GENRES = {"classical", "ambient", "ambient cinematic", "cinematic", "orchestral", "chamber music"}

STOP_TAIL = {
    "a", "an", "the", "and", "or", "with", "of", "to", "in", "on", "by", "for", "like", "as",
    "creating", "blending", "playing", "adding", "making", "giving", "using", "featuring",
    "building", "flowing", "leaving", "bringing", "weaving",
}
BAD_TITLE_WORDS = {"melody", "melodic", "music", "track", "layer", "zone", "sound", "ambient", "schatten", "sonnen", "posauna"}


# ----------------------------------------------------------------- helpers
def _strip_accents(text: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFD", text) if unicodedata.category(ch) != "Mn")


def _clean(text, limit=120) -> str:
    if not isinstance(text, str):
        return ""
    text = re.sub(r"\s+", " ", text).strip().strip('"').strip()
    return text[:limit].rstrip(" ,;.")


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z]+", _strip_accents(text).lower())


def looks_italian(text: str) -> bool:
    return bool(set(_tokens(text)) & IT_WORDS)


def _mood_groups(words) -> set[str]:
    groups = set()
    for w in words:
        for g, vocab in MOOD_GROUPS.items():
            if w in vocab:
                groups.add(g)
    return groups


def _count_cues(toks: set[str], group: str) -> int:
    exact = MEMORY_EXACT[group]
    stems = MEMORY_STEMS[group]
    return sum(1 for t in toks if t in exact or any(t.startswith(st) for st in stems))


def detect_memory_signal(memory: str) -> dict:
    """Extract valence, arousal and any explicit key/genre hints from IT/EN text."""
    toks = set(_tokens(memory or ""))
    pos_hits = _count_cues(toks, "positive")
    neg_hits = _count_cues(toks, "negative")
    hi_hits = _count_cues(toks, "high_energy")
    lo_hits = _count_cues(toks, "low_energy")

    valence = None
    if pos_hits > neg_hits:
        valence = "positive"
    elif neg_hits > pos_hits:
        valence = "negative"

    arousal = None
    if hi_hits > lo_hits:
        arousal = "high"
    elif lo_hits > hi_hits:
        arousal = "low"

    explicit_quality = None
    if toks & {"minore", "minor"}:
        explicit_quality = "minor"
    elif toks & {"maggiore", "major"}:
        explicit_quality = "major"

    explicit_classical = bool(toks & {"classica", "classico", "classical", "ambient", "orchestra", "orchestrale"})
    return {
        "valence": valence,
        "arousal": arousal,
        "explicit_quality": explicit_quality,
        "explicit_classical": explicit_classical,
    }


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


def conflicts_with(text: str, mood_words: list[str], key: str = "") -> bool:
    groups = _mood_groups(_tokens(" ".join(mood_words)))
    # A major key with a non-negative mood (e.g. "serene, romantic") should also
    # reject overtly sad/melancholic layer descriptions.
    if "major" in (key or "").lower() and "negative" not in groups:
        groups.add("positive")
    return any(OPPOSITES[g] in groups for g in _mood_groups(_tokens(text)))


def normalize_key(raw, prefer_major: bool = False) -> str | None:
    if not isinstance(raw, str):
        return None
    m = KEY_RE.search(raw)
    if not m:
        return None
    note = m.group(1).upper()
    acc = (m.group(2) or "").lower()
    acc = "#" if acc in ("#", "♯", "sharp") else ("b" if acc in ("b", "♭", "flat") else "")
    quality = (m.group(3) or "").lower()
    rest = raw[m.end():].lower()
    if quality in ("min", "m", "minor", "minore") or (not quality and ("minor" in rest or "minore" in rest)):
        quality = "minor"
    elif quality in ("maj", "major", "maggiore") or (not quality and ("major" in rest or "maggiore" in rest)):
        quality = "major"
    else:
        quality = "major" if prefer_major else "minor"
    return f"{note}{acc} {quality}"


def _force_key_quality(key: str, quality: str) -> str:
    parts = (key or "D major").split()
    note = parts[0] if parts else "D"
    return f"{note} {quality}"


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
def fallback_identity(space: dict, memory: str = "") -> dict:
    b, w = float(space.get("bright", 0.5)), float(space.get("warm", 0.5))
    sig = detect_memory_signal(memory)

    if sig["valence"] == "positive":
        if sig["arousal"] == "high":
            return {
                "genre": "upbeat indie pop",
                "mood": ["joyful", "lively"],
                "key": "G major" if w >= 0.5 else "F major",
                "bpm": 116,
                "instruments": ["acoustic guitar", "marimba", "brushed drums"],
                "texture": "crisp sunny groove",
            }
        if sig["arousal"] == "low":
            return {
                "genre": "warm acoustic folk",
                "mood": ["hopeful", "serene"],
                "key": "C major",
                "bpm": 86,
                "instruments": ["acoustic guitar", "soft piano", "harp"],
                "texture": "sunlit warm resonance",
            }
        return {
            "genre": "upbeat acoustic folk",
            "mood": ["joyful", "sunny"],
            "key": "D major" if w >= 0.5 else "G major",
            "bpm": int(round(102 + b * 14)),
            "instruments": ["acoustic guitar", "bright Rhodes piano", "light percussion"],
            "texture": "warm lively rhythm",
        }

    if sig["valence"] == "negative":
        if sig["arousal"] == "high":
            return {
                "genre": "dark cinematic rock",
                "mood": ["tense", "dramatic"],
                "key": "E minor",
                "bpm": 110,
                "instruments": ["bowed cello", "muted electric guitar", "deep drums"],
                "texture": "driving shadowy pulse",
            }
        return {
            "genre": "intimate neoclassical",
            "mood": ["melancholic", "tender"],
            "key": "D minor" if w >= 0.5 else "A minor",
            "bpm": int(round(62 + b * 14)),
            "instruments": ["felt piano", "warm cello", "soft strings"],
            "texture": "close intimate reverb",
        }

    if sig["arousal"] == "high":
        return {
            "genre": "groovy nu-jazz",
            "mood": ["lively", "playful"],
            "key": "F major",
            "bpm": 112,
            "instruments": ["electric piano", "upright bass", "brushed drums"],
            "texture": "warm rhythmic bounce",
        }

    if sig["arousal"] == "low":
        return {
            "genre": "warm acoustic ambient",
            "mood": ["calm", "peaceful"],
            "key": "C major" if w >= 0.45 else "A major",
            "bpm": 68,
            "instruments": ["felt piano", "harp", "soft synth pad"],
            "texture": "gentle airy sustain",
        }

    if b >= 0.5 and w >= 0.5:
        mood, key, genre, bpm = ["warm", "hopeful"], "D major", "warm acoustic folk", int(round(82 + b * 18))
    elif b < 0.5 and w >= 0.5:
        mood, key, genre, bpm = ["nostalgic", "tender"], "D minor", "intimate neoclassical", int(round(64 + b * 16))
    elif b >= 0.5:
        mood, key, genre, bpm = ["airy", "serene"], "A major", "dreamy indie ambient", int(round(76 + b * 16))
    else:
        mood, key, genre, bpm = ["mysterious", "nocturnal"], "E minor", "ambient cinematic", int(round(60 + b * 16))
    return {
        "genre": genre,
        "mood": mood,
        "key": key,
        "bpm": bpm,
        "instruments": ["soft pads", "felt piano"],
        "texture": "spacious reverb",
    }


def _palette_for(identity: dict) -> list[list[str]]:
    groups = _mood_groups(_tokens(" ".join(identity.get("mood") or [])))
    bpm = int(identity.get("bpm", 80))
    if "positive" in groups:
        return LAYER_PALETTES["energetic"] if bpm >= 108 else LAYER_PALETTES["positive"]
    if "negative" in groups or "tense" in groups:
        return LAYER_PALETTES["negative"]
    if bpm >= 105:
        return LAYER_PALETTES["energetic"]
    return LAYER_PALETTES["calm"]


def _default_energy_for(identity: dict, f: dict | None) -> str:
    groups = _mood_groups(_tokens(" ".join(identity.get("mood") or [])))
    bpm = int(identity.get("bpm", 80))
    detail = float((f or {}).get("detail", 0.4))
    if bpm >= 108 or ("positive" in groups and "calm" not in groups and detail >= 0.45):
        return "high" if detail >= 0.55 or bpm >= 114 else "medium"
    if "positive" in groups or bpm >= 90:
        return "medium"
    return "low" if detail < 0.5 else "medium"


def fallback_layer(f: dict | None, idx: int, identity: dict | None = None, anchor_title: str = "") -> dict:
    f = f or {}
    if identity:
        palette = _palette_for(identity)
        inst = list(palette[idx % len(palette)])
        energy = _default_energy_for(identity, f)
    else:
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
    title = _clean(anchor_title, 40) or f"Zone {idx + 1}"
    return {"title": title, "instruments": inst, "texture": "", "energy": energy}


# ----------------------------------------------------------------- prompts
def _is_redundant_phrase(phrase: str, existing: str) -> bool:
    pt = set(_tokens(phrase)) - STOP_TAIL
    if not pt:
        return True
    et = set(_tokens(existing))
    return len(pt - et) == 0


def build_prompt(identity: dict, layer: dict, memory_hint: str = "") -> str:
    inst = _join(layer.get("instruments") or identity.get("instruments") or [])
    mood = _join(identity["mood"])
    key = identity["key"]
    energy = layer.get("energy", "medium").lower()
    bpm = identity["bpm"]

    groups = _mood_groups(_tokens(" ".join(identity["mood"])))
    feel = ""
    if "positive" in groups and "major" in key.lower():
        feel = ", bright major-key harmony" + (", lively rhythm" if energy in ("medium", "high") else "")
    elif "negative" in groups and "minor" in key.lower():
        feel = ", minor-key harmony"

    lead = f"{identity['genre'][:1].upper()}{identity['genre'][1:]} instrumental in {key}, {mood}{feel}"
    sentences = [lead]
    so_far = lead

    if inst:
        layer_tex = layer.get("texture") or ""
        if layer_tex and not _is_redundant_phrase(layer_tex, so_far):
            s = f"{inst[:1].upper()}{inst[1:]}, {layer_tex}"
        else:
            s = f"{inst[:1].upper()}{inst[1:]}"
        sentences.append(s)
        so_far += " " + s

    id_tex = identity.get("texture") or ""
    if id_tex and not _is_redundant_phrase(id_tex, so_far):
        sentences.append(id_tex[:1].upper() + id_tex[1:])

    if memory_hint:
        sentences.append(memory_hint)

    # Keep "{Low|Medium|High} energy" intact: src/audioClient.js parses it to drive dot wave motion.
    sentences.append(f"{energy.capitalize()} energy, key of {key}, {bpm} BPM")
    return ". ".join(s.rstrip(". ") for s in sentences) + ". " + TAGS


# --------------------------------------------------------------- composer
class Composer:
    def __init__(self, model_id: str = DEFAULT_VLM, enabled: bool = True, keep_loaded: bool = False):
        self.model_id = model_id
        self.enabled = enabled
        self.keep_loaded = keep_loaded
        self._model = None
        self._processor = None
        self._config = None
        self.last_error: str | None = None

    def available(self) -> bool:
        if not self.enabled:
            return False
        try:
            import mlx_vlm  # noqa: F401
            return True
        except Exception:
            return False

    def preload(self) -> None:
        """Load Qwen-VL weights once at server startup when RAM allows keeping them resident."""
        if not self.keep_loaded or not self.available() or self._model is not None:
            return
        t0 = time.time()
        try:
            from mlx_vlm import load
            from mlx_vlm.utils import load_config
            print(f"[composer] preloading {self.model_id} ...", flush=True)
            self._model, self._processor = load(self.model_id)
            self._config = load_config(self.model_id)
            print(f"[composer] ready in {time.time() - t0:.1f}s", flush=True)
        except Exception as err:
            self.last_error = str(err)
            print(f"[composer] preload skipped ({err.__class__.__name__}: {err})", flush=True)

    # Single combined prompt (identity + all anchor layers in ONE VLM call) ----
    def _combined_prompt(self, memory: str, space: dict, anchors: list[dict],
                         has_image: bool, signal: dict) -> str:
        look = "The image shows the remembered place rendered as coloured dots. " if has_image else ""
        mem = (f'Visitor memory (may be in Italian): "{memory}"\n'
               "Follow the visitor's emotional tone FIRST and faithfully.\n"
               if memory else "The visitor wrote nothing: read the mood from the space itself.\n")

        guidance = ""
        if signal["valence"] == "positive" and signal["arousal"] == "low":
            guidance = (
                "IMPORTANT: The memory is HAPPY and RELAXED / PEACEFUL. Choose a MAJOR key "
                "(e.g. C major, G major, D major, F major), warm joyful-yet-gentle mood words "
                "(e.g. happy, sunny, peaceful — NEVER melancholic or sad!), a sunlit acoustic genre "
                "(such as warm acoustic folk, gentle bossa nova, sunny indie acoustic), and a gentle tempo (80-98 BPM).\n"
            )
        elif signal["valence"] == "positive":
            guidance = (
                "IMPORTANT: The memory is HAPPY / POSITIVE. Choose a MAJOR key "
                "(e.g. C major, G major, D major, F major), uplifting/joyful mood words (NEVER melancholic or sad!), "
                "a fitting lively genre (upbeat acoustic folk, sunny bossa nova, warm indie pop, playful jazz, bright orchestral pop), "
                "and a brisk tempo (95-126 BPM).\n"
            )
        elif signal["valence"] == "negative":
            guidance = (
                "IMPORTANT: The memory is SAD / DARK / NOSTALGIC. Choose a MINOR key and fitting "
                "mood/genre (neoclassical, dark cinematic, post-rock, moody jazz, minimalist piano).\n"
            )

        zones_desc = "\n".join(
            f'- {a["id"]} (hint: "{a.get("title") or a["id"]}"): {describe_features(a.get("features"))}'
            for a in anchors
        )
        return (
            "You are a versatile music composer scoring a personal memory inside a 3D space. "
            + look + "\n" + mem + guidance +
            f"Overall space qualities: {describe_features(space, with_size=True)}.\n"
            f"Zones to score (assign DIFFERENT instruments to each zone):\n{zones_desc}\n\n"
            "Rules:\n"
            "- Pick ONE coherent genre, mood, key (note + major/minor) and BPM shared by all zones.\n"
            "- Never mix opposite moods (e.g. happy and sad). Instrumental only, no vocals.\n"
            "- Every zone layer must use DIFFERENT instruments from the other zones while belonging to the same piece.\n"
            "- Write EVERYTHING in ENGLISH, even if the visitor's memory is in Italian.\n"
            "- Keep each 'texture' short (at most 5 words, no full sentences).\n"
            "- Reply with compact single-line JSON ONLY (no markdown, no extra text):\n"
            '{"identity":{"genre":"<specific genre>","mood":["<adj1>","<adj2>"],'
            '"key":"<note> <major or minor>","bpm":<number>,"texture":"<max 5 words>"},'
            '"layers":[{"id":"a1","instruments":["<inst1>","<inst2>"],"texture":"<max 4 words>","energy":"<low|medium|high>"}]}'
        )

    def _validate_identity(self, raw, space: dict, memory: str = "") -> dict:
        fb = fallback_identity(space, memory)
        sig = detect_memory_signal(memory)
        raw = raw if isinstance(raw, dict) else {}

        mood = coherent_mood(raw.get("mood")) or fb["mood"]
        mood_groups = _mood_groups(_tokens(" ".join(mood)))

        # Enforce emotional alignment when the visitor's memory carries a clear valence.
        if sig["valence"] == "positive":
            mood = [w for w in mood if "negative" not in _mood_groups(_tokens(w))]
            if "positive" not in _mood_groups(_tokens(" ".join(mood))):
                mood = ["joyful", "uplifting", *mood][:3]
            mood_groups = _mood_groups(_tokens(" ".join(mood)))
        elif sig["valence"] == "negative":
            mood = [w for w in mood if "positive" not in _mood_groups(_tokens(w))]
            if "negative" not in _mood_groups(_tokens(" ".join(mood))) and "tense" not in _mood_groups(_tokens(" ".join(mood))):
                mood = ["melancholic", *mood][:3]
            mood_groups = _mood_groups(_tokens(" ".join(mood)))

        prefer_major = (
            sig["explicit_quality"] == "major"
            or (sig["explicit_quality"] != "minor" and (sig["valence"] == "positive" or "positive" in mood_groups))
        )
        key = normalize_key(raw.get("key"), prefer_major=prefer_major) or fb["key"]
        if sig["explicit_quality"]:
            key = _force_key_quality(key, sig["explicit_quality"])
        elif prefer_major and "minor" in key.lower():
            key = _force_key_quality(key, "major")
        elif (sig["valence"] == "negative" or "negative" in mood_groups) and "major" in key.lower():
            key = _force_key_quality(key, "minor")

        try:
            bpm = int(round(float(raw.get("bpm"))))
        except (TypeError, ValueError):
            bpm = fb["bpm"]
        if sig["valence"] == "positive" and sig["arousal"] != "low" and bpm < 92:
            bpm = max(96, fb["bpm"])
        elif sig["arousal"] == "high" and bpm < 104:
            bpm = max(108, fb["bpm"])
        elif sig["arousal"] == "low" and bpm > 88:
            bpm = min(82, bpm)
        bpm = max(50, min(140, bpm))

        genre = _clean(raw.get("genre"), 48).lower()
        if not genre or "<" in genre or looks_italian(genre):
            genre = fb["genre"]
        # Prevent a 3B model from collapsing happy memories into somber classical/ambient.
        if (sig["valence"] == "positive" and sig["arousal"] != "low"
                and not sig["explicit_classical"] and genre in GENERIC_DARK_GENRES):
            genre = fb["genre"]

        texture = short_phrase(raw.get("texture"), 10)
        if texture and (conflicts_with(texture, mood, key) or looks_italian(texture)
                        or "<" in texture or "dots" in texture):
            texture = ""

        instruments = [i for i in _clean_list(raw.get("instruments")) if "<" not in i] or fb["instruments"]
        return {
            "genre": genre,
            "mood": mood,
            "key": key,
            "bpm": bpm,
            "instruments": instruments,
            "texture": texture,
        }

    def _validate_layer(self, raw, identity: dict, features: dict, idx: int,
                        used_instruments: list[str] | None = None,
                        used_titles: list[str] | None = None,
                        anchor_title: str = "") -> dict:
        fb = fallback_layer(features, idx, identity, anchor_title)
        raw = raw if isinstance(raw, dict) else {}
        used_inst_set = {i.lower() for i in (used_instruments or [])}
        used_title_set = {t.lower() for t in (used_titles or [])}

        texture = short_phrase(raw.get("texture"), 12)
        if texture and (conflicts_with(texture, identity["mood"], identity["key"])
                        or looks_italian(texture) or "<" in texture):
            texture = ""

        instruments = [i for i in _clean_list(raw.get("instruments"), 3) if "<" not in i] or fb["instruments"]
        # If the model repeated the exact same instrument set as earlier zones, swap to a fresh palette
        # and drop the old texture so it never mentions a swapped-out instrument.
        if used_inst_set and all(i.lower() in used_inst_set for i in instruments):
            palette = _palette_for(identity)
            for offset in range(len(palette)):
                cand = list(palette[(idx + offset) % len(palette)])
                if not all(c.lower() in used_inst_set for c in cand):
                    instruments = cand
                    texture = ""
                    break

        energy = _clean(raw.get("energy"), 10).lower()
        if energy not in ("low", "medium", "high"):
            energy = fb["energy"]
        # Keep happy upbeat pieces from dropping to sleepy low energy everywhere.
        id_groups = _mood_groups(_tokens(" ".join(identity["mood"])))
        if energy == "low" and identity["bpm"] >= 98 and ("positive" in id_groups or "calm" not in id_groups):
            energy = "medium"

        title = _clean(raw.get("title"), 40)
        tl = title.lower()
        bad_title = bool(set(_tokens(title)) & BAD_TITLE_WORDS) or any(
            sub in tl for sub in ("schatten", "sonnen", "posauna")
        )
        if not title or "<" in title or bad_title or tl in used_title_set:
            title = fb["title"]
            if title.lower() in used_title_set:
                title = f"{title} {idx + 1}"

        return {
            "title": title,
            "instruments": instruments,
            "texture": texture,
            "energy": energy,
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
                warnings.append(f"Qwen-VL not available ({err.__class__.__name__}): prompts from the place only")
                print(f"[composer] {warnings[-1]}: {err}", flush=True)
        elif self.enabled:
            warnings.append("mlx-vlm not installed: prompts from the place only")

        if identity is None:
            identity = fallback_identity(space, memory)
            layers = {
                a["id"]: fallback_layer(a.get("features"), i, identity, a.get("title", ""))
                for i, a in enumerate(anchors)
            }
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

        if self._model is None:
            step("Carico Qwen2.5-VL...")
            self._model, self._processor = load(self.model_id)
            self._config = load_config(self.model_id)
        model, processor, config = self._model, self._processor, self._config

        def ask(text: str, image: Path | None, max_tokens: int, temp: float = 0.7):
            n = 1 if image else 0
            formatted = apply_chat_template(processor, config, text, num_images=n)
            try:
                result = generate(model, processor, formatted, [str(image)] if image else None,
                                  max_tokens=max_tokens, temperature=temp, verbose=False)
            finally:
                mx.clear_cache()
            return str(getattr(result, "text", result)).strip()

        warnings = []
        signal = detect_memory_signal(memory)
        try:
            # Single combined VLM call for identity + all 2-4 anchor layers (~3-4x faster
            # than 5 sequential calls, and lets the model diversify all zones together).
            step("Composing the place and its zones...")
            use_global_img = not (memory and (signal["valence"] or signal["arousal"]))
            g_img = images.get("global") if use_global_img else None
            prompt = self._combined_prompt(memory, space, anchors, bool(g_img), signal)
            raw = ask(prompt, g_img, 320, temp=0.68)
            print(f"[composer] combined raw: {raw}", flush=True)
            parsed = parse_json(raw) or {}

            raw_id = parsed.get("identity") if isinstance(parsed.get("identity"), dict) else parsed
            identity = self._validate_identity(raw_id, space, memory)

            raw_layers = parsed.get("layers")
            by_id: dict[str, dict] = {}
            by_idx: list[dict] = []
            if isinstance(raw_layers, list):
                for item in raw_layers:
                    if isinstance(item, dict):
                        by_idx.append(item)
                        if isinstance(item.get("id"), str):
                            by_id[item["id"].strip()] = item
            elif isinstance(raw_layers, dict):
                for k, v in raw_layers.items():
                    if isinstance(v, dict):
                        by_id[str(k).strip()] = v

            layers = {}
            used_instruments: list[str] = []
            used_titles: list[str] = []
            for i, a in enumerate(anchors):
                feats = a.get("features") or {}
                a_title = a.get("title") or ""
                raw_l = by_id.get(a["id"]) or (by_idx[i] if i < len(by_idx) else None)
                layer = self._validate_layer(
                    raw_l, identity, feats, i,
                    used_instruments=used_instruments,
                    used_titles=used_titles,
                    anchor_title=a_title,
                )
                layers[a["id"]] = layer
                used_instruments.extend(layer["instruments"])
                used_titles.append(layer["title"])
            return identity, layers, warnings
        finally:
            if not self.keep_loaded:
                # Free the vision model before audio generation (8-16 GB Macs need the room).
                self._model = None
                self._processor = None
                self._config = None
                del model, processor
                gc.collect()
            mx.clear_cache()


class Cancelled(Exception):
    """The session was stopped while it was being composed."""
