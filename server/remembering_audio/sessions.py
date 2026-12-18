"""Listening sessions and the single worker thread that does all model work.

One session = one browser that is walking through a place. Each anchor of the
place has its own endless stream ("one radio per anchor"): the worker keeps
every stream a couple of clips ahead of what the browser is playing. Every
anchor gets its first (short) clip before any anchor gets a second one; then the
streams with the fewest clips ready come first, and among them the ones the
listener is closest to. Sessions whose browser stops polling are stopped and deleted.
"""
from __future__ import annotations

import base64
import io
import random
import shutil
import tempfile
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from .composer import Cancelled, Composer
from .sa3_engine import SA3Engine, master_clip, write_clip


@dataclass
class Clip:
    index: int
    path: Path
    seconds: float


@dataclass
class Stream:
    anchor_id: str
    title: str
    prompt: str = ""
    clips: list[Clip] = field(default_factory=list)
    played: int = -1          # index the browser is playing now
    weight: float = 0.0       # how close/audible it is for the listener (0..1)
    next_index: int = 0

    def ready_ahead(self) -> int:
        return sum(1 for c in self.clips if c.index > self.played)


@dataclass
class Session:
    id: str
    memory: str
    space: dict
    anchors: list[dict]
    images: dict[str, Path]
    workdir: Path
    status: str = "queued"     # queued | composing | generating | stopped | error
    message: str = "Queued..."
    identity: dict | None = None
    source: str = ""
    warning: str | None = None
    streams: dict[str, Stream] = field(default_factory=dict)
    created: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)
    clips_made: int = 0
    gen_seconds: float = 0.0
    audio_seconds: float = 0.0


class ServerFull(Exception):
    """Raised by SessionManager.create when every listener slot is taken."""


class SessionManager:
    def __init__(self, engine: SA3Engine, composer: Composer, *, clip_seconds: float = 60.0,
                 first_clip_seconds: float = 20.0, first_clip_steps: int | None = None,
                 ahead: int = 2, crossfade: float = 6.0,
                 idle_timeout: float = 45.0, max_sessions: int = 4, when_full: str = "refuse",
                 offload: bool = False):
        self.engine = engine
        self.composer = composer
        self.clip_seconds = clip_seconds
        self.first_clip_seconds = first_clip_seconds
        self.first_clip_steps = first_clip_steps
        self.ahead = ahead
        self.crossfade = crossfade
        self.idle_timeout = idle_timeout
        self.max_sessions = max_sessions
        self.when_full = when_full    # "refuse" new listeners, or "replace" the least recent one
        self.offload = offload        # free Stable Audio 3 while Qwen-VL runs (small-RAM Macs)
        self.sessions: dict[str, Session] = {}
        self.lock = threading.RLock()
        self.wake = threading.Condition(self.lock)
        self.engine_error: str | None = None
        self.root = Path(tempfile.mkdtemp(prefix="remembering_audio_"))
        self.thread = threading.Thread(target=self._run, name="sa3-worker", daemon=True)

    # --------------------------------------------------------------- API
    def start(self) -> None:
        self.thread.start()

    def create(self, memory: str, space: dict, anchors: list[dict], images: dict[str, str],
               replaces: str | None = None) -> Session:
        with self.lock:
            # A listener who regenerates the music gives back its own slot first.
            old = self.sessions.get(replaces or "")
            if old is not None:
                self._stop(old, "Sostituita dalla nuova musica")
            if self.when_full == "refuse" and self._live_count() >= self.max_sessions:
                raise ServerFull(self.max_sessions)
        sid = uuid.uuid4().hex[:12]
        workdir = self.root / sid
        workdir.mkdir(parents=True)
        saved = {}
        for key, data_url in (images or {}).items():
            path = _save_image(workdir / f"view_{_safe(key)}.jpg", data_url)
            if path:
                saved[key] = path
        anchors = [a for a in anchors if a.get("id")][:6]
        session = Session(id=sid, memory=(memory or "").strip(), space=space or {}, anchors=anchors,
                          images=saved, workdir=workdir)
        for a in anchors:
            session.streams[a["id"]] = Stream(anchor_id=a["id"], title=a.get("title") or a["id"])
        with self.lock:
            # The GPU can only serve a few listeners at once.
            live = sorted((s for s in self.sessions.values() if s.status not in ("stopped", "error")),
                          key=lambda s: s.last_seen)
            if self.when_full == "refuse" and len(live) >= self.max_sessions:
                shutil.rmtree(workdir, ignore_errors=True)    # someone else took the last slot meanwhile
                raise ServerFull(self.max_sessions)
            while len(live) >= self.max_sessions:
                self._stop(live.pop(0), "Replaced by a newer session")
            self.sessions[sid] = session
            self.wake.notify_all()
        return session

    def get(self, sid: str) -> Session | None:
        with self.lock:
            return self.sessions.get(sid)

    def heartbeat(self, session: Session, played: dict, weights: dict) -> None:
        with self.lock:
            session.last_seen = time.time()
            for aid, idx in (played or {}).items():
                st = session.streams.get(aid)
                if st is not None and isinstance(idx, (int, float)):
                    st.played = max(st.played, int(idx))
                    # Keep the playing clip and the next ones; older files can go.
                    for c in [c for c in st.clips if c.index < st.played - 1]:
                        c.path.unlink(missing_ok=True)
                        st.clips.remove(c)
            for aid, w in (weights or {}).items():
                st = session.streams.get(aid)
                if st is not None and isinstance(w, (int, float)):
                    st.weight = max(0.0, min(1.0, float(w)))
            self.wake.notify_all()

    def stop(self, session: Session, reason: str = "Stopped by the client") -> None:
        with self.lock:
            self._stop(session, reason)

    def state(self, session: Session, base_url: str = "") -> dict:
        with self.lock:
            return {
                "id": session.id,
                "status": session.status,
                "message": session.message,
                "identity": session.identity,
                "source": session.source,
                "warning": session.warning,
                "crossfade": self.crossfade,
                "streams": [
                    {
                        "id": st.anchor_id,
                        "title": st.title,
                        "prompt": st.prompt,
                        "played": st.played,
                        "clips": [
                            {"index": c.index, "seconds": c.seconds,
                             "url": f"{base_url}/api/sessions/{session.id}/clips/{st.anchor_id}/{c.index}"}
                            for c in st.clips
                        ],
                    }
                    for st in session.streams.values()
                ],
                "stats": {
                    "clips": session.clips_made,
                    "realtime": round(session.audio_seconds / session.gen_seconds, 1) if session.gen_seconds else None,
                },
            }

    def clip_path(self, session: Session, anchor_id: str, index: int) -> Path | None:
        with self.lock:
            st = session.streams.get(anchor_id)
            if not st:
                return None
            for c in st.clips:
                if c.index == index:
                    return c.path
        return None

    def _live_count(self) -> int:
        with self.lock:
            return sum(1 for s in self.sessions.values() if s.status not in ("stopped", "error"))

    def health(self) -> dict:
        live = self._live_count()
        return {
            "ok": self.engine.ready and not self.engine_error,
            "ready": self.engine.ready,
            "error": self.engine_error,
            "model": f"Stable Audio 3 {self.engine.dit_name} (MLX)",
            "vlm": self.composer.model_id if self.composer.available() else None,
            "sessions": live,
            "maxSessions": self.max_sessions,
            "clipSeconds": self.clip_seconds,
            "crossfade": self.crossfade,
        }

    # ------------------------------------------------------------ worker
    def _stop(self, session: Session, reason: str) -> None:
        if session.status not in ("stopped", "error"):
            session.status = "stopped"
            session.message = reason
        session.last_seen = min(session.last_seen, time.time() - self.idle_timeout)

    def _cleanup(self) -> None:
        now = time.time()
        for s in list(self.sessions.values()):
            idle = now - s.last_seen
            if s.status not in ("stopped", "error") and idle > self.idle_timeout:
                self._stop(s, "Nessun client collegato")
                print(f"[sessions] {s.id} stopped (idle)", flush=True)
            if s.status in ("stopped", "error") and idle > self.idle_timeout + 60:
                shutil.rmtree(s.workdir, ignore_errors=True)
                del self.sessions[s.id]

    def _next_job(self):
        """Pick the most urgent work: compose new sessions first, then the stream
        with the fewest clips ready ahead (ties: the one the listener is closest to)."""
        for s in sorted(self.sessions.values(), key=lambda s: s.created):
            if s.status == "queued":
                return ("compose", s, None)
        best, best_key = None, None
        for s in self.sessions.values():
            if s.status != "generating":
                continue
            for st in s.streams.values():
                ahead = st.ready_ahead()
                if ahead >= self.ahead:
                    continue
                # Always finish clip 0 on every anchor before generating clip 1+
                # (otherwise anchors already playing clip 0 have ahead==0 and starve the remaining ones).
                needs_first = 0 if not st.clips else 1
                key = (needs_first, ahead, -st.weight, s.created)
                if best_key is None or key < best_key:
                    best, best_key = (s, st), key
        if best:
            return ("clip", best[0], best[1])
        return None

    def _run(self) -> None:
        try:
            self.engine.load()
            if not self.offload:
                self.composer.preload()
        except Exception as err:
            traceback.print_exc()
            self.engine_error = f"{err.__class__.__name__}: {err}"
            return
        while True:
            with self.lock:
                self._cleanup()
                job = self._next_job()
                if job is None:
                    self.wake.wait(timeout=1.0)
                    continue
            kind, session, stream = job
            try:
                if kind == "compose":
                    self._compose(session)
                else:
                    self._make_clip(session, stream)
            except Exception as err:
                traceback.print_exc()
                with self.lock:
                    session.status = "error"
                    session.message = f"Server error: {err.__class__.__name__}: {err}"

    def _compose(self, session: Session) -> None:
        with self.lock:
            session.status = "composing"
            session.message = "Reading the place..."

        def progress(msg: str) -> None:
            with self.lock:
                session.message = msg

        def stopped() -> bool:
            return session.status != "composing"

        if self.offload and self.composer.available():
            self.engine.unload()
        try:
            result = self.composer.compose(session.memory, session.space, session.anchors,
                                           session.images, on_progress=progress, should_stop=stopped)
        except Cancelled:
            print(f"[sessions] {session.id} composition cancelled", flush=True)
            return
        finally:
            if not self.engine.ready:
                with self.lock:
                    if session.status == "composing":
                        session.message = "Reloading Stable Audio 3..."
                self.engine.load()
        with self.lock:
            if session.status != "composing":     # stopped while composing
                return
            session.identity = result["identity"]
            session.source = result["source"]
            session.warning = result["warning"]
            for aid, layer in result["layers"].items():
                st = session.streams.get(aid)
                if st:
                    st.prompt = layer["prompt"]
                    st.title = layer.get("title") or st.title
            session.status = "generating"
            session.message = "Generating the music..."
            print(f"[sessions] {session.id} composed in {result['seconds']}s via {result['source']}", flush=True)
            for st in session.streams.values():
                print(f"   {st.anchor_id} «{st.title}»: {st.prompt}", flush=True)

    def _make_clip(self, session: Session, stream: Stream) -> None:
        with self.lock:
            index = stream.next_index
            stream.next_index += 1
            prompt = stream.prompt
        seconds = self.first_clip_seconds if index == 0 else self.clip_seconds
        steps = self.first_clip_steps if index == 0 else None
        t0 = time.time()
        audio = self.engine.generate(prompt, seconds, seed=random.randint(0, 2**31 - 1), steps=steps)
        path = write_clip(session.workdir / f"{_safe(stream.anchor_id)}_{index:04d}", master_clip(audio))
        took = time.time() - t0
        with self.lock:
            if session.status != "generating":
                path.unlink(missing_ok=True)
                return
            stream.clips.append(Clip(index=index, path=path, seconds=round(audio.shape[-1] / 44100, 3)))
            session.clips_made += 1
            session.gen_seconds += took
            session.audio_seconds += seconds
            ready = sum(1 for st in session.streams.values() if st.clips)
            total = len(session.streams)
            session.message = ("Listening" if ready == total
                               else f"Prime clip pronte: {ready}/{total}")
        print(f"[sessions] {session.id} {stream.anchor_id} clip {index} ({seconds:.0f}s) in {took:.1f}s", flush=True)


def _safe(name: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(name))[:40]


def _save_image(path: Path, data_url: str) -> Path | None:
    """Decode a data: URL (JPEG/PNG from the browser), shrink it and save as JPEG."""
    if not isinstance(data_url, str) or "," not in data_url:
        return None
    try:
        from PIL import Image
        raw = base64.b64decode(data_url.split(",", 1)[1], validate=False)
        if len(raw) > 6 * 1024 * 1024:
            return None
        with Image.open(io.BytesIO(raw)) as img:
            img = img.convert("RGB")
            img.thumbnail((512, 512))
            img.save(path, "JPEG", quality=85)
        return path
    except Exception as err:
        print(f"[sessions] bad image {path.name}: {err}", flush=True)
        return None
