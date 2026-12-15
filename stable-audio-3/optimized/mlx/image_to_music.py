
import gc
import sys
from pathlib import Path

from PIL import Image

from mlx_vlm import load, generate
from mlx_vlm.prompt_utils import apply_chat_template
from mlx_vlm.utils import load_config


# -----------------------------------------
# CONFIGURATION
# -----------------------------------------

SCRIPT_DIR = Path(__file__).resolve().parent

# Image used when you just press Enter at the prompt
DEFAULT_IMAGE = "acquario.jpeg"

# Optional: also save the generated prompt to this file (None = don't save)
SAVE_PROMPT_TO = None

MODEL = "mlx-community/Qwen2.5-VL-3B-Instruct-4bit"

MAX_TOKENS = 220
TEMPERATURE = 0.2

SYSTEM_PROMPT = """
You are an expert film composer and music producer.

Your task is to transform the emotional atmosphere of an image
into a professional music generation prompt for Stable Audio 3.

Analyze:

1. Emotional atmosphere:
   melancholy, joy, nostalgia, mystery, serenity, tension,
   wonder, solitude, romance, hope.

2. Visual characteristics:
   dominant colors, lighting, contrast, environment,
   weather, space and visual movement.

3. Musical translation:
   genre, instruments, tempo, rhythm, harmony,
   sound textures, dynamics and emotional progression.

Translate the visual atmosphere into MUSIC.
Do not describe the objects in the image.

Create a detailed and coherent English prompt.

Use specific musical terminology.
Prefer expressive and cinematic descriptions.
Avoid generic or repetitive adjectives.

The result must describe:
- Musical genre
- Emotional character
- Instrumentation
- Tempo and rhythm
- Harmonic atmosphere
- Sound design and textures
- Dynamics and progression

Music must be instrumental.
No vocals, no lyrics, no spoken words.

IMPORTANT:
Return ONLY the final music generation prompt.
No explanations, no headings, no analysis.
"""


# -----------------------------------------
# IMAGE PREPARATION
# -----------------------------------------

def resolve_image_path(image_path):

    path = Path(image_path).expanduser()

    # Relative names are looked up in the current folder, then next to this script
    if not path.is_absolute() and not path.is_file():
        path = SCRIPT_DIR / path

    path = path.resolve()

    if not path.is_file():
        raise FileNotFoundError(f"Image not found: {path}")

    return path


def ask_image_path():

    answer = input(
        f"Image file name [{DEFAULT_IMAGE}]: "
    ).strip().strip('"').strip("'")

    return answer or DEFAULT_IMAGE


def prepare_image(image_path):

    path = resolve_image_path(image_path)

    # Limit image dimensions to reduce memory usage
    with Image.open(path) as img:
        img = img.convert("RGB")
        img.thumbnail((1024, 1024))

        temp_path = Path("/tmp/sa3_music_image.jpg")
        img.save(temp_path, "JPEG", quality=90)

    return str(temp_path)


# -----------------------------------------
# MODEL
# -----------------------------------------

def create_music_prompt(image_path):

    print("Loading Vision model...", file=sys.stderr)

    model, processor = load(MODEL)
    config = load_config(MODEL)

    image = prepare_image(image_path)

    formatted_prompt = apply_chat_template(
        processor,
        config,
        SYSTEM_PROMPT,
        num_images=1
    )

    print("Analyzing image...", file=sys.stderr)

    result = generate(
        model,
        processor,
        formatted_prompt,
        [image],
        max_tokens=MAX_TOKENS,
        temperature=TEMPERATURE,
        verbose=False
    )

    # mlx_vlm may return a GenerationResult object instead of a string
    prompt = str(getattr(result, "text", result)).strip()

    # Free the vision model before audio generation starts
    del model, processor
    gc.collect()
    try:
        import mlx.core as mx
        mx.clear_cache()
    except Exception:
        pass

    if not prompt:
        raise RuntimeError("The model returned an empty prompt.")

    return prompt


# -----------------------------------------
# MAIN
# -----------------------------------------

def main():

    try:
        image_path = ask_image_path()
        resolve_image_path(image_path)  # fail fast before loading the model

        prompt = create_music_prompt(image_path)

        print("\n" + "=" * 55)
        print("STABLE AUDIO PROMPT")
        print("=" * 55 + "\n")

        print(prompt)

        if SAVE_PROMPT_TO:
            Path(SAVE_PROMPT_TO).write_text(prompt, encoding="utf-8")
            print(f"\nPrompt saved to: {SAVE_PROMPT_TO}", file=sys.stderr)

    except (KeyboardInterrupt, EOFError):
        print("\nCancelled.", file=sys.stderr)
        sys.exit(1)

    except Exception as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)

    # Hand the prompt to the infinite radio (Ctrl+C to stop)
    from infinite_radio import run_radio
    run_radio(prompt)


if __name__ == "__main__":
    main()
