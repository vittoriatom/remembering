"""HTTP API of the audio server (and, optionally, the built web client).

    GET  /api/health                              server and model status
    POST /api/sessions                            start music for a place
    POST /api/sessions/{id}/poll                  heartbeat + state (clips ready per anchor)
    GET  /api/sessions/{id}/clips/{anchor}/{n}    one generated clip (MP3, or WAV)
    POST /api/sessions/{id}/stop                  stop generating

Run:  python -m remembering_audio.app --host 0.0.0.0 --port 8787
      python -m remembering_audio.app --public      also reachable from the internet (Cloudflare Tunnel)

With an access code (--access-code, always on with --public) every /api call except
/api/health needs it, in the X-Access-Code header or as ?code=. The page itself is public.
"""
from __future__ import annotations

import argparse
import atexit
import os
import re
import secrets
import shutil
import socket
import subprocess
import threading
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .composer import DEFAULT_VLM, Composer
from .sa3_engine import ROOT, SA3Engine
from .sessions import ServerFull, SessionManager


class AnchorIn(BaseModel):
    id: str
    title: str = ""
    features: dict[str, Any] = Field(default_factory=dict)


class SessionIn(BaseModel):
    memoryText: str = ""
    spaceFeatures: dict[str, Any] = Field(default_factory=dict)
    anchors: list[AnchorIn] = Field(default_factory=list)
    images: dict[str, str] = Field(default_factory=dict)     # "global" and anchor ids -> data: URLs
    replaces: str | None = None    # this listener's previous session: its slot is freed first


class PollIn(BaseModel):
    played: dict[str, int] = Field(default_factory=dict)
    weights: dict[str, float] = Field(default_factory=dict)


class _ClientFiles(StaticFiles):
    """Serve dist/ with no-cache on HTML so rebuilds show up immediately (even via ?code=...)."""

    def file_response(self, full_path, stat_result, scope, status_code: int = 200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        p = Path(full_path)
        if p.suffix == ".html":
            response.headers["Cache-Control"] = "no-cache"
        elif self.directory:
            try:
                rel = p.resolve().relative_to(Path(self.directory).resolve())
            except ValueError:
                rel = None
            if rel and rel.parts[:1] == ("assets",):
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def create_app(manager: SessionManager, static_dir: Path | None = None,
               access_code: str | None = None) -> FastAPI:
    app = FastAPI(title="Remembering audio server")

    def code_ok(request: Request) -> bool:
        if not access_code:
            return True
        given = request.headers.get("x-access-code") or request.query_params.get("code") or ""
        return secrets.compare_digest(given.strip().encode(), access_code.encode())

    @app.middleware("http")
    async def require_code(request: Request, call_next):
        path = request.url.path
        if (path.startswith("/api/") and path != "/api/health" and request.method != "OPTIONS"
                and not code_ok(request)):
            return JSONResponse({"detail": "access code missing or wrong"}, status_code=401)
        return await call_next(request)

    # The page may be served by Vite on another machine/port during development.
    # (Added after the code check, so it wraps it and 401 answers still carry CORS headers.)
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

    def session_or_404(sid: str):
        s = manager.get(sid)
        if s is None:
            raise HTTPException(404, "unknown or expired session")
        return s

    @app.get("/api/health")
    def health(request: Request):
        return {**manager.health(), "needsCode": bool(access_code), "codeOk": code_ok(request)}

    @app.post("/api/sessions")
    def create_session(body: SessionIn):
        if manager.engine_error:
            raise HTTPException(503, f"model not loaded: {manager.engine_error}")
        if not body.anchors:
            raise HTTPException(400, "the anchors of the place are required")
        try:
            s = manager.create(body.memoryText, body.spaceFeatures,
                               [a.model_dump() for a in body.anchors], body.images, replaces=body.replaces)
        except ServerFull as full:
            raise HTTPException(503, f"the server is full ({full.args[0]} listeners): "
                                     "try again in a few minutes")
        return manager.state(s)

    @app.post("/api/sessions/{sid}/poll")
    def poll(sid: str, body: PollIn):
        s = session_or_404(sid)
        manager.heartbeat(s, body.played, body.weights)
        return manager.state(s)

    @app.get("/api/sessions/{sid}/clips/{anchor_id}/{index}")
    def clip(sid: str, anchor_id: str, index: int):
        s = session_or_404(sid)
        path = manager.clip_path(s, anchor_id, index)
        if path is None or not path.exists():
            raise HTTPException(404, "clip not available")
        media = "audio/mpeg" if path.suffix == ".mp3" else "audio/wav"
        return FileResponse(path, media_type=media, headers={"Cache-Control": "no-store"})

    @app.post("/api/sessions/{sid}/stop")
    async def stop(sid: str, request: Request):
        s = manager.get(sid)
        if s is not None:
            manager.stop(s)
        return {"ok": True}

    if static_dir and (static_dir / "index.html").exists():
        app.mount("/", _ClientFiles(directory=static_dir, html=True), name="client")
    return app


def _lan_addresses() -> list[str]:
    addrs = set()
    try:
        # No packet is sent: connecting a UDP socket only picks the outgoing interface.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            addrs.add(s.getsockname()[0])
    except OSError:
        pass
    return sorted(a for a in addrs if not a.startswith("127."))


TUNNEL_URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


def start_tunnel(port: int, code: str | None) -> None:
    """Open a Cloudflare quick tunnel to this server and print its public address.

    No account needed; the address is new at every start. cloudflared stops with the server.
    """
    exe = shutil.which("cloudflared") or next(
        (p for p in ("/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared") if Path(p).exists()), None)
    if exe is None:
        raise SystemExit("--public needs cloudflared: install it with `brew install cloudflared`")
    proc = subprocess.Popen([exe, "tunnel", "--no-autoupdate", "--url", f"http://localhost:{port}"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    atexit.register(proc.terminate)

    def watch() -> None:
        shown = False
        for line in proc.stderr:
            m = TUNNEL_URL_RE.search(line)
            if m and not shown:
                shown = True
                link = m.group(0) + (f"/?code={code}" if code else "")
                print(f"\n  public  {link}\n          (from anywhere; share this link. New address at every start)\n",
                      flush=True)
            elif "ERR" in line and not shown:
                print(f"  tunnel  {line.strip()}", flush=True)
        if not shown:
            print("  tunnel  cloudflared stopped before giving an address (check the internet connection)",
                  flush=True)

    threading.Thread(target=watch, name="cloudflared", daemon=True).start()


def main() -> None:
    ap = argparse.ArgumentParser(description="Remembering audio server (Stable Audio 3 + Qwen2.5-VL, MLX)")
    ap.add_argument("--host", default="0.0.0.0", help="0.0.0.0 = reachable from the local network")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--dit", default="sm-music", choices=["sm-music", "medium"],
                    help="Stable Audio 3 model (sm-music is ~10x realtime on M1/M2; medium is slower, richer)")
    ap.add_argument("--steps", type=int, default=8, help="diffusion steps per clip")
    ap.add_argument("--clip-seconds", type=float, default=60.0, help="length of each clip (max 120 for sm-music)")
    ap.add_argument("--first-clip-seconds", type=float, default=20.0, help="shorter first clip = music starts sooner")
    ap.add_argument("--first-clip-steps", type=int, default=6,
                    help="diffusion steps for clip 0 only (faster startup; later 60s clips use --steps)")
    ap.add_argument("--crossfade", type=float, default=6.0, help="crossfade between clips, done by the browser")
    ap.add_argument("--ahead", type=int, default=2, help="clips kept ready ahead of playback, per anchor")
    ap.add_argument("--vlm", default=DEFAULT_VLM, help="mlx-vlm vision model that writes the prompts")
    ap.add_argument("--no-vlm", action="store_true", help="skip the vision model: prompts from colour features only")
    ap.add_argument("--offload", choices=["auto", "always", "never"], default="auto",
                    help="free Stable Audio 3 while Qwen-VL writes the prompts (auto: on Macs with <=16 GB)")
    ap.add_argument("--max-sessions", type=int, default=4, help="listeners served at the same time")
    ap.add_argument("--when-full", choices=["refuse", "replace"], default="refuse",
                    help="new listener when full: refuse it, or replace the least recent one")
    ap.add_argument("--public", action="store_true",
                    help="also open a Cloudflare Tunnel: a public https address (needs cloudflared)")
    ap.add_argument("--access-code", default=os.environ.get("REMEMBERING_ACCESS_CODE"),
                    help="code needed to make music (default with --public: a random one; 'off' to disable)")
    ap.add_argument("--static", default=str(ROOT / "dist"),
                    help="built web client to serve at / (npm run build); ignored if missing")
    args = ap.parse_args()

    ram_gb = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30
    offload = args.offload == "always" or (args.offload == "auto" and ram_gb <= 16.5)
    engine = SA3Engine(dit=args.dit, steps=args.steps)
    composer = Composer(model_id=args.vlm, enabled=not args.no_vlm, keep_loaded=not offload)
    code = args.access_code
    if code == "off":
        code = None
    elif not code and args.public:
        code = secrets.token_hex(3)    # 6 characters, easy to type
    first_steps = max(1, min(args.first_clip_steps, args.steps))
    manager = SessionManager(engine, composer, clip_seconds=args.clip_seconds,
                             first_clip_seconds=args.first_clip_seconds, first_clip_steps=first_steps,
                             ahead=args.ahead,
                             crossfade=args.crossfade, max_sessions=args.max_sessions,
                             when_full=args.when_full, offload=offload)
    manager.start()
    static_dir = Path(args.static)
    app = create_app(manager, static_dir, access_code=code)

    print("\nRemembering audio server")
    print(f"  model   Stable Audio 3 {args.dit} · {args.steps} steps · clips {args.clip_seconds:.0f}s")
    print(f"  prompts {'colour features only (--no-vlm)' if args.no_vlm else args.vlm}"
          + (f"  (offload on: {ram_gb:.0f} GB RAM)" if offload and not args.no_vlm else ""))
    if (static_dir / "index.html").exists():
        print(f"  client  serving {static_dir}")
        suffix = f"/?code={code}" if code else ""
        for a in _lan_addresses():
            print(f"  open    http://{a}:{args.port}{suffix}   (from the other computers on this network)")
    else:
        print("  client  not built: run `npm run build`, or use `npm run dev` on the client")
    print(f"  local   http://localhost:{args.port}{'/?code=' + code if code else ''}")
    print(f"  access  {'code ' + code + ' (in the link, or typed in the page)' if code else 'open, no code'}"
          f" · max {args.max_sessions} listeners\n", flush=True)
    if args.public:
        if not (static_dir / "index.html").exists():
            print("  warning: --public without a built page: run `npm run build` first\n", flush=True)
        start_tunnel(args.port, code)

    import uvicorn
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
