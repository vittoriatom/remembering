# Remembering

**Walk inside a remembered place.**

Remembering turns a real, 3D-scanned place into a walkable cloud of dots, scored by music that changes as you move. Places are usually preserved as accurate, silent models. Here, a real space is rendered as soft, glowing dots, and its soundtrack is generated from the place itself. You don't press play: you walk, and the place sings back.

It runs in the browser, with no app and no backend. It adapts to any 3D model you load: no settings to change for each place.

## Features

- First-person walk through the scanned space (mouse and keyboard).
- Dot-cloud rendering: points are sampled from the surfaces of the 3D model and drawn as round, soft dots. The number of points and the size of the dots adapt to each model on their own, so every place looks equally dense.
- Automatic analysis of the model: the floor, the walls and furniture, the starting point and the minimap are all detected on their own.
- Object recognition: furniture is found from the shape of the space, then named (chair, sofa, table...) by a small neural network that runs in the browser.
- Focus: stop and look at an object from close by, and it comes into focus with the real texture of the scan.
- Collisions: you walk around walls and furniture, and you can't leave the room.
- Generative music that follows the place: it changes with the colours around you, as described below.

## Requirements

- [Node.js](https://nodejs.org) (LTS version)
- A recent browser with WebGL (Chrome or Edge)
- Headphones, for the full experience

## Getting started

```bash
git clone https://github.com/vittoriatom/remembering.git
cd remembering
npm install
npm run dev
```

Open the address shown in the terminal (usually `http://localhost:5173`) and click the start screen to enter. Audio only starts after that first click.

### The 3D model

The program loads `public/render_gtahouse.glb` by default. To use another place, pick one from the menu on the start screen, load a local `.glb` file, or add any `.glb` model to `public/` (a textured mesh from a 3D scan works best).

You can also keep several models in `public/` and pick one from the address bar:

```
http://localhost:5173/?model=other_model.glb
```

## Controls

| Key | Action |
| --- | --- |
| W A S D | Move |
| Mouse | Look around |
| Shift | Run |
| Z / X | Smaller / larger dots |
| M | Show or hide the minimap |
| F | Fog on or off |
| G | Focus effect on or off |
| V | Audio on or off |
| C | Walls on or off (use it if you get stuck) |
| P | Print your position and the mood of the place |
| Esc | Release the mouse and show the start screen |

## How it works

1. **Model to points.** The `.glb` model is loaded and points are sampled on its surfaces with Three.js `MeshSurfaceSampler`. Each point takes its colour from the texture (or the vertex colours) at that spot. The number of points follows the surface area of the model: 2,500 points per m², with at least 600,000 and at most 3,000,000.
2. **Automatic analysis** (`src/analyze.js`). From the cloud of points the program finds the floor and ceiling height, rescales models in unusual units, builds a top-down grid of walls, furniture and free floor, keeps only the connected walkable areas, and chooses a starting point away from the walls, facing the longest view.
It also places 2 to 4 sound sources (anchors), and both these and the starting point are kept inside the room: a spot only counts if it can be reached on foot from the start, is surrounded by walls in at least 75% of directions, and is at least 45 cm from walls and furniture. This way, floor scanned outside the walls (a terrace, a street past a door) never gets a source.
   **Objects.** Furniture is found on the top-down grid: groups of cells that are taller than the floor but do not reach the ceiling like walls do. Each object gets a relevance score (size, height, how much its colour stands out, how rich its shape is), and sound sources are placed on the most relevant ones. Then `src/detect.js` takes a few pictures of the textured model in front of these objects and runs YOLO11n (ONNX, in the browser) on them, so each object can also get a name. If recognition fails, only the shapes are used. Add `?detect=0` to the address to skip it.
3. **Dot rendering.** A custom shader draws each point as a round dot. Size depends on distance, points facing the viewer are brighter, and fog fades the far field. The dot size is worked out from the average distance between points and from the window height: by default about a quarter of the surface stays empty between dots. Z / X change this between a dusty look and an almost solid, painted one, without going past either end.
   **Focus.** If you stop and look at something from close by (within about 2.5 m) for a moment, it comes into focus. When the point you look at belongs to an object, the whole object comes into focus; otherwise, a round patch of about 60 cm around it does. The points in that zone are sampled again from the original mesh, much denser (a few millimetres apart) and with their real colours, so the scan's texture shows through, while the rest of the room dims slightly. Looking away or stepping back brings the dots back. `src/focus.js` decides what you are looking at and when; `src/focusDetail.js` builds the dense points.
4. **Navigation.** `PointerLockControls` provide mouse look and WASD. Movement is checked against the walkable grid, so you slide along walls instead of crossing them. The minimap is drawn from the same grid.
5. **Music that follows the place.** Around the viewer, the program reads the average colour of the surfaces and turns it into music (Tone.js):

| What the place looks like | What you hear |
| --- | --- |
| Brighter | Faster tempo, bell-like notes |
| Darker | Slower tempo, warm tones, deep drums |
| Warm colours | Major-sounding scales |
| Cool colours | Minor-sounding scales |
| Vivid colours | Small bright chimes |
| Wide open space | More reverb |

All music stays on the same root note (D), and changes are gradual (about three seconds), so moving between areas sounds smooth.

## Project structure

```
remembering/
├─ index.html        page, start screen, minimap
├─ package.json      dependencies (three, tone, vite)
├─ public/
│  └─ render.glb     3D model to explore
└─ src/
   ├─ main.js        points, shader, controls, minimap, music
   └─ analyze.js     automatic analysis of the model
```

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

## Built with

- [ONNX Runtime Web](https://onnxruntime.ai) to run the object-recognition network in the browser
- [Three.js](https://threejs.org) for 3D rendering
- [Tone.js](https://tonejs.github.io) for generative audio
- [Vite](https://vitejs.dev) for the local dev server and build

## Credits

Vittoria Tomiati
Sara Naima D'Angelo
Damiano Carrara 
Paolo Hernandez

Object recognition uses YOLO11n by [Ultralytics](https://github.com/ultralytics/ultralytics) (COCO weights, AGPL-3.0 licence).
