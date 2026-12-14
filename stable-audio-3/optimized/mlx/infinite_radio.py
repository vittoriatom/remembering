import subprocess
import tempfile
import time
import signal
import wave
import array
import math
import sys
from pathlib import Path

SA3_SCRIPT = Path(__file__).resolve().parent / "scripts" / "sa3_mlx.py"
PLAYER = "afplay"

PROMPT = (
    "A steady metal and blues track with heavy electric guitar and distorted bass"
)

SECONDS = 120
STEPS = 8
THREADS = 8
CROSSFADE_SECONDS = 10

running = True

def stop(signum, frame):
    global running
    running = False

def generate(filename, prompt=PROMPT):
    print("Generating:", filename)

    subprocess.run([
        sys.executable,
        str(SA3_SCRIPT),
        "--prompt", prompt,
        "--dit", "sm-music",
        "--decoder", "same-s",
        "--seconds", str(SECONDS),
        "--steps", str(STEPS),
        "--out", str(filename)
    ], check=True)

def play(filename):
    print("Playing:", filename)

    return subprocess.Popen([
        PLAYER,
        str(filename)
    ])

def prepare_track(filename, apply_fade_in=True):
    with wave.open(str(filename), "rb") as source:
        params = source.getparams()
        if params.sampwidth != 2 or params.comptype != "NONE":
            raise ValueError("Crossfade requires 16-bit PCM WAV files.")
        samples = array.array("h")
        samples.frombytes(source.readframes(params.nframes))

    if sys.byteorder != "little":
        samples.byteswap()

    channels = params.nchannels
    fade_frames = min(int(params.framerate * CROSSFADE_SECONDS), params.nframes // 2)
    if fade_frames < 2:
        raise ValueError("Audio is too short to create a crossfade.")

    for frame in range(fade_frames):
        progress = frame / (fade_frames - 1)
        fade_in_gain = math.sin(progress * math.pi / 2)
        fade_out = math.cos(progress * math.pi / 2)
        end_frame = params.nframes - fade_frames + frame
        for channel in range(channels):
            start_index = frame * channels + channel
            end_index = end_frame * channels + channel
            if apply_fade_in:
                samples[start_index] = round(samples[start_index] * fade_in_gain)
            samples[end_index] = round(samples[end_index] * fade_out)

    if sys.byteorder != "little":
        samples.byteswap()

    with wave.open(str(filename), "wb") as output:
        output.setparams(params._replace(nframes=0))
        output.writeframes(samples.tobytes())

def audio_duration(filename):
    with wave.open(str(filename), "rb") as audio:
        return audio.getnframes() / audio.getframerate()

def wait_until(deadline):
    while running:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return True
        time.sleep(min(0.1, remaining))
    return False

def run_radio(prompt=PROMPT):
    """Generate and play music endlessly from a text prompt (Ctrl+C to stop)."""
    global running
    running = True
    player = None
    next_player = None
    workdir = Path(tempfile.mkdtemp(prefix="sa3_radio_"))

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    print("\nRadio prompt:", prompt, "\n")

    try:
        current = workdir / "radio_A.wav"
        following = workdir / "radio_B.wav"

        generate(current, prompt)
        prepare_track(current, apply_fade_in=False)
        player = play(current)
        player_started = time.monotonic()
        player_duration = audio_duration(current)
        generate(following, prompt)
        prepare_track(following)

        while running:
            next_start = player_started + player_duration - CROSSFADE_SECONDS
            if not wait_until(next_start):
                break
            if player.poll() is not None:
                print("Warning: next track was generated too late; a gap may occur.")
            next_player = play(following)
            next_player_started = time.monotonic()

            # Keep the next player alive while the current track finishes.
            while player.poll() is None and running:
                time.sleep(0.2)

            if not running:
                break

            current.unlink(missing_ok=True)
            current, following = following, current
            player = next_player
            next_player = None
            player_started = next_player_started
            player_duration = audio_duration(current)
            generate(following, prompt)
            prepare_track(following)

    except KeyboardInterrupt:
        pass

    except Exception as error:
        print("Radio error:", error)

    finally:
        for active_player in (player, next_player):
            if active_player and active_player.poll() is None:
                active_player.terminate()
                active_player.wait()

        import shutil
        shutil.rmtree(workdir, ignore_errors=True)

        print("Infinite Radio stopped.")


if __name__ == "__main__":
    run_radio(PROMPT)
