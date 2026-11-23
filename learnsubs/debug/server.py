"""The debugger's server, which the /debug page reads: runs and their bundles, a run's audio, the choice of a film's
tracks, a new run, and a translation's pages made again with other limits.

    GET  /runs                            [{"run", "n", "state", "created"}], newest first; "error" too for a run that
                                          stopped before or outside its jobs (its manifest's launch.error)
    GET  /runs/<run>/bundle[.<n>]/<path>  a file of the run's newest bundle, or of bundle.<n>
    GET  /runs/<run>/audio                its audio (inputs/audio.opus), with Range requests
    POST /probe {"film", "native"?, "learning"?, "lang"?, "originals"?, "stated"?, "madeIn"?}
                                          {"tracks", "decisions"}: the film's tracks and the site's choice among them
    POST /runs {"film", "run"?, ...}      starts a run (the fields are launch.py's; srcSubs and trSubs null for none;
                                          relay, cap and minutes for the relay's grant, minted before it answers):
                                          202 {"run", "n"}, 400 {"error"} when it is refused (a grant that can't be
                                          minted too), 409 while one is going
    POST /runs/<run>/pages {"variant", "translation", "limits"?, "n"?}
                                          pages.paginate's result on that job's layers (n: the newest bundle's), and
                                          "placed": each layer unit's merged unit in bundle.<n> (pages.placement)

It listens on 127.0.0.1 only and answers only requests addressed to it there (Host 127.0.0.1 or localhost with its
port), so a web page can't reach it under a name of its own (DNS rebinding); a request a page makes (with an Origin) is
answered only for a page on 127.0.0.1 or localhost, since POST /runs spends, and one a browser says is cross-site
(Sec-Fetch-Site) without such an Origin is refused (an <audio> or <img> of another site's page sends none). Files are served only from inside a run's
bundle and inputs under the runs root. One run at a time."""
import argparse
import json
import re
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import bundle, launch, pages

PORT = 3298
LOCAL = ("127.0.0.1", "localhost")
MAX_BODY = 1 << 20
CHUNK = 1 << 16
BUNDLE = re.compile(r"bundle(\.\d+)?")


class Busy(Exception):
    pass


class Debugger:
    """What the server serves: the runs under `runs`, and the run it started (one at a time)."""

    def __init__(self, runs: Path, aligner=None):
        self.runs, self.aligner = Path(runs).resolve(), aligner
        self.lock, self.launch, self.watcher = threading.Lock(), None, None

    def inside(self, path: Path, base: Path) -> Path | None:
        """`path` resolved, if it is inside `base` (resolved) and that is inside the runs root; else None."""
        base, path = base.resolve(), path.resolve()
        return path if base.is_relative_to(self.runs) and path.is_relative_to(base) else None

    def list(self) -> list[dict]:
        out = []
        for d in sorted(self.runs.iterdir()) if self.runs.is_dir() else []:
            if not launch.NAME.fullmatch(d.name) or not (m := bundle.load_json(d / "bundle" / "manifest.json")):
                continue
            entry = {"run": d.name, "n": m.get("n"), "state": m.get("state"), "created": m.get("created")}
            if error := (m.get("launch") or {}).get("error"):
                entry["error"] = error
            out.append(entry)
        return sorted(out, key=lambda e: e["created"] or "", reverse=True)

    def probe(self, body: dict) -> dict:
        film = body.get("film")
        if not isinstance(film, str) or not Path(film).expanduser().is_file():
            raise launch.Refused(f"no film at {film!r}")
        asked = {k: body[k] for k in ("native", "learning", "lang", *launch.LISTS) if body.get(k) is not None}
        for k, v in asked.items():
            if not isinstance(v, launch.TYPES[k]):
                raise launch.Refused(f"{k} can't be {v!r}")
        sel = launch.select(Path(film).expanduser().resolve(), asked)
        return {"tracks": sel["tracks"], "decisions": sel["decisions"]}

    def start(self, body: dict) -> dict:
        with self.lock:
            if self.launch and self.launch.going():
                raise Busy()
            film = body.get("film")
            if not isinstance(film, str):
                raise launch.Refused("film: the path of a film on this machine")
            planned = launch.plan(film, {k: v for k, v in body.items() if k != "film"}, self.runs)
            started = launch.Launch(planned, aligner=self.aligner).start()
            self.launch = started
            self.watcher = threading.Thread(target=started.watch, name=f"debug-watch-{started.name}", daemon=True)
            self.watcher.start()
            return {"run": started.name, "n": started.n}

    def pages(self, run: str, body: dict) -> dict | None:
        """paginate on a job's layers; None when they aren't there."""
        variant, t, limits, n = body.get("variant"), body.get("translation"), body.get("limits"), body.get("n")
        if not isinstance(variant, str) or not launch.NAME.fullmatch(variant) or t not in bundle.TRANSLATIONS:
            raise launch.Refused("variant and translation: a variant of the run and subtitles or gloss")
        if limits is not None and not isinstance(limits, dict) or n is not None and type(n) is not int:
            raise launch.Refused("limits: an object of page limits; n: a job's number")
        if n is None:
            n = (bundle.load_json(self.runs / run / "bundle" / "manifest.json") or {}).get("n")
        if n is None:
            return None
        d = self.inside(self.runs / run / f"job.{n}" / variant / "layers", self.runs / run)
        layers = [bundle.load_json(d / f"{role}.json") for role in ("source", t)] if d else [None]
        if None in layers:
            return None
        result = pages.paginate(*layers, limits)
        return {**result, "placed": self.placement(run, n, variant, t, result["units"])}

    def placement(self, run: str, n: int, v: str, t: str, units) -> "list[dict]":  # (list is a method here)
        """pages.placement of a paginate result's units on bundle.<n>'s merged units and matchings of the translation:
        each unit's merged unit id, or null and why it isn't one."""
        b = self.inside(self.runs / run / f"bundle.{n}", self.runs / run)
        manifest = (bundle.load_json(b / "manifest.json") if b else None) or {}
        entry = next((s for s in manifest.get("stages", []) if (s.get("id"), s.get("variant"), s.get("translation"))
                      == ("influence", v, t) and s.get("file")), None)
        f = (self.inside(b / entry["file"], b) if entry else None)
        made = (bundle.load_json(f) if f else None) or {}
        merged = next((x.get("items") or [] for x in made.get("tracks", []) if x.get("id") == f"{v}.{t}.merged"), None)
        if merged is None:
            return [{"merged": None, "reason": f"bundle.{n} has no {v}.{t}.merged"} for _ in units]
        return pages.placement(merged, {m["id"]: m for m in made.get("matchings", [])}, units, v, t)


def local_origin(origin: str) -> bool:
    try:
        u = urlsplit(origin)
        return u.scheme in ("http", "https") and u.hostname in LOCAL and u.path in ("", "/") and u.port != 0
    except ValueError:
        return False


def byte_range(header: str | None, size: int):
    """The (first, last) bytes a Range header asks of `size`; None for the whole (no header, or one this doesn't
    take: several ranges); False when it can't be met."""
    if not header or "," in header:
        return None
    m = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*", header)
    if not m or not (m[1] or m[2]):
        return None if not m else False
    if m[1]:
        first, last = int(m[1]), min(int(m[2]) if m[2] else size - 1, size - 1)
    else:
        first, last = max(0, size - int(m[2])), size - 1
    return (first, last) if first <= last and first < size else False


def make_server(runs: Path, port: int = PORT, aligner=None) -> ThreadingHTTPServer:
    """The server on 127.0.0.1:port (0: any free port), not yet serving; its `debugger` is what it serves."""
    debugger = Debugger(runs, aligner)

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_request(self, code="-", size="-"):
            if str(code).isdigit() and int(code) >= 400:
                super().log_request(code, size)

        def cors(self):
            if origin := self.headers.get("Origin"):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length")

        def respond(self, status, body=b"", kind="text/plain; charset=utf-8", headers=()):
            self.send_response(status)
            self.cors()
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in headers:
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def json(self, status, value):
            self.respond(status, json.dumps(value, ensure_ascii=False).encode(), "application/json")

        def allowed(self) -> bool:
            """Whether the request was addressed to this server by its own name, and from no page but a local one."""
            origin = self.headers.get("Origin")
            local = origin is not None and local_origin(origin)
            cross = self.headers.get("Sec-Fetch-Site") == "cross-site"
            if self.headers.get("Host") in hosts and (local or origin is None and not cross):
                return True
            self.close_connection = True
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()
            return False

        def parts(self) -> list[str]:
            return [unquote(p) for p in urlsplit(self.path).path.strip("/").split("/")]

        def do_OPTIONS(self):
            if not self.allowed():
                return
            self.send_response(204)
            self.cors()
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Range")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            if not self.allowed():
                return
            p = self.parts()
            if p == ["runs"]:
                return self.json(200, debugger.list())
            if len(p) < 3 or p[0] != "runs" or not launch.NAME.fullmatch(p[1]):
                return self.respond(404)
            run_dir = debugger.runs / p[1]
            if p[2:] == ["audio"]:
                return self.file(debugger.inside(run_dir / "inputs" / "audio.opus", run_dir / "inputs"), "audio/ogg",
                                 ranged=True)
            if len(p) > 3 and BUNDLE.fullmatch(p[2]):
                base = run_dir / p[2]
                target = debugger.inside(base / "/".join(p[3:]), base)
                return self.file(target, "application/json" if p[-1].endswith(".json") else "application/octet-stream")
            self.respond(404)

        def file(self, path: Path | None, kind: str, ranged=False):
            if path is None or not path.is_file():
                return self.respond(404)
            size = path.stat().st_size
            span = byte_range(self.headers.get("Range"), size) if ranged else None
            if span is False:
                return self.respond(416, headers=[("Content-Range", f"bytes */{size}")])
            first, last = span or (0, size - 1)
            self.send_response(206 if span else 200)
            self.cors()
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(last - first + 1))
            self.send_header("Cache-Control", "no-store")
            if ranged:
                self.send_header("Accept-Ranges", "bytes")
            if span:
                self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
            self.end_headers()
            with path.open("rb") as f:
                f.seek(first)
                left = last - first + 1
                while left > 0 and (chunk := f.read(min(CHUNK, left))):
                    self.wfile.write(chunk)
                    left -= len(chunk)

        def do_POST(self):
            if not self.allowed():
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                self.close_connection = True
                return self.respond(413, headers=[("Connection", "close")])
            data = self.rfile.read(length)
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return self.respond(415)
            try:
                body = json.loads(data)
                if not isinstance(body, dict):
                    raise ValueError("not an object")
            except ValueError:
                return self.json(400, {"error": "the body isn't a JSON object"})
            p = self.parts()
            try:
                if p == ["probe"]:
                    return self.json(200, debugger.probe(body))
                if p == ["runs"]:
                    return self.json(202, debugger.start(body))
                if len(p) == 3 and p[0] == "runs" and launch.NAME.fullmatch(p[1]) and p[2] == "pages":
                    result = debugger.pages(p[1], body)
                    return self.json(200, result) if result is not None else self.respond(404)
                self.respond(404)
            except launch.Refused as e:
                self.json(400, {"error": str(e)})
            except Busy:
                self.json(409, {"error": "a run is going"})
            except pages.NodeUnavailable as e:
                self.json(503, {"error": str(e)})
            except Exception as e:  # ffprobe or node failing, or a fault here: said, and the server goes on
                traceback.print_exc()
                self.json(500, {"error": f"{type(e).__name__}: {e}"})

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.debugger = debugger
    hosts = {f"{host}:{server.server_address[1]}" for host in LOCAL}
    return server


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="python -m learnsubs.debug serve", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--port", type=int, default=PORT)
    p.add_argument("--runs", type=Path, help="where runs are kept (default: work/debug)")
    args = p.parse_args(argv)
    runs = (args.runs or launch.default_runs()).resolve()
    runs.mkdir(parents=True, exist_ok=True)
    sys.__stdout__.reconfigure(line_buffering=True)  # the jobs' logs, as they go
    server = make_server(runs, args.port)
    print(f"learnsub debugger on http://127.0.0.1:{server.server_address[1]}, runs in {runs}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0
