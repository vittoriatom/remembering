<img src="docs/remembering.jpeg" width="100%" alt="REMEMBERING. Walk inside a remembered place. A real place, scanned in 3D, becomes a walkable cloud of dots. Its music is composed from your memory of the place. Team: Vittoria Tomiati, Sara Naima D'Angelo, Damiano Carrara, Paolo Hernandez. Scan shown: The Hallwyl Museum, by Thomas Flynn (CC BY 4.0), rendered by our program.">

## Features

- **First-person walk** through any `.glb` model, drawn as soft coloured dots.
- **Automatic analysis**: floor, walls, furniture, starting point and minimap, with no settings per place.
- **Object recognition**: furniture is found from its shape and named in the browser (chair, sofa, table...).
- **Focus**: look at an object from close by and it shows the real texture of the scan.
- **Generated music**: from your memory and the place, one endless "radio" per area of the room (1 to 6), heard in 3D with headphones.
- **Dots like air**: they drift, move with the music and step aside as you walk through them.
- **Fly mode**: fly through walls and see the place from above.

## Requirements

| | Audio server | Visitors |
| --- | --- | --- |
| Computer | Mac with Apple Silicon (M1 or later), macOS 14+, 8 GB RAM (16 GB better) | Any computer |
| Software | Node.js 22, [uv](https://docs.astral.sh/uv/) (or conda), about 5 GB of disk | Chrome or Edge, headphones |
| Network | Internet on the first run (models download) | Same network as the server, or the internet via [Tailscale Funnel](SETUP.md#opening-the-server-to-the-internet-tailscale-funnel) |

Full step-by-step setup, dependency files and common problems: **[SETUP.md](SETUP.md)**.

## Quick start

On the server Mac:

```bash
git clone https://github.com/vittoriatom/remembering.git
cd remembering
npm ci
npm run build      # builds the web page into dist/
./server/run.sh    # first run: installs Python libraries and downloads the models (~4 GB)
```

Open the address the server prints (e.g. `http://192.168.1.20:8787`) on any computer in the same network. Write a memory of the place if you like (any language, or leave it empty), click **Load the place**, then **Enter the place**. The first music arrives after a few seconds (about 5–15 s depending on the Mac and model).

To open the server to the internet, start it with `--access-code` and publish it with Tailscale Funnel: see [SETUP.md](SETUP.md#opening-the-server-to-the-internet-tailscale-funnel).

## Controls

| Key | Action |
| --- | --- |
| W A S D | Move |
| Mouse | Look around |
| Shift | Run |
| F | Fly mode: fly where you look, through walls (Space / E up, Q / Ctrl down) |
| Z / X | Smaller / larger dots |
| M | Minimap on / off |
| Esc | Back to the menu (the music pauses; entering again resumes it) |

## Your own places

Put any `.glb` model in `public/` and it appears in the menu; or load a local file with **Load .glb**. Textured meshes from 3D scans work best. `?model=file.glb` in the address opens a model directly.
You can create your own render by using **PolyCam**.

## Server options

`./server/run.sh --help` lists them all. The most useful:

| Option | What it does |
| --- | --- |
| `--access-code CODE` | Code needed to make music (needed when open to the internet) |
| `--max-sessions 4` | Visitors served at the same time |
| `--no-vlm` | Skip Qwen2.5-VL: faster and lighter, prompts built from the memory and the place's measurements |
| `--dit medium` | Larger Stable Audio 3 model: richer, about 5× slower |
| `--port 8787` | Port of the server |

## How it works

1. The browser turns the model into dots and analyses it: walkable floor, furniture, and 1 to 6 sound sources (anchors) placed on the most relevant objects.
2. It sends the server your memory, the measurements of the place and one view of it.
3. On the server, Qwen2.5-VL picks one musical identity (genre, mood, key, tempo) and a different layer for each anchor. Your words count more than the image.
4. Stable Audio 3 generates endless clips for each anchor; the browser joins them and plays each one from its place in the room.

Details (analysis, focus, music engine, API, settings): **[docs/how-it-works.md](docs/how-it-works.md)**.

## Project structure

```
remembering/
├─ index.html, src/        web page (Three.js): points, analysis, focus, audio client
├─ public/                 3D models (*.glb) and the YOLO11 network
├─ server/                 audio server (Python, MLX): run.sh, remembering_audio/
├─ stable-audio-3/         Stable Audio 3 by Stability AI (pre-trained)
├─ docs/                   technical details (how-it-works.md) and the README picture
└─ SETUP.md                setup on a new computer
```

## Pre-trained models

Remembering does not train any model. It uses:

| Model | Used for | License |
| --- | --- | --- |
| [Stable Audio 3](https://github.com/Stability-AI/stable-audio-3) (`sm-music`, MLX) by Stability AI | Generating the music | Code MIT, weights [Stability AI Community License](https://stability.ai/license) |
| [Qwen2.5-VL-3B-Instruct](https://huggingface.co/mlx-community/Qwen2.5-VL-3B-Instruct-4bit) (4-bit, MLX) by Alibaba Cloud | Reading the place and the memory, writing the prompts | See its model card |
| [YOLO11n](https://github.com/ultralytics/ultralytics) by Ultralytics (COCO weights, ONNX) | Naming the objects, in the browser | AGPL-3.0 |

## Built with

[Three.js](https://threejs.org) · [Web Audio API](https://developer.mozilla.org/docs/Web/API/Web_Audio_API) · [ONNX Runtime Web](https://onnxruntime.ai) · [Vite](https://vitejs.dev) · [MLX](https://github.com/ml-explore/mlx) and [mlx-vlm](https://github.com/Blaizzy/mlx-vlm) · [FastAPI](https://fastapi.tiangolo.com)

## Credits

Vittoria Tomiati · Sara Naima D'Angelo · Damiano Carrara · Paolo Hernandez
