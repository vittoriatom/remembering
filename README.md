# remembering

# Remembering (Museo Dots)

**Walk inside a remembered place.**

Remembering turns a real, 3D-scanned place into a walkable cloud of dots, scored by generative music that changes as you move. Places are usually preserved as accurate, silent models. Here, one real space is rendered as soft, glowing dots, and every room has its own soundtrack. You don't press play: you walk, and the place sings back.

It runs in the browser, with no app and no backend.

This first prototype uses the first floor of the Hallwyl Museum in Stockholm (10 rooms).

## Features

- First-person walk through the scanned space (mouse and keyboard), with room boundaries.
- Dot-cloud rendering: about 3 million coloured points sampled from the 3D model, drawn as round, soft dots.
- A musical mood for each room, generated in the browser and crossfaded as you move between rooms.
- Room name and description on screen, a minimap, and an adjustable dot size.

## Requirements

- [Node.js](https://nodejs.org) (LTS version)
- A recent browser with WebGL (Chrome or Edge)
- Headphones, for the full experience

## Getting started

```bash
git clone https://github.com/YOUR-USERNAME/museo-dots.git
cd museo-dots
npm install
npm run dev
```

Open the address shown in the terminal (usually `http://localhost:5173`) and click the start screen to enter. Audio only starts after that first click.

### The 3D model

The model file must be at `public/piano1.glb`. If it is not in the repository because of its size, get it from the team's shared drive, or download "The Hallwyl Museum 1st Floor Combined" from Sketchfab and rename it to `piano1.glb`.

## Controls

| Key | Action |
| --- | --- |
| W A S D | Move |
| Mouse | Look around |
| Shift | Run |
| Z / X | Smaller / larger dots |
| M | Show or hide the minimap |
| F | Fog on or off |
| V | Audio on or off |
| P | Print your position (useful for editing rooms) |
| Esc | Release the mouse |

## How it works

1. **Model to points.** The `.glb` model is loaded, and points are sampled on its surfaces with Three.js `MeshSurfaceSampler`. Each point takes its colour from the texture at that spot.
2. **Dot rendering.** A custom shader draws each point as a round dot. Size depends on distance, points facing the viewer are brighter, and fog fades the far field.
3. **Navigation.** `PointerLockControls` provide mouse look and WASD, with fixed eye height and limits so you stay inside the floor.
4. **Rooms.** Each room is a rectangle in the `ROOMS` list, used for its name, description, minimap and music.
5. **Music.** Tone.js plays layers (pad, lead, bass, percussion) from a profile per room in the `MUSIC` object. All rooms share the same root note (D), so transitions sound smooth. Each room's volume follows how close you are to it.

## Project structure

```
museo-dots/
├─ index.html        page, start screen, room label, minimap
├─ package.json      dependencies (three, tone, vite)
├─ public/
│  └─ piano1.glb     3D model of the museum floor
└─ src/
   └─ main.js        points, shader, controls, rooms, music
```

## Customising

The settings are at the top of `src/main.js`:

| What | Where |
| --- | --- |
| Use a different model | `MODEL_FILE`, `FLOOR_Y`, `START_AT`, `BOUNDS` |
| Fewer or more points (try 1,500,000 on slower computers) | `TOTAL_POINTS` |
| Room names, descriptions and areas | `ROOMS` |
| Music of each room (tempo, notes, volume, reverb, instruments) | `MUSIC` |

## Built with

- [Three.js](https://threejs.org) for 3D rendering
- [Tone.js](https://tonejs.github.io) for generative audio
- [Vite](https://vitejs.dev) for the local dev server and build

## Credits

3D model: "The Hallwyl Museum 1st Floor Combined" by Thomas Flynn, from scans of the Hallwyl Museum (Hallwylska museet), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The model is used in this project to render the dot cloud. The licence of your own code is up to the team; add a `LICENSE` file if you want to publish it openly.
