# Remembering — Prototype Specification (1-week delivery)

## 1. Goal of the prototype

Build a **vertical slice that works 100% in the browser** and lets the user:

1. Load any 3D `.glb` model (or pick one of the models already in `public/`).
2. Enter a **global text memory** of the space and place **2–4 memory points (anchors)** by clicking in the 3D space, each with a short text/emotion.
3. Explore the space in first person (point cloud + `PointerLockControls`) with **real-time generative music (Tone.js)** that:
   * reflects the mood of the text and the geometric/colour features of the `.glb`;
   * moves smoothly and harmonically consonant as you approach or look at the different anchors.

---

## 2. Tech stack and constraints

* **Current stack**: Vite, Vanilla JS, Three.js (`GLTFLoader`, `MeshSurfaceSampler`, `PointerLockControls`), Tone.js.
* **100% web-native**: no required backend, no SuperCollider/OSC bridge at this stage.
* **Zero budget**: use the free tier of an LLM (e.g. Gemini Flash via an API key set in `.env` or in the UI) **with a mandatory deterministic local fallback** if the key is missing or the API fails.
* **Keep what works**: do not break the dot shader (`dotMaterial`), the WASD/mouse controls or the existing debug system.

---

## 3. Functional requirements (frozen scope)

### A. `.glb` loading and automatic calibration

* Add a minimal interface (start overlay or collapsible panel) to:
  * load a local `.glb` file (`<input type="file" accept=".glb">` via `URL.createObjectURL` or `GLTFLoader.parse`);
  * or pick one of the models in `public/`.
* Remove the dependency on hard-coded constants (`BOUNDS`, `FLOOR_Y`, `START_AT`) when loading a generic `.glb`:
  * derive `BOUNDS` and the centre from the scene's `THREE.Box3`;
  * estimate `FLOOR_Y` from the vertices/points with an upward normal (`normal.y > 0.85`) in the lower band;
  * place the camera at `FLOOR_Y + 1.6` at a safe spot.
* Keep the number of sampled points sustainable on arbitrary models (e.g. `800_000`–`1_200_000` points, or a quality selector).

### B. Feature extraction from the `.glb` (building on `src/analyze.js`)

Use the already sampled geometry and colours to drive continuous audio parameters:

* **Volume / size of the space** $\rightarrow$ `reverb` (`decay` and wet/dry send).
* **Local brightness and colour temperature** $\rightarrow$ low-pass filter cutoff and timbral warmth.
* **Density of detail (variance of the normals)** $\rightarrow$ modulation of the note `density`.

Turn the memory text (+ the features extracted from the `.glb`) into structured JSON. **Core harmonic rule**: all the anchors of the same space share the **same root note** (e.g. `D`) and vary mode/scale, register, timbre and density, so overlaps are never out of tune.

```json
{
  "rootNote": "D",
  "global": {
    "bpm": 72,
    "reverbDecay": 5.5,
    "reverbWet": 0.5,
    "droneNotes": ["D2", "A2"],
    "pad": {
      "notes": ["D3", "A3", "D4", "F#4"],
      "wave": "triangle",
      "cutoff": 1400,
      "attack": 2.5,
      "release": 4.0,
      "vol": -18
    }
  },
  "anchors": [
    {
      "id": "a1",
      "title": "Window on the courtyard",
      "text": "Warm afternoon light...",
      "pos": [1.2, 1.6, -3.4],
      "radius": 6.0,
      "bpm": 68,
      "lead": {
        "type": "bell",
        "notes": ["D4", "E4", "F#4", "A4", "B4", "D5"],
        "density": 0.35,
        "dur": 1.8,
        "cutoff": 2400,
        "vol": -14
      },
      "perc": {
        "kind": "tinkle",
        "every": 2,
        "prob": 0.25,
        "vol": -24
      }
    }
  ]
}
```

* **Local fallback**: if the LLM is not available, map keywords/emotions in the text (e.g. calm, nostalgia, tension, joy) to 4–5 well-tuned presets compatible with the same JSON schema.

### D. Audio engine upgrade (Tone.js)

* **Real 3D spatialisation**: use `Tone.Panner3D` (`panningModel: 'HRTF'`) for each anchor and update `Tone.getListener()` in `animate()` with the camera's position and orientation.
* **Smooth transitions**: keep the exponential smoothing (first-order IIR low-pass filter) on the `w` weights from distance + gaze direction (`facing`), with soft ramps on gains and filters.
* **Memory management (cleanup)**: implement a `disposeAudio()` function that stops and calls `.dispose()` on every `Tone.Loop`, synth, filter, panner and `Gain` before loading a new model or regenerating the music.

---

## 4. Explicitly OUT OF SCOPE for this week (postponed to the end of January)

* Automatic multi-room segmentation of complex `.glb` files.
* Extracting chords/features from MP3 tracks and generating with Markov chains or RNNs.
* Moving the DSP to Python + SuperCollider via OSC.
* Acoustic occlusion through walls.

---

## 5. Working instructions for Antigravity

1. **Before changing any file**, read `package.json`, `index.html`, `src/main.js` and `src/analyze.js` to understand what is already implemented.
2. Propose a **step-by-step implementation plan** aligned with what is already in `analyze.js` and `main.js`.
3. Keep the code modular (e.g. splitting `audioEngine.js`, `profileGenerator.js`, `ui.js` if useful) without adding heavy or unnecessary npm dependencies.
4. Check that the app starts cleanly with `npm run dev` without console errors, both with an API key set and in local fallback mode.
