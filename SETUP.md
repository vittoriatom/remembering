# How to run Remembering on another computer

Remembering has two parts:

- the **audio server**: an Apple Silicon Mac that generates the music and serves the web page;
- the **clients**: the visitors' computers, which open the page in the browser.

You only install things on the server. The clients install nothing: a browser is enough.

## What you need

| | Audio server | Client |
| --- | --- | --- |
| Computer | Mac with Apple Silicon (M1 or later), macOS 14 or newer | Any computer, on the same network as the server (or anywhere, with Tailscale Funnel) |
| RAM | 8 GB minimum, 16 GB recommended | — |
| Disk | About 5 GB (models and Python environment) | — |
| Software | Git, Node.js 22 (or 20.19+), uv **or** conda; Tailscale for access from the internet | Recent Chrome or Edge, headphones |
| Network | Internet on the first run, to download the models; good upload speed for access from the internet | Same network as the server, or the internet |

MLX runs only on the GPU of Apple Silicon Macs, so the server does not work on Windows, Linux or Intel Macs. Those computers can still be clients.

## Dependency files

| File | What it holds |
| --- | --- |
| [`server/requirements-lock.txt`](server/requirements-lock.txt) | Exact tested Python versions. This is what `./server/run.sh` uses. |
| [`server/requirements.txt`](server/requirements.txt) | The same libraries with version ranges, to try newer versions. |
| [`server/environment.yml`](server/environment.yml) | Equivalent conda environment, for those who use conda instead of uv. |
| [`package.json`](package.json) and [`package-lock.json`](package-lock.json) | JavaScript libraries of the web page (Three.js, Vite and ONNX Runtime Web for object recognition), with their exact versions. |
| [`.nvmrc`](.nvmrc) | Node.js version to use (22). |

The model weights are not in the repository: the server downloads them from Hugging Face on the first run.

## Installing the server (once)

### 1. Basic tools

If they are missing, install [Homebrew](https://brew.sh), then:

```bash
brew install git node@22 uv
```

You can use conda instead of uv (see step 3b).

### 2. Download the project and build the web page

```bash
git clone https://github.com/vittoriatom/remembering.git
cd remembering
npm ci
npm run build
```

`npm ci` installs exactly the versions in `package-lock.json`. `npm run build` creates the `dist/` folder, which the server then serves to the clients.

### 3a. Start the server with uv (recommended)

```bash
./server/run.sh
```

On the first run the script creates `server/.venv` and installs the libraries in `server/requirements-lock.txt` (a few minutes). Then the server downloads Stable Audio 3 and Qwen2.5-VL from Hugging Face, about 4 GB. From the second run on it starts right away.

### 3b. Or start the server with conda

```bash
conda env create -f server/environment.yml
PYTHON=$(conda run -n remembering-audio which python) ./server/run.sh
```

An existing Python environment works too: `PYTHON=/path/to/python ./server/run.sh`.

### 4. Open the page

The server prints its addresses, for example:

```
  open    http://192.168.1.20:8787   (from the other computers on this network)
  local   http://localhost:8787
```

On the clients, open the `open` address in Chrome or Edge, put on headphones and click **Load the place** and then **Enter the place**. The first music arrives after a few seconds (about 5–15 s depending on the Mac and model).

## Later runs

```bash
cd remembering
./server/run.sh
```

After a `git pull` that changes the web page, rebuild it with `npm ci && npm run build`. If `server/requirements-lock.txt` changes, delete `server/.venv` and run `./server/run.sh` again, which recreates it.

## Opening the server to the internet (Tailscale Funnel)

To let in visitors from outside, without touching the router, we use **Tailscale Funnel**: it publishes the server at a fixed `https://` address, which stays the same from one run to the next.

Once, on the server Mac:

1. Install Tailscale (`brew install --cask tailscale`, or from the Mac App Store) and sign in with the group's account.
2. In the Tailscale admin console (login.tailscale.com), turn on **HTTPS Certificates** and allow **Funnel** for this Mac (Access controls → `funnel`). If something is missing, the first `tailscale funnel` gives you the right link.

At every start, in two terminals:

```bash
./server/run.sh --access-code your-code
```

```bash
tailscale funnel 8787
```

The link to share is the address Funnel prints, with the code at the end:

```
https://mac-name.tailnet-name.ts.net/?code=your-code
```

Send that link to the visitors. Whoever opens the link without `?code=` sees a field to type the code in; the browser then remembers it. Do not write the group's link and its code in the repository.

Good to know:

- **The address is fixed**: it depends on the name of the Mac and of the tailnet. You choose the code with `--access-code`.
- **No code, no music.** The page opens for everyone, but the code is needed to make the Mac work. Without `--access-code`, anyone with the link can generate music: don't do that with Funnel on.
- **At most 4 visitors at once.** The fifth gets "the server is full (4 listeners): try again in a few minutes". Change it with `--max-sessions 3`. With `--when-full replace` the new visitor takes the place of the one idle for the longest time instead.
- **The Mac must stay on and awake**, with the server's terminal open. `caffeinate -i ./server/run.sh --access-code your-code` prevents sleep while the server runs.
- `tailscale funnel --bg 8787` keeps Funnel on after you close the terminal; `tailscale funnel reset` turns it off. `tailscale funnel status` shows what is published.
- **Traffic:** each visitor downloads about 60 MB of page on the first visit, then about 0.5 Mbit/s of music with three anchors. You need a connection with good upload speed.
- The access code also applies on the local network: with `--access-code`, the `192.168.…` addresses ask for it too.

## Working on the web page

To edit the page with live reload, keep the server running and in another terminal run:

```bash
npm run dev
```

Vite forwards the `/api` requests to the server on the same Mac. If the server is on another computer:

```bash
AUDIO_SERVER=http://192.168.1.20:8787 npm run dev
```

## Common problems

| Problem | Solution |
| --- | --- |
| `uv not found` | `brew install uv`, or use conda (step 3b). |
| The client does not open the page | The client must be on the same network as the server. On the first run macOS may ask whether Python can accept incoming connections: answer Allow. |
| The page says "Audio server not reachable" | The server is off, or you opened the page from an address other than the server's. You can point it at the server with `?server=http://192.168.1.20:8787` at the end of the address. |
| "The access code is needed to hear the music" | The server was started with `--access-code`: use the link with `?code=`, or type the code in the field. |
| The `.ts.net` link does not open | Check that the server is running and that `tailscale funnel status` shows port 8787. The first visit after Funnel starts may take a minute (HTTPS certificate). |
| The page shows up without the latest changes | Run `npm run build` again. |
| Model download slow or stuck | Create a free Hugging Face token and run `server/.venv/bin/hf auth login` once. |
| Out-of-memory error on an 8 GB Mac | Close the other apps. The server already frees Stable Audio 3 while Qwen reads the place (`--offload auto`). In extreme cases use `./server/run.sh --no-vlm`. |

More server options: `./server/run.sh --help`.
