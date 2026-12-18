# How Remembering works

The technical details behind the [README](../README.md): how the place is analysed, drawn and scored, the audio server API, the settings you can change and the pre-trained models.

## From the model to the music

1. **Model to points.** The `.glb` model is loaded and points are sampled on its surfaces with Three.js `MeshSurfaceSampler`. Each point takes its colour from the texture (or the vertex colours) at that spot. The number of points follows the surface area of the model: 2,500 points per m², with at least 600,000 and at most 3,000,000.
2. **Automatic analysis** (`src/analyze.js`). From the cloud of points the program finds the floor and ceiling height, rescales models in unusual units, builds a top-down grid of walls, furniture and free floor, keeps only the connected walkable areas, and chooses a starting point away from the walls, facing the longest view.
It also places 1 to 6 sound sources (anchors), depending on the walkable area inside the room: 1 below 20 m², 2 below 60 m² (the classroom), 3 below 85 m², 4 below 180 m² (the house), 5 below 400 m² (the museum) and 6 above. Fewer can come out if there are not enough objects or spots far enough apart, and both these and the starting point are kept inside the room: a spot only counts if it can be reached on foot from the start, is surrounded by walls in at least 75% of directions, and is at least 45 cm from walls and furniture. This way, floor scanned outside the walls (a terrace, a street past a door) never gets a source.
   **Objects.** Furniture is found on the top-down grid: groups of cells that are taller than the floor but do not reach the ceiling like walls do. Each object gets a relevance score (size, height, how much its colour stands out, how rich its shape is), and sound sources are placed only on objects that are relevant enough (relevance at least 0.6; if there are too few, on the most relevant ones). Then `src/detect.js` takes a few pictures of the textured model in front of these objects and runs YOLO11n (ONNX, in the browser) on them, so each object can also get a name. If recognition fails, only the shapes are used. Add `?detect=0` to the address to skip it.
3. **Dot rendering.** A custom shader draws each point as a round dot. Size depends on distance, points facing the viewer are brighter, and fog fades the far field. The dot size is worked out from the average distance between points and from the window height: by default about a quarter of the surface stays empty between dots. Z / X change this between a dusty look and an almost solid, painted one, without going past either end.
   **Focus.** If you stop and look at something from close by (within about 2.5 m) for a moment, it comes into focus. When the point you look at belongs to an object, the whole object comes into focus; otherwise, the points within about 60 cm of it do. The points in that zone are sampled again from the original mesh, much denser (a few millimetres apart) and with their real colours, so the scan's texture shows through, while the rest of the room dims slightly. Looking away or stepping back brings the dots back. `src/focus.js` decides what you are looking at and when; `src/focusDetail.js` builds the dense points.
4. **Navigation.** `PointerLockControls` provide mouse look and WASD. Movement is checked against the walkable grid, so you slide along walls instead of crossing them. The minimap is drawn from the same grid.
5. **Sound anchors.** Among the allowed spots (relevant objects, or free floor if there are fewer than two), the analysis picks the 1 to 6 that are as far apart as possible: of all the possible layouts it keeps the one where the two closest anchors are furthest from each other. The points are sampled with a fixed seed, so the same model always gives the same anchors. Each one becomes a sound anchor.
6. **Reading the place** (`src/snapshots.js`, `server/remembering_audio/composer.py`). The page renders one overview of the dots, from the starting point towards the longest view, and sends it to the server with the memory you wrote, the measured colours and shapes of the place, and a short description of each anchor (with the object's name, if it was recognised). On the server, a single Qwen2.5-VL request decides one musical identity for the whole place (genre, one mood, key, tempo) and a layer for each anchor. Your words count more than the image: when the memory expresses a feeling, Qwen does not see the image at all, and the place only enters through its measured features. To read your words, the server first looks in them for one main feeling (joy, serenity, love, nostalgia, sadness, anxiety, fear or anger, in Italian or English, ignoring negated words such as "non ero felice"). Each feeling has a fixed recipe of mood words, major or minor key, tempo range, genres and concrete musical descriptions (for anxiety: pulsing ostinato, dissonant tremolo strings), and the code imposes it on Qwen's answer. If the memory is short (up to 12 words) and names only one feeling, that feeling also decides the genre and the instruments of every zone. The prompts for Stable Audio 3 are assembled by code from these answers, so every anchor shares the same genre, mood, key and tempo, and a prompt never mixes opposite moods such as happy and sad.
7. **Endless music** (`server/remembering_audio/sessions.py`, `sa3_engine.py`). Stable Audio 3 (`sm-music`, about 10× faster than real time on an M2) stays loaded on the server and generates clips for each anchor: a short first clip (20 seconds, fewer diffusion steps) so the music starts sooner, then clips of one minute, always keeping two clips ready ahead of what you are hearing. Anchors that have nothing to play yet come first, then those that are about to run out and those you are closest to.
8. **Listening** (`src/audioClient.js`). The page downloads the clips (MP3, about 1 MB per minute) and joins them with a 6-second crossfade. Each anchor plays from its place in the room through a 3D headphone panner (HRTF): as you walk towards an anchor and look at it, its music grows louder and clearer; far away it stays faint and muffled, like music from another room. If a clip is late, the current one repeats, so there is never silence.
9. **Dots like air** (dot shader in `src/main.js`, analysis in `src/audioClient.js`). The dots behave like molecules of air. They always drift by a few millimetres, slowly and each in its own way. Each anchor's music moves the dots of its zone as a sound wave does: they sway back and forth along the direction from the anchor, more when the music is louder. A gentle compression front starts from the anchor on the hits only when the music is rhythmic (measured by the autocorrelation of the bass attacks) and has energy (the "Low/Medium/High energy" in the prompt), so ambient music barely touches them. You are a body in this air: the dots near you step aside and are dragged along as you walk. In fly / ghost mode (F), or with the walls off (C), the body is as wide as a person, so walking through a wall pushes its dots out of the way and leaves a hole of your shape, which closes behind you in about a second.

## Audio server API

| Request | What it does |
| --- | --- |
| `GET /api/health` | Server and model status |
| `POST /api/sessions` | Start the music for a place: memory, features, anchors, images |
| `POST /api/sessions/{id}/poll` | Heartbeat from the page; returns the clips ready for each anchor |
| `GET /api/sessions/{id}/clips/{anchor}/{n}` | One clip |
| `POST /api/sessions/{id}/stop` | Stop generating |

With an access code (`--access-code`), every call except `/api/health` needs it in the `X-Access-Code` header or as `?code=`; without it the server answers 401. When all listener slots are taken, `POST /api/sessions` answers 503.

A session stops by itself when its page stops polling for 45 seconds.

## Customising

The settings are at the top of `src/main.js`:

| Setting | What it does |
| --- | --- |
| `INITIAL_MODEL` | Default model (`render_gtahouse.glb`) |
| `MAX_POINTS` | Maximum number of points; lower it (for example to 1,500,000) on slower computers |
| `POINTS_PER_M2` | Point density; higher means denser dots |
| `EYE_HEIGHT` | Eye height above the floor, in metres |
| `MODEL_CREDIT` | Credit text shown at the bottom left of the page |
| `MIN_POINTS` | Minimum number of points, also for small models |
| `DOT_SCALE_DEFAULT`, `DOT_SCALE_MIN`, `DOT_SCALE_MAX` | Starting dot size and the range of Z / X (dot diameter divided by the distance between points) |

The focus effect is set at the top of `src/focus.js` (distances, timing, size of the zone, how much the rest of the room dims); the density of the focused points is in `src/focusDetail.js`.

The size of the player's body for collisions is in `canStand` in `src/analyze.js`.

## Pre-trained models

Remembering does not train any model. It uses:

- **Stable Audio 3** by [Stability AI](https://stability.ai), the music generator. The code is in `stable-audio-3/`, imported with `git subtree` from [Stability-AI/stable-audio-3](https://github.com/Stability-AI/stable-audio-3) at commit `4007b6f`, unmodified (MIT License, see `stable-audio-3/LICENSE`). Our changes are in a separate commit:
  - `optimized/mlx/scripts/weights.py`: a small fix (broken links to the downloaded weights are resolved again). The server uses it.
  - `optimized/mlx/infinite_radio.py` (endless music with crossfades) and `optimized/mlx/image_to_music.py` (image to prompt with Qwen2.5-VL): the prototypes the audio server grew from. The server does not run them: their ideas are rewritten in `server/remembering_audio/` (the endless radio in `sessions.py` and the browser's crossfades, the image reading in `composer.py`). They still work on their own, to try Stable Audio 3 from the terminal:
    ```bash
    cd stable-audio-3/optimized/mlx
    ../../../server/.venv/bin/python infinite_radio.py   # endless music on this Mac's speakers (Ctrl+C to stop)
    ../../../server/.venv/bin/python image_to_music.py   # asks for an image path, prints a prompt
    ```
  The rest is the original code: the server loads the models through `optimized/mlx/scripts/sa3_mlx.py`. The weights are not in this repository: they are downloaded from [stabilityai/stable-audio-3-optimized](https://huggingface.co/stabilityai/stable-audio-3-optimized) and are covered by the [Stability AI Community License](https://stability.ai/license).
- **Qwen2.5-VL-3B-Instruct** by the Qwen team (Alibaba Cloud), in the 4-bit MLX version [mlx-community/Qwen2.5-VL-3B-Instruct-4bit](https://huggingface.co/mlx-community/Qwen2.5-VL-3B-Instruct-4bit), to read the place and write the prompts. Downloaded on first use; see its model card for the license.
- **YOLO11n** by [Ultralytics](https://github.com/ultralytics/ultralytics), the smallest YOLO11 object detector, with the weights trained on the COCO dataset (80 classes, of which only the indoor ones are used). It is exported to ONNX and kept in the repository as `public/models/yolo11n.onnx` (about 11 MB), and runs in the visitor's browser with ONNX Runtime Web (`src/detect.js`) to name the furniture found in the 3D model. AGPL-3.0 licence.

To update Stable Audio 3 from upstream:

```bash
git subtree pull --prefix=stable-audio-3 https://github.com/Stability-AI/stable-audio-3.git main --squash
```
